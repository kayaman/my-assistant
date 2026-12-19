import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import {
  BATCH_RESPONSE_BYTES,
  type HistoryEntry,
  MAX_BATCH_NOTES,
  MAX_NOTE_BYTES,
  type Note,
  type NoteMeta,
  type NotesBatchRes,
} from '@notes/core';
import { batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { type Key, keys, noteObjectKey } from '../db/keys';
import { BUCKET, getBody, putBody, s3 } from '../db/s3';
import { canceledAt, isTxConflict, type TxItem, transact, txRetry } from '../db/tx';
import { HttpError } from '../http';
import {
  ancestorFolders,
  isNotePath,
  normalizePath,
  parseNote,
  pathKey,
  titleFromPath,
} from '../lib/parse';
import { enqueueIndex, enqueueRelink } from '../search/queue';

export type NoteItem = NoteMeta & { pathKey: string; linkTargets: string[]; s3VersionId: string };

/** DynamoDB caps a transaction at 100 items. */
export const MAX_TX_ITEMS = 100;

export function toMeta(i: Record<string, unknown>): NoteMeta {
  return {
    id: i.id as string,
    path: i.path as string,
    title: i.title as string,
    tags: (i.tags as string[] | undefined) ?? [],
    version: i.version as number,
    updatedAt: i.updatedAt as string,
    updatedBy: i.updatedBy as string,
    ...(typeof i.publicToken === 'string' ? { publicToken: i.publicToken } : {}),
  };
}

// ---- validation ----

export function validNotePath(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_path');
  let p: string;
  try {
    p = normalizePath(input);
  } catch {
    throw new HttpError(400, 'invalid_path');
  }
  if (!isNotePath(p)) throw new HttpError(400, 'invalid_path');
  return p;
}

function checkSize(body: string) {
  if (Buffer.byteLength(body, 'utf8') > MAX_NOTE_BYTES) throw new HttpError(413, 'too_large');
}

// ---- index (tags + links) ----

/**
 * Lowercased wikilink target without leading '/' or '.md': a title ('foo') or a path ('a/foo').
 * '\' counts as '/', in the same order as core resolveWikilink.
 */
export function linkTargetKey(target: string): string {
  return target
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .replace(/\.md$/i, '')
    .toLowerCase();
}

export function indexOf(body: string): { tags: string[]; links: string[] } {
  const parsed = parseNote(body);
  const links = parsed.links.map((l) => linkTargetKey(l.target)).filter(Boolean);
  return { tags: [...new Set(parsed.tags)], links: [...new Set(links)] };
}

/**
 * Tag/Link item writes that turn `old` into `next`, limited to `budget` transaction items
 * (deletes first). Returns the tags/links that will actually be indexed afterwards, so the
 * Note item keeps mirroring the Tag/Link items even when capped.
 */
export function indexDiff(
  v: string,
  id: string,
  old: { tags: string[]; links: string[] },
  next: { tags: string[]; links: string[] },
  budget: number,
): { ops: TxItem[]; tags: string[]; links: string[] } {
  const del = (k: Key): TxItem => ({ Delete: { TableName: TABLE, Key: k } });
  type Op = { op: TxItem; kind: 'tag' | 'link'; value: string; add: boolean };
  const oldT = new Set(old.tags);
  const oldL = new Set(old.links);
  const newT = new Set(next.tags);
  const newL = new Set(next.links);
  const all: Op[] = [
    ...old.tags
      .filter((t) => !newT.has(t))
      .map((t) => ({ op: del(keys.tag(v, t, id)), kind: 'tag' as const, value: t, add: false })),
    ...old.links
      .filter((l) => !newL.has(l))
      .map((l) => {
        const { PK, SK } = keys.link(v, id, l);
        return { op: del({ PK, SK }), kind: 'link' as const, value: l, add: false };
      }),
    ...next.tags
      .filter((t) => !oldT.has(t))
      .map((t) => ({
        op: {
          Put: {
            TableName: TABLE,
            Item: { ...keys.tag(v, t, id), type: 'Tag', noteId: id, tag: t },
          },
        },
        kind: 'tag' as const,
        value: t,
        add: true,
      })),
    ...next.links
      .filter((l) => !oldL.has(l))
      .map((l) => ({
        op: {
          Put: {
            TableName: TABLE,
            Item: { ...keys.link(v, id, l), type: 'Link', noteId: id, target: l },
          },
        },
        kind: 'link' as const,
        value: l,
        add: true,
      })),
  ];
  const applied = all.slice(0, Math.max(0, budget));
  if (applied.length < all.length) {
    console.warn(
      `note ${v}/${id}: index capped, ${all.length - applied.length} of ${all.length} tag/link writes dropped`,
    );
  }
  const tags = new Set(old.tags);
  const links = new Set(old.links);
  for (const a of applied) {
    const set = a.kind === 'tag' ? tags : links;
    if (a.add) set.add(a.value);
    else set.delete(a.value);
  }
  // Keep the body's order, then any old entries whose delete was dropped.
  const order = (want: string[], have: Set<string>, prev: string[]) => [
    ...want.filter((x) => have.has(x)),
    ...prev.filter((x) => have.has(x) && !want.includes(x)),
  ];
  return {
    ops: applied.map((a) => a.op),
    tags: order(next.tags, tags, old.tags),
    links: order(next.links, links, old.links),
  };
}

/** Upsert Folder items for every ancestor of a note path (or the folder itself, via `extra`). */
export function folderUpserts(v: string, folders: string[]): TxItem[] {
  return folders.map((f) => ({
    Update: {
      TableName: TABLE,
      Key: keys.folder(v, f),
      UpdateExpression: 'SET #path = if_not_exists(#path, :path), #type = :type',
      ExpressionAttributeNames: { '#path': 'path', '#type': 'type' },
      ExpressionAttributeValues: { ':path': f, ':type': 'Folder' },
    },
  }));
}

/**
 * Rewrites the folder segments of `path` to the display casing of the Folder items that already
 * exist (Folder SKs are lowercased, so 'projects/x.md' would otherwise split the tree next to an
 * existing 'Projects'). `folders` is how many leading segments are folders: all but the basename
 * for a note, all of them for a folder. Segments with no Folder item keep the caller's casing.
 */
export async function canonicalPath(v: string, path: string, folders: number): Promise<string> {
  const segs = path.split('/');
  const prefixes = segs.slice(0, folders).map((_, i) => segs.slice(0, i + 1).join('/'));
  if (!prefixes.length) return path;
  const found = await batchGet(prefixes.map((p) => keys.folder(v, p)));
  const display = new Map(found.map((f) => [f.SK as string, f.path as string]));
  let out: string[] = [];
  segs.slice(0, folders).forEach((seg, i) => {
    const stored = display.get(keys.folder(v, prefixes[i] ?? '').SK)?.split('/');
    // An existing item fixes the casing of its whole prefix; otherwise keep the caller's segment.
    out = stored?.length === i + 1 ? stored : [...out, seg];
  });
  return [...out, ...segs.slice(folders)].join('/');
}

/** Thrown when a transaction keeps losing TransactionConflict races after every retry. */
export const busy = () => new HttpError(503, 'busy');

/** A write hit a vault that is being deleted (db/guards vaultLive): as if no longer a member. */
export const vaultGone = () => new HttpError(403, 'forbidden');

/** Best effort: drop an object version no item references (a write that did not commit). */
async function dropVersion(key: string, versionId: string): Promise<void> {
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key, VersionId: versionId }));
  } catch (e) {
    console.warn(`could not drop orphan ${key}@${versionId}`, e);
  }
}

function historyPut(
  v: string,
  id: string,
  version: number,
  s3VersionId: string,
  at: string,
  by: string,
): TxItem {
  return {
    Put: {
      TableName: TABLE,
      Item: {
        ...keys.noteVer(v, id, version),
        type: 'NoteVersion',
        noteId: id,
        version,
        s3VersionId,
        updatedAt: at,
        updatedBy: by,
      },
    },
  };
}

// ---- reads ----

export async function getNoteItem(v: string, id: string): Promise<NoteItem> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.note(v, id), ConsistentRead: true }),
  );
  if (!Item) throw new HttpError(404, 'note_not_found');
  return Item as NoteItem;
}

export async function readNote(v: string, item: NoteItem): Promise<Note> {
  return { ...toMeta(item), body: await getBody(noteObjectKey(v, item.id), item.s3VersionId) };
}

/** Body reads in flight at once for notes-batch. */
const BATCH_READ_PARALLEL = 8;
/** Ids longer than this cannot be note ids (UUIDs); they are reported missing unread. */
const MAX_ID_LENGTH = 128;

/** NotesBatchReq.ids: an array of 1..MAX_BATCH_NOTES strings after dedupe; else 400. */
export function parseBatchIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    throw new HttpError(400, 'invalid_body');
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length < 1 || ids.length > MAX_BATCH_NOTES) throw new HttpError(400, 'invalid_body');
  return ids;
}

/**
 * Bytes `value` takes in the Lambda response payload: the API body is a JSON string inside
 * the JSON result object, so it is escaped a second time (every quote and backslash doubles
 * again). Includes the body string's own quotes.
 */
const payloadBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(value)));
/** The result object around the body: statusCode, headers and their keys (generous). */
const LAMBDA_RESULT_OVERHEAD_BYTES = 1024;

/**
 * M10 notes-batch: current notes of vault `v` in request order (meta + body at the pinned
 * s3VersionId, like GET note). Ids without a Note item here (unknown, trashed, another vault's)
 * go to `missing`. Bodies are read BATCH_READ_PARALLEL at a time; once the next note would push
 * the response past BATCH_RESPONSE_BYTES, it and every later existing id go to `deferred`. The
 * first existing note is always returned, whatever its size.
 */
export async function notesBatch(
  v: string,
  ids: string[],
  allowed?: ReadonlySet<string>,
): Promise<NotesBatchRes> {
  const wanted = ids.filter((id) => id.length > 0 && id.length <= MAX_ID_LENGTH);
  const items = wanted.length
    ? await batchGet(
        wanted.map((id) => keys.note(v, id)),
        { consistent: true },
      )
    : [];
  const byId = new Map<string, NoteItem>();
  for (const i of items) {
    if (typeof i.id === 'string' && i.SK === `NOTE#${i.id}`) byId.set(i.id, i as NoteItem);
  }
  const seen = (id: string) => byId.has(id) && (!allowed || allowed.has(id));
  const found = ids.filter(seen);
  const res: NotesBatchRes = {
    notes: [],
    missing: ids.filter((id) => !seen(id)),
    deferred: [],
  };
  // Upper bound of the envelope: every id ends up in `missing` or `deferred`, never both.
  let size = payloadBytes({ notes: [], missing: ids, deferred: [] }) + LAMBDA_RESULT_OVERHEAD_BYTES;
  for (let at = 0; at < found.length; at += BATCH_READ_PARALLEL) {
    const window = found.slice(at, at + BATCH_READ_PARALLEL);
    const notes = await Promise.all(window.map((id) => readNote(v, byId.get(id) as NoteItem)));
    for (const [k, n] of notes.entries()) {
      // Inside the envelope's string: no quotes of its own (-2), a comma after the first.
      const bytes = payloadBytes(n) - 2 + (res.notes.length ? 1 : 0);
      if (res.notes.length && size + bytes > BATCH_RESPONSE_BYTES) {
        res.deferred = found.slice(at + k);
        return res;
      }
      size += bytes;
      res.notes.push(n);
    }
  }
  return res;
}

export async function conflict(v: string, id: string, item?: NoteItem): Promise<HttpError> {
  const current = await readNote(v, item ?? (await getNoteItem(v, id)));
  return new HttpError(409, 'version_conflict', { current });
}

// ---- writes ----

export async function createNote(
  v: string,
  sub: string,
  input: { path: unknown; body: unknown },
): Promise<Note> {
  const requested = validNotePath(input.path);
  if (input.body !== undefined && typeof input.body !== 'string') {
    throw new HttpError(400, 'invalid_body');
  }
  const body = input.body ?? '';
  checkSize(body);
  const path = await canonicalPath(v, requested, ancestorFolders(requested).length);

  const id = crypto.randomUUID();
  const objectKey = noteObjectKey(v, id);
  const s3VersionId = await putBody(objectKey, body);
  const now = new Date().toISOString();
  const pk = pathKey(path);

  const base: TxItem[] = [
    {
      Put: {
        TableName: TABLE,
        Item: { ...keys.pathLock(v, pk), type: 'PathLock', noteId: id },
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
    historyPut(v, id, 1, s3VersionId, now, sub),
    ...folderUpserts(v, ancestorFolders(path)),
  ];
  const idx = indexDiff(
    v,
    id,
    { tags: [], links: [] },
    indexOf(body),
    MAX_TX_ITEMS - base.length - 2, // + the Note item and the vault guard
  );
  const item: NoteItem = {
    id,
    path,
    pathKey: pk,
    title: titleFromPath(path),
    tags: idx.tags,
    linkTargets: idx.links,
    version: 1,
    updatedAt: now,
    updatedBy: sub,
    s3VersionId,
  };
  const noteput: TxItem = {
    Put: {
      TableName: TABLE,
      Item: { ...keys.note(v, id), type: 'Note', ...item },
      ConditionExpression: 'attribute_not_exists(PK)',
    },
  };
  const [lock, ...rest] = base;
  const GUARD_AT = 2;
  try {
    await transact([lock as TxItem, noteput, vaultLive(v), ...rest, ...idx.ops]);
  } catch (err) {
    const taken = canceledAt(err, 0);
    const gone = canceledAt(err, GUARD_AT);
    if (taken || gone || isTxConflict(err)) {
      // The object version is unreferenced; drop it (best effort).
      await dropVersion(objectKey, s3VersionId);
      throw gone ? vaultGone() : taken ? new HttpError(409, 'path_taken') : busy();
    }
    throw err;
  }
  await enqueueIndex(v, id, 'upsert', 1);
  return { ...toMeta(item), body };
}

/**
 * Save flow: PutObject (new S3 version) -> one transaction that bumps the version only if it
 * still equals `expected`, records history, swaps the path lock on rename and diffs the index.
 */
export async function saveNote(
  v: string,
  sub: string,
  id: string,
  expected: number,
  input: { body: unknown; path?: unknown },
): Promise<NoteMeta> {
  if (typeof input.body !== 'string') throw new HttpError(400, 'invalid_body');
  const body = input.body;
  checkSize(body);
  const newPath = input.path === undefined ? undefined : validNotePath(input.path);

  const cur = await getNoteItem(v, id);
  if (cur.version !== expected) throw await conflict(v, id, cur);

  const path =
    newPath === undefined
      ? cur.path
      : await canonicalPath(v, newPath, ancestorFolders(newPath).length);
  const pk = pathKey(path);
  const renamed = pk !== cur.pathKey;

  const s3VersionId = await putBody(noteObjectKey(v, id), body);
  const now = new Date().toISOString();
  const version = expected + 1;

  const items: TxItem[] = [
    { Update: { TableName: TABLE, Key: keys.note(v, id), UpdateExpression: '' } }, // filled below
    historyPut(v, id, version, s3VersionId, now, sub),
  ];
  const LOCK_INDEX = 3;
  if (renamed) {
    items.push(
      { Delete: { TableName: TABLE, Key: keys.pathLock(v, cur.pathKey) } },
      {
        Put: {
          TableName: TABLE,
          Item: { ...keys.pathLock(v, pk), type: 'PathLock', noteId: id },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      ...folderUpserts(v, ancestorFolders(path)),
    );
  }
  const GUARD_AT = items.length;
  items.push(vaultLive(v));
  const idx = indexDiff(
    v,
    id,
    { tags: cur.tags ?? [], links: cur.linkTargets ?? [] },
    indexOf(body),
    MAX_TX_ITEMS - items.length,
  );
  items[0] = {
    Update: {
      TableName: TABLE,
      Key: keys.note(v, id),
      UpdateExpression:
        'SET #version = :next, #s3v = :s3v, #updatedAt = :now, #updatedBy = :sub, #path = :path, ' +
        '#pathKey = :pathKey, #title = :title, #tags = :tags, #linkTargets = :links',
      ConditionExpression: '#version = :expected',
      ExpressionAttributeNames: {
        '#version': 'version',
        '#s3v': 's3VersionId',
        '#updatedAt': 'updatedAt',
        '#updatedBy': 'updatedBy',
        '#path': 'path',
        '#pathKey': 'pathKey',
        '#title': 'title',
        '#tags': 'tags',
        '#linkTargets': 'linkTargets',
      },
      ExpressionAttributeValues: {
        ':expected': expected,
        ':next': version,
        ':s3v': s3VersionId,
        ':now': now,
        ':sub': sub,
        ':path': path,
        ':pathKey': pk,
        ':title': titleFromPath(path),
        ':tags': idx.tags,
        ':links': idx.links,
      },
    },
  };

  try {
    // On TransactionConflict, retry the same items (same s3VersionId, no new S3 write) unless
    // the note has moved past `expected` meanwhile.
    await transact([...items, ...idx.ops], async () => {
      const fresh = await getNoteItem(v, id);
      if (fresh.version !== expected) throw await conflict(v, id, fresh);
    });
  } catch (err) {
    if (canceledAt(err, GUARD_AT)) {
      // Nothing may be left behind under a vault that is being purged.
      await dropVersion(noteObjectKey(v, id), s3VersionId);
      throw vaultGone();
    }
    // The S3 version we wrote stays as an unreferenced "latest"; reads never use latest.
    if (canceledAt(err, 0)) throw await conflict(v, id);
    if (renamed && canceledAt(err, LOCK_INDEX)) throw new HttpError(409, 'path_taken');
    if (isTxConflict(err)) throw await conflict(v, id);
    throw err;
  }
  await enqueueIndex(v, id, 'upsert', version);
  // M9: links to the old path (or title) are rewritten asynchronously (search/relink.ts).
  if (renamed) {
    await enqueueRelink(
      { vaultId: v, noteId: id, fromPath: cur.path, toPath: path, userId: sub },
      version,
    );
  }
  return {
    id,
    path,
    title: titleFromPath(path),
    tags: idx.tags,
    version,
    updatedAt: now,
    updatedBy: sub,
    ...(cur.publicToken ? { publicToken: cur.publicToken } : {}),
  };
}

/** Attempts of moveNote when the note keeps changing (or the vault is busy) underneath. */
export const MOVE_ATTEMPTS = 5;

/**
 * M12: moves (or re-cases) note `id` to `newPath` with its current body. It is saveNote's
 * rename path, so the path lock swaps, the version goes up (clients refetch), and history,
 * search and the relink of [[path links]] follow. On version_conflict or busy it re-reads and
 * tries again, up to MOVE_ATTEMPTS. A note already at exactly `newPath` is answered unchanged.
 * 404 note_not_found when it is gone (trashed meanwhile), 409 path_taken on a clash.
 */
export async function moveNote(
  v: string,
  sub: string,
  id: string,
  newPath: string,
): Promise<NoteMeta> {
  for (let attempt = 1; ; attempt++) {
    const cur = await getNoteItem(v, id);
    if (cur.path === newPath) return toMeta(cur);
    const body = await getBody(noteObjectKey(v, id), cur.s3VersionId);
    try {
      return await saveNote(v, sub, id, cur.version, { body, path: newPath });
    } catch (err) {
      const retry =
        err instanceof HttpError && (err.error === 'version_conflict' || err.error === 'busy');
      if (!retry || attempt >= MOVE_ATTEMPTS) throw err;
      await txRetry.sleep(txRetry.delay(attempt));
    }
  }
}

// ---- history ----

export async function listHistory(v: string, id: string): Promise<HistoryEntry[]> {
  await getNoteItem(v, id);
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': keys.noteVerPrefix(id) },
    ScanIndexForward: false,
  });
  return items.map((i) => ({
    version: i.version as number,
    updatedAt: i.updatedAt as string,
    updatedBy: i.updatedBy as string,
  }));
}

export function parseVersion(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'invalid_version');
  return n;
}

async function getVersionItem(v: string, id: string, version: number) {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.noteVer(v, id, version), ConsistentRead: true }),
  );
  if (!Item) throw new HttpError(404, 'version_not_found');
  return Item as { version: number; updatedAt: string; updatedBy: string; s3VersionId: string };
}

/** That version's body; path/title are the note's current ones, tags are parsed from the body. */
export async function getVersion(v: string, id: string, version: number): Promise<Note> {
  const note = await getNoteItem(v, id);
  const ver = await getVersionItem(v, id, version);
  const body = await getBody(noteObjectKey(v, id), ver.s3VersionId);
  return {
    ...toMeta(note),
    version: ver.version,
    updatedAt: ver.updatedAt,
    updatedBy: ver.updatedBy,
    tags: indexOf(body).tags,
    body,
  };
}

/** Restore = a normal If-Match save of the old version's body. */
export async function restoreNote(
  v: string,
  sub: string,
  id: string,
  expected: number,
  version: number,
): Promise<NoteMeta> {
  const ver = await getVersionItem(v, id, version);
  const body = await getBody(noteObjectKey(v, id), ver.s3VersionId);
  return saveNote(v, sub, id, expected, { body });
}

// ---- backlinks, tree, tags ----

export async function backlinks(v: string, id: string): Promise<NoteMeta[]> {
  const note = await getNoteItem(v, id);
  const targets = [
    ...new Set([linkTargetKey(note.title), linkTargetKey(note.pathKey ?? pathKey(note.path))]),
  ];
  const results = await Promise.all(
    targets.map((t) =>
      queryAll({
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': keys.backlinkPK(v, t) },
      }),
    ),
  );
  const ids = [...new Set(results.flat().map((i) => String(i.GSI1SK).replace(/^NOTE#/, '')))];
  if (!ids.length) return [];
  const items = await batchGet(ids.map((src) => keys.note(v, src)));
  return items.map(toMeta).sort((a, b) => a.path.localeCompare(b.path));
}

export async function listNoteItems(v: string, projection?: string[], consistent = false) {
  return queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'NOTE#' },
    ...(consistent ? { ConsistentRead: true } : {}),
    ...(projection
      ? {
          ProjectionExpression: projection.map((_, i) => `#p${i}`).join(', '),
          ExpressionAttributeNames: Object.fromEntries(projection.map((p, i) => [`#p${i}`, p])),
        }
      : {}),
  });
}

export async function tagCounts(
  v: string,
  allowed?: ReadonlySet<string>,
): Promise<{ tag: string; count: number }[]> {
  const counts = new Map<string, number>();
  for (const i of await listNoteItems(v, allowed ? ['id', 'tags'] : ['tags'])) {
    if (allowed && !allowed.has(String(i.id))) continue;
    for (const t of (i.tags as string[] | undefined) ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
