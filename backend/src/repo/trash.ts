/**
 * M9 trash (packages/core/src/api.ts "Trash"). DELETE moves a Note / File item to
 * TRASH#NOTE#id / TRASH#FILE#id in one transaction that also frees its path / name; the body,
 * its history (NoteVer items) and the S3 object versions stay. Restore moves it back (renaming
 * it when its path / name was taken meanwhile), purge deletes everything for good. Items expire
 * through the table's TTL (`expiresAt`, epoch seconds); handlers/trashExpiry.ts then purges
 * what they left behind.
 *
 * Purge (one item or the whole trash) is asynchronous: the API marks each trash item `purging`
 * (hidden from the list, not restorable) with `expiresAt` = now, and queues
 * `{ kind: 'trash', vaultId, sk }` on PurgeQueue. PurgeFn (runTrashPurge) deletes the note's
 * history and every S3 version, then the trash item LAST, so a failure is retried with the
 * item still there. Should the message be lost, TTL removes the item (it is already due) and
 * TrashExpiryFn does the same data purge (purgeTrashedData, shared and idempotent).
 *
 * Every listing reads NOTE# / FILE# prefixes or exact Note / File keys, so trashed items are
 * invisible to the tree, note reads, backlinks, tags, files and search without any filtering.
 */
import { DeleteCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  FILES_FOLDER,
  type FileMeta,
  type NoteMeta,
  type TrashedFile,
  type TrashedNote,
  type TrashRes,
} from '@notes/core';
import { batchDelete, batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { fileObjectKey, type Key, keys, noteObjectKey } from '../db/keys';
import { deleteAllVersions, getBody } from '../db/s3';
import { canceledAt, isTxConflict, type TxItem, transact } from '../db/tx';
import { HttpError } from '../http';
import { ancestorFolders, pathKey, titleFromPath } from '../lib/parse';
import { mapLimit } from '../search/build';
import { enqueueIndex } from '../search/queue';
import { fileFolder, fileNameKey, getFileItem, toFileMeta } from './files';
import { createFolder } from './folders';
import {
  busy,
  canonicalPath,
  conflict,
  folderUpserts,
  getNoteItem,
  indexDiff,
  indexOf,
  MAX_TX_ITEMS,
  toMeta,
  vaultGone,
} from './notes';
import { sendNow, type TrashPurgeEvent } from './purgeEvents';

export const TRASH_DAYS = 30;

type Item = Record<string, unknown>;

const notFound = () => new HttpError(404, 'trash_not_found');
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** deletedAt / deletedBy / expiresAt (TTL, epoch seconds) for an item trashed now. */
function trashStamp(sub: string) {
  const s = nowSeconds();
  return {
    deletedAt: new Date(s * 1000).toISOString(),
    deletedBy: sub,
    expiresAt: s + TRASH_DAYS * 86_400,
  };
}

/** The item without its keys, GSI keys, type, public link and trash fields. */
function strip(i: Item): Item {
  const {
    PK: _pk,
    SK: _sk,
    GSI1PK: _g1,
    GSI1SK: _g2,
    type: _t,
    publicToken: _pt,
    deletedAt: _da,
    deletedBy: _db,
    expiresAt: _ea,
    purging: _pg,
    ...rest
  } = i;
  return rest;
}

const del = (Key: Key, ConditionExpression?: string, values?: Item): TxItem => ({
  Delete: {
    TableName: TABLE,
    Key,
    ...(ConditionExpression ? { ConditionExpression } : {}),
    ...(values ? { ExpressionAttributeValues: values } : {}),
  },
});

const putNew = (Item: Item): TxItem => ({
  Put: { TableName: TABLE, Item, ConditionExpression: 'attribute_not_exists(PK)' },
});

const linkKey = (v: string, id: string, target: string): Key => {
  const { PK, SK } = keys.link(v, id, target);
  return { PK, SK };
};

// ---- move to trash ----

const GUARD_AT = 3;

/**
 * DELETE note: Note -> TRASH#NOTE#id, path lock freed, in one transaction conditioned on the
 * version and path we read (`expected`, the optional If-Match, is checked up front). Then the
 * Tag / Link items go and the search index drops the note. The public link goes with the Note
 * item's GSI1 keys, which the trash item does not carry.
 */
export async function trashNote(
  v: string,
  sub: string,
  id: string,
  expected?: number,
): Promise<void> {
  const cur = await getNoteItem(v, id);
  if (expected !== undefined && cur.version !== expected) throw await conflict(v, id, cur);
  try {
    await transact([
      {
        Delete: {
          TableName: TABLE,
          Key: keys.note(v, id),
          ConditionExpression: '#version = :v AND #pathKey = :pk',
          ExpressionAttributeNames: { '#version': 'version', '#pathKey': 'pathKey' },
          ExpressionAttributeValues: { ':v': cur.version, ':pk': cur.pathKey },
        },
      },
      del(keys.pathLock(v, cur.pathKey), 'noteId = :id', { ':id': id }),
      putNew({
        ...keys.trashNote(v, id),
        type: 'TrashedNote',
        ...strip(cur as unknown as Item),
        ...trashStamp(sub),
      }),
      vaultLive(v),
    ]);
  } catch (err) {
    if (canceledAt(err, GUARD_AT)) throw vaultGone();
    // Changed under us: re-read. Gone -> 404 (getNoteItem throws), else 409 with the fresh note.
    if (canceledAt(err, 0) || canceledAt(err, 1) || canceledAt(err, 2)) {
      throw await conflict(v, id);
    }
    if (isTxConflict(err)) throw busy();
    throw err;
  }
  await enqueueIndex(v, id, 'delete');
  await batchDelete([
    ...(cur.tags ?? []).map((t) => keys.tag(v, t, id)),
    ...(cur.linkTargets ?? []).map((l) => linkKey(v, id, l)),
  ]);
}

/** DELETE file: File -> TRASH#FILE#id and its name lock freed, in one transaction. */
export async function trashFile(v: string, sub: string, id: string): Promise<void> {
  const item = await getFileItem(v, id);
  try {
    await transact([
      del(keys.file(v, id), 'attribute_exists(PK)'),
      del(keys.fileName(v, item.nameKey), 'fileId = :id', { ':id': id }),
      putNew({
        ...keys.trashFile(v, id),
        type: 'TrashedFile',
        ...strip(item as unknown as Item),
        ...trashStamp(sub),
      }),
      vaultLive(v),
    ]);
  } catch (err) {
    if (canceledAt(err, GUARD_AT)) throw vaultGone();
    if (canceledAt(err, 0) || canceledAt(err, 1) || canceledAt(err, 2)) {
      throw new HttpError(404, 'not_found');
    }
    if (isTxConflict(err)) throw busy();
    throw err;
  }
}

// ---- list ----

/** Past its expiry (TTL has not removed it yet) or being purged: gone as far as users see. */
const expired = (i: Item) =>
  i.purging === true || (typeof i.expiresAt === 'number' && i.expiresAt <= nowSeconds());

function trashFields(i: Item) {
  return {
    deletedAt: String(i.deletedAt),
    deletedBy: String(i.deletedBy),
    expiresAt: new Date(Number(i.expiresAt) * 1000).toISOString(),
  };
}

const byDeletedDesc = (a: { deletedAt: string }, b: { deletedAt: string }) =>
  b.deletedAt.localeCompare(a.deletedAt);

async function trashItems(v: string, kind: 'NOTE' | 'FILE'): Promise<Item[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': `TRASH#${kind}#` },
  });
  return items;
}

/** Trashed notes and files, newest first. Expired and purging items are hidden. */
export async function listTrash(v: string): Promise<TrashRes> {
  const [notes, files] = await Promise.all([trashItems(v, 'NOTE'), trashItems(v, 'FILE')]);
  return {
    notes: notes
      .filter((i) => !expired(i))
      .map((i): TrashedNote => ({ ...toMeta(i), ...trashFields(i) }))
      .sort(byDeletedDesc),
    files: files
      .filter((i) => !expired(i))
      .map((i): TrashedFile => ({ ...toFileMeta(i), ...trashFields(i) }))
      .sort(byDeletedDesc),
  };
}

async function getTrash(key: Key): Promise<Item> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }),
  );
  if (!Item || expired(Item)) throw notFound();
  return Item;
}

// ---- restore ----

/** 'Foo.md' -> 'Foo.md', 'Foo (restored).md', 'Foo (restored 2).md', ... ('README' has no ext). */
export function restoredName(name: string, n: number): string {
  if (n === 0) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `${stem} (restored${n > 1 ? ` ${n}` : ''})${ext}`;
}

/** The trash item is still there and no purge has started on it. */
const RESTORABLE = 'attribute_exists(PK) AND attribute_not_exists(purging)';

const CANDIDATES = 20;
const ROUNDS = 3;

/** The first of `names` whose lock item (`lockKey`) does not exist; 409 if none is free. */
async function firstFree(names: string[], lockKey: (n: string) => Key): Promise<string> {
  const taken = new Set((await batchGet(names.map(lockKey))).map((i) => String(i.SK)));
  const free = names.find((n) => !taken.has(lockKey(n).SK));
  if (!free) throw new HttpError(409, 'path_taken');
  return free;
}

/**
 * Moves a trashed note back: at its old path if free, else '<title> (restored[ n]).md' in the
 * same folder (its folders are recreated). Tags and links are re-indexed from its body; the
 * version, history and public link state (none) are as they were.
 */
export async function restoreTrashedNote(v: string, id: string): Promise<NoteMeta> {
  const t = await getTrash(keys.trashNote(v, id));
  const body = await getBody(noteObjectKey(v, id), String(t.s3VersionId));
  const orig = await canonicalPath(v, String(t.path), ancestorFolders(String(t.path)).length);
  const slash = orig.lastIndexOf('/');
  const dir = slash < 0 ? '' : orig.slice(0, slash + 1);
  const base = orig.slice(slash + 1);
  const names = Array.from({ length: CANDIDATES }, (_, n) => dir + restoredName(base, n));

  for (let round = 0; ; round++) {
    const path = await firstFree(names, (p) => keys.pathLock(v, pathKey(p)));
    const pk = pathKey(path);
    const folders = folderUpserts(v, ancestorFolders(path));
    const idx = indexDiff(
      v,
      id,
      { tags: [], links: [] },
      indexOf(body),
      MAX_TX_ITEMS - 4 - folders.length,
    );
    const item = {
      ...keys.note(v, id),
      type: 'Note',
      ...strip(t),
      path,
      pathKey: pk,
      title: titleFromPath(path),
      tags: idx.tags,
      linkTargets: idx.links,
    };
    try {
      await transact([
        del(keys.trashNote(v, id), RESTORABLE),
        putNew({ ...keys.pathLock(v, pk), type: 'PathLock', noteId: id }),
        putNew(item),
        vaultLive(v),
        ...folders,
        ...idx.ops,
      ]);
    } catch (err) {
      if (canceledAt(err, 3)) throw vaultGone();
      if (canceledAt(err, 0)) throw notFound();
      // Someone took the path since we looked: try the next free one.
      if (canceledAt(err, 1) && round + 1 < ROUNDS) continue;
      if (canceledAt(err, 1)) throw new HttpError(409, 'path_taken');
      if (canceledAt(err, 2)) throw notFound();
      if (isTxConflict(err)) throw busy();
      throw err;
    }
    await enqueueIndex(v, id, 'upsert', Number(t.version));
    return toMeta(item);
  }
}

/**
 * The folder a file is restored into: its own if it still exists (stored casing), else
 * FILES_FOLDER, created if needed (no file goes to the top level, also one trashed from there).
 */
async function restoreFolder(
  v: string,
  folder: unknown,
): Promise<{ folder: string; check?: TxItem }> {
  if (typeof folder === 'string' && folder !== '') {
    try {
      return await fileFolder(v, folder);
    } catch (err) {
      if (!(err instanceof HttpError && err.status < 500)) throw err;
    }
  }
  return fileFolder(v, await createFolder(v, FILES_FOLDER));
}

/**
 * Moves a trashed file back into its folder (FILES_FOLDER if that folder is gone meanwhile), as
 * '<name> (restored[ n]).<ext>' if its name is taken there.
 */
export async function restoreTrashedFile(v: string, id: string): Promise<FileMeta> {
  const t = await getTrash(keys.trashFile(v, id));
  const names = Array.from({ length: CANDIDATES }, (_, n) => restoredName(String(t.name), n));
  for (let round = 0; ; round++) {
    const { folder, check } = await restoreFolder(v, t.folder);
    const name = await firstFree(names, (n) => keys.fileName(v, fileNameKey(folder, n)));
    const nameKey = fileNameKey(folder, name);
    const item = { ...keys.file(v, id), type: 'File', ...strip(t), name, folder, nameKey };
    try {
      await transact([
        del(keys.trashFile(v, id), RESTORABLE),
        putNew({ ...keys.fileName(v, nameKey), type: 'FileName', fileId: id }),
        putNew(item),
        vaultLive(v),
        ...(check ? [check] : []),
      ]);
    } catch (err) {
      if (canceledAt(err, 3)) throw vaultGone();
      if (canceledAt(err, 0) || canceledAt(err, 2)) throw notFound();
      // Someone took the name, or deleted the folder, since we looked: look again.
      if ((canceledAt(err, 1) || canceledAt(err, 4)) && round + 1 < ROUNDS) continue;
      if (canceledAt(err, 1)) throw new HttpError(409, 'path_taken');
      if (canceledAt(err, 4)) throw busy();
      if (isTxConflict(err)) throw busy();
      throw err;
    }
    return toFileMeta(item);
  }
}

// ---- purge ----

/**
 * Everything a deleted note leaves behind: its history items, any Tag / Link items still
 * around (in case the cleanup after trashing failed) and every S3 version of its body.
 * Idempotent; also used when TTL expires a trash item (handlers/trashExpiry.ts).
 */
export async function purgeNoteData(
  v: string,
  id: string,
  leftovers: { tags?: unknown; linkTargets?: unknown } = {},
): Promise<void> {
  const strings = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
  const history = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': keys.noteVerPrefix(id) },
    ProjectionExpression: 'PK, SK',
  });
  await batchDelete([
    ...strings(leftovers.tags).map((t) => keys.tag(v, t, id)),
    ...strings(leftovers.linkTargets).map((l) => linkKey(v, id, l)),
    ...history.map((h) => ({ PK: String(h.PK), SK: String(h.SK) })),
  ]);
  await deleteAllVersions(noteObjectKey(v, id), { exactKey: true });
}

/** Every S3 version of a deleted file's object. Idempotent. */
export async function purgeFileData(v: string, id: string): Promise<void> {
  await deleteAllVersions(fileObjectKey(v, id), { exactKey: true });
}

const TRASH_SK = /^TRASH#(NOTE|FILE)#([^#]+)$/;

async function exists(key: Key): Promise<boolean> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return !!res?.Item;
}

/**
 * The data a trash item (`sk` TRASH#NOTE#id / TRASH#FILE#id) leaves behind, purged: shared by
 * PurgeFn (runTrashPurge) and TrashExpiryFn. Never touches a note / file that is live again
 * under the same id. Idempotent. Returns false when `sk` is not a trash key or it was live.
 */
export async function purgeTrashedData(
  v: string,
  sk: string,
  leftovers: { tags?: unknown; linkTargets?: unknown } = {},
): Promise<boolean> {
  const m = TRASH_SK.exec(sk);
  if (!m) return false;
  const kind = m[1] as 'NOTE' | 'FILE';
  const id = m[2] as string;
  if (kind === 'NOTE') {
    if (await exists(keys.note(v, id))) return false;
    await purgeNoteData(v, id, leftovers);
  } else {
    if (await exists(keys.file(v, id))) return false;
    await purgeFileData(v, id);
  }
  return true;
}

const VAULT_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * PurgeFn worker for `{ kind: 'trash', vaultId, sk }`: purges the data of a trash item marked
 * `purging`, then deletes the item. A missing item is done already (a duplicate delivery, or
 * TTL took it and TrashExpiryFn purges); an item not marked `purging` is never touched.
 * Failures throw (SQS redelivers; the item is still there, so the retry starts over).
 */
export async function runTrashPurge(e: TrashPurgeEvent): Promise<'done' | 'gone' | 'skipped'> {
  if (typeof e.vaultId !== 'string' || !VAULT_ID.test(e.vaultId)) {
    throw new Error(`trash purge: invalid vaultId ${JSON.stringify(e.vaultId)}`);
  }
  if (typeof e.sk !== 'string' || !TRASH_SK.test(e.sk)) {
    throw new Error(`trash purge: invalid sk ${JSON.stringify(e.sk)}`);
  }
  const v = e.vaultId;
  const key = { PK: `VAULT#${v}`, SK: e.sk };
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }),
  );
  if (!Item) return 'gone';
  if (Item.purging !== true) {
    console.error(`trash purge of ${v}/${e.sk} refused: not marked purging`);
    return 'skipped';
  }
  await purgeTrashedData(v, e.sk, Item);
  try {
    await ddb.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: key,
        ConditionExpression: 'attribute_exists(PK) AND purging = :t',
        ExpressionAttributeValues: { ':t': true },
      }),
    );
  } catch (err) {
    if ((err as { name?: string })?.name !== 'ConditionalCheckFailedException') throw err;
  }
  return 'done';
}

/**
 * Marks a trash item `purging` and due now (expiresAt, the TTL backstop); false when it is
 * gone. Already purging is fine (the caller queues it again).
 */
async function markPurging(key: Key): Promise<boolean> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: key,
        UpdateExpression: 'SET purging = :t, expiresAt = :now',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':t': true, ':now': nowSeconds() },
      }),
    );
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

const purgeEvent = (v: string, key: Key): TrashPurgeEvent => ({
  kind: 'trash',
  vaultId: v,
  sk: key.SK,
});

/** DELETE one trash item: marked and queued for PurgeFn; 404 when there is no such item. */
export async function purgeTrashed(v: string, kind: 'NOTE' | 'FILE', id: string): Promise<void> {
  const key = kind === 'NOTE' ? keys.trashNote(v, id) : keys.trashFile(v, id);
  if (!(await markPurging(key))) throw notFound();
  await sendNow([purgeEvent(v, key)]);
}

/** DELETE trash: every trashed note and file of the vault, marked and queued for PurgeFn. */
export async function emptyTrash(v: string): Promise<void> {
  const [notes, files] = await Promise.all([trashItems(v, 'NOTE'), trashItems(v, 'FILE')]);
  const marked = await mapLimit([...notes, ...files], 16, async (t) => {
    const key = { PK: String(t.PK), SK: String(t.SK) };
    return (await markPurging(key)) ? key : undefined;
  });
  await sendNow(marked.filter((k): k is Key => !!k).map((k) => purgeEvent(v, k)));
}
