/**
 * M9 trash (packages/core/src/api.ts "Trash"). DELETE moves a Note / File item to
 * TRASH#NOTE#id / TRASH#FILE#id in one transaction that also frees its path / name; the body,
 * its history (NoteVer items) and the S3 object versions stay. Restore moves it back (renaming
 * it when its path / name was taken meanwhile), purge deletes everything for good. Items expire
 * through the table's TTL (`expiresAt`, epoch seconds); handlers/trashExpiry.ts then purges
 * what they left behind.
 *
 * Every listing reads NOTE# / FILE# prefixes or exact Note / File keys, so trashed items are
 * invisible to the tree, note reads, backlinks, tags, files and search without any filtering.
 */
import { DeleteCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import type { FileMeta, NoteMeta, TrashedFile, TrashedNote, TrashRes } from '@notes/core';
import { batchDelete, batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { fileObjectKey, type Key, keys, noteObjectKey } from '../db/keys';
import { getBody } from '../db/s3';
import { canceledAt, isTxConflict, type TxItem, transact } from '../db/tx';
import { HttpError } from '../http';
import { ancestorFolders, pathKey, titleFromPath } from '../lib/parse';
import { mapLimit } from '../search/build';
import { enqueueIndex } from '../search/queue';
import { getFileItem, purgeObject, toFileMeta } from './files';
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

const expired = (i: Item) => typeof i.expiresAt === 'number' && i.expiresAt <= nowSeconds();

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

/** Trashed notes and files, newest first. Expired items TTL has not removed yet are hidden. */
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

async function getTrash(key: Key, allowExpired = false): Promise<Item> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }),
  );
  if (!Item || (!allowExpired && expired(Item))) throw notFound();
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
        del(keys.trashNote(v, id), 'attribute_exists(PK)'),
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

/** Moves a trashed file back, as '<name> (restored[ n]).<ext>' if its name was taken. */
export async function restoreTrashedFile(v: string, id: string): Promise<FileMeta> {
  const t = await getTrash(keys.trashFile(v, id));
  const names = Array.from({ length: CANDIDATES }, (_, n) => restoredName(String(t.name), n));
  for (let round = 0; ; round++) {
    const name = await firstFree(names, (n) => keys.fileName(v, n.toLowerCase()));
    const nameKey = name.toLowerCase();
    const item = { ...keys.file(v, id), type: 'File', ...strip(t), name, nameKey };
    try {
      await transact([
        del(keys.trashFile(v, id), 'attribute_exists(PK)'),
        putNew({ ...keys.fileName(v, nameKey), type: 'FileName', fileId: id }),
        putNew(item),
        vaultLive(v),
      ]);
    } catch (err) {
      if (canceledAt(err, 3)) throw vaultGone();
      if (canceledAt(err, 0) || canceledAt(err, 2)) throw notFound();
      if (canceledAt(err, 1) && round + 1 < ROUNDS) continue;
      if (canceledAt(err, 1)) throw new HttpError(409, 'path_taken');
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
  await purgeObject(noteObjectKey(v, id));
}

/** Every S3 version of a deleted file's object. Idempotent. */
export async function purgeFileData(v: string, id: string): Promise<void> {
  await purgeObject(fileObjectKey(v, id));
}

/** Deletes the trash item; false when it was already gone (someone restored or purged it). */
async function claim(key: Key): Promise<boolean> {
  try {
    await ddb.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: key,
        ConditionExpression: 'attribute_exists(PK)',
      }),
    );
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

/**
 * The trash item goes first, so a concurrent restore cannot bring back a note whose body is
 * being purged (restore's transaction needs the item). If the data purge then fails, only
 * unreachable history items / object versions are left over.
 */
async function purgeItem(v: string, kind: 'NOTE' | 'FILE', t: Item): Promise<boolean> {
  const id = String(t.id);
  if (kind === 'NOTE') {
    if (!(await claim(keys.trashNote(v, id)))) return false;
    await purgeNoteData(v, id, t);
  } else {
    if (!(await claim(keys.trashFile(v, id)))) return false;
    await purgeFileData(v, id);
  }
  return true;
}

export async function purgeTrashed(v: string, kind: 'NOTE' | 'FILE', id: string): Promise<void> {
  const key = kind === 'NOTE' ? keys.trashNote(v, id) : keys.trashFile(v, id);
  const t = await getTrash(key, true);
  if (!(await purgeItem(v, kind, t))) throw notFound();
}

/** DELETE trash: purges every trashed note and file of the vault. */
export async function emptyTrash(v: string): Promise<void> {
  const [notes, files] = await Promise.all([trashItems(v, 'NOTE'), trashItems(v, 'FILE')]);
  await mapLimit(
    [...notes.map((t) => ['NOTE', t] as const), ...files.map((t) => ['FILE', t] as const)],
    4,
    ([kind, t]) => purgeItem(v, kind, t),
  );
}
