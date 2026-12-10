/**
 * MoveFn (M12): moves folder `from` with everything under it to `to` (Job.from / Job.to, both
 * stored casing, validated by jobs/api.ts startMove), as the user who started the job.
 *
 *  1. Folder items: `to`, its ancestors and every subfolder of `from` remapped are upserted.
 *     A case-only rename ('a' -> 'A') keeps the same (lowercased) keys, so the display path of
 *     each folder item under `from` is rewritten instead, before any note moves (canonicalPath
 *     then gives the notes the new casing).
 *  2. Sweep, up to MAX_PASSES passes: every note under `from` goes through moveNote (saveNote's
 *     rename path: path lock swap, version bump, history, search, relink) and every file, ready
 *     or pending, through moveFile, to its remapped folder. Each pass re-lists, so notes and
 *     files created under `from` while it ran are caught; it stops when a pass finds nothing.
 *  3. The old folder items are deleted, deepest first, `from` last. Anything still under
 *     `from` (a name clash at the target, counted in stats.skipped, or a write racing the last
 *     pass) keeps its folders.
 *
 * Idempotent: it only ever moves what is still under `from`, and upserts are if_not_exists, so
 * running it again over a half-done move (a dead worker) finishes it and over a finished one
 * changes nothing. Trashed notes and files (TRASH# items) are not listed and keep their path.
 */
import { DeleteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ancestorFolders, isUnderFolder, pathKey, remapPath } from '@notes/core';
import type { Context } from 'aws-lambda';
import { queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { keys } from '../db/keys';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';
import { listFiles, moveFile } from '../repo/files';
import { folderUpserts, listNoteItems, MAX_TX_ITEMS, moveNote } from '../repo/notes';
import { checkAborted, JobError, type JobEvent, runJob } from './run';
import { getJob, type JobStats } from './store';

/** Sweeps over `from` before giving up on stragglers. */
export const MAX_PASSES = 3;

export const moveLimits = {
  /** Notes (or files) moved at once. */
  concurrency: 4,
};

/** Test seams: called after the folder step, after each note moved and after each pass. */
export const moveHooks = {
  afterFolders: async (): Promise<void> => {},
  afterNote: async (): Promise<void> => {},
  afterPass: async (_pass: number): Promise<void> => {},
};

const isCode = (err: unknown, ...codes: string[]) =>
  err instanceof HttpError && codes.includes(err.error);

const isConditionFailed = (err: unknown) =>
  (err as { name?: string })?.name === 'ConditionalCheckFailedException';

/** Display paths of the folder items at or below `from`. */
async function foldersUnder(v: string, from: string): Promise<string[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': `FOLDER#${pathKey(from)}` },
    ConsistentRead: true,
  });
  return items.map((i) => String(i.path)).filter((p) => isUnderFolder(p, from));
}

/** Upserts folder items (if_not_exists), chunked to fit a transaction with the vault guard. */
async function upsertFolders(v: string, folders: string[]): Promise<void> {
  const unique = [...new Map(folders.map((f) => [pathKey(f), f])).values()];
  const size = MAX_TX_ITEMS - 1;
  for (let at = 0; at < unique.length; at += size) {
    const part = folderUpserts(v, unique.slice(at, at + size));
    try {
      await transact([...part, vaultLive(v)]);
    } catch (err) {
      if (canceledAt(err, part.length)) throw new JobError('forbidden');
      if (isTxConflict(err)) throw new JobError('busy');
      throw err;
    }
  }
}

/** Case-only rename: rewrites the display path of each existing folder item. */
async function recaseFolders(v: string, folders: string[], from: string, to: string) {
  for (const f of folders) {
    const path = remapPath(f, from, to);
    if (path === f) continue;
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: TABLE,
          Key: keys.folder(v, f),
          UpdateExpression: 'SET #path = :path',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#path': 'path' },
          ExpressionAttributeValues: { ':path': path },
        }),
      );
    } catch (err) {
      if (!isConditionFailed(err)) throw err; // deleted meanwhile: nothing to re-case
    }
  }
}

/**
 * Runs `fn` over `items`, `moveLimits.concurrency` at a time. After a failure no new item is
 * started, and the first error is thrown once the ones in flight have settled, so nothing is
 * still writing when the job is marked failed.
 */
async function eachLimited<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  let failure: { err: unknown } | undefined;
  const worker = async () => {
    while (!failure && queue.length) {
      const item = queue.shift() as T;
      try {
        await fn(item);
      } catch (err) {
        failure ??= { err };
      }
    }
  };
  const n = Math.max(1, Math.min(moveLimits.concurrency, queue.length));
  await Promise.all(Array.from({ length: n }, worker));
  if (failure) throw failure.err;
}

type Contents = { notes: { id: string; path: string }[]; files: { id: string; folder: string }[] };

/** Notes and files (ready or pending) at or below `from` whose path passes `keep`. */
async function contents(v: string, from: string, keep: (p: string) => boolean): Promise<Contents> {
  const [notes, files] = await Promise.all([listNoteItems(v, ['id', 'path'], true), listFiles(v)]);
  const want = (p: string) => isUnderFolder(p, from) && keep(p);
  return {
    notes: notes
      .map((n) => ({ id: String(n.id), path: String(n.path) }))
      .filter((n) => want(n.path)),
    files: files
      .filter((f) => f.folder !== '' && want(f.folder))
      .map((f) => ({ id: f.id, folder: f.folder })),
  };
}

/** Folders that must stay under `from`: those holding a note or file still there. */
async function leftoverFolders(v: string, from: string): Promise<string[]> {
  const left = await contents(v, from, () => true);
  return [
    ...left.notes.flatMap((n) => ancestorFolders(n.path)),
    ...left.files.flatMap((f) => [...ancestorFolders(f.folder), f.folder]),
  ].filter((f) => isUnderFolder(f, from));
}

export async function moveFolder(
  v: string,
  from: string,
  to: string,
  actor: string,
  signal: AbortSignal,
): Promise<JobStats> {
  const caseOnly = pathKey(from) === pathKey(to);
  const stats: JobStats = { notes: 0, files: 0, skipped: 0, renamed: 0 };
  const skipped = new Set<string>();

  // 1. Target folders (or the new casing), so files can move into them.
  const targets = async () => {
    const old = await foldersUnder(v, from);
    if (caseOnly) await recaseFolders(v, old, from, to);
    else
      await upsertFolders(v, [...ancestorFolders(to), ...old.map((f) => remapPath(f, from, to))]);
  };
  checkAborted(signal);
  await targets();
  await moveHooks.afterFolders();

  // 2. Sweep.
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    checkAborted(signal);
    // In a case-only rename everything stays under `from`: what still has the old casing is due.
    const due = await contents(v, from, (p) => remapPath(p, from, to) !== p);
    due.notes = due.notes.filter((n) => !skipped.has(n.id));
    due.files = due.files.filter((f) => !skipped.has(f.id));
    if (!due.notes.length && !due.files.length) break;
    // Subfolders created since the last pass need their target before files move in.
    if (pass > 0) await targets();
    await eachLimited(due.notes, async (n) => {
      checkAborted(signal);
      try {
        await moveNote(v, actor, n.id, remapPath(n.path, from, to));
        stats.notes++;
      } catch (err) {
        if (isCode(err, 'path_taken')) skipped.add(n.id);
        else if (!isCode(err, 'note_not_found')) throw err; // trashed meanwhile: stays there
      }
      await moveHooks.afterNote();
    });
    await eachLimited(due.files, async (f) => {
      checkAborted(signal);
      try {
        await moveFile(v, f.id, remapPath(f.folder, from, to));
        stats.files++;
      } catch (err) {
        if (isCode(err, 'path_taken')) skipped.add(f.id);
        else if (!isCode(err, 'not_found')) throw err;
      }
    });
    await moveHooks.afterPass(pass);
  }
  stats.skipped = skipped.size;

  // 3. Old folders: deepest first, `from` itself last, keeping those still holding something.
  if (!caseOnly) {
    checkAborted(signal);
    const keep = new Set((await leftoverFolders(v, from)).map(pathKey));
    const old = (await foldersUnder(v, from)).sort((a, b) => b.length - a.length);
    for (const f of old.filter((f) => !keep.has(pathKey(f)))) {
      await ddb.send(new DeleteCommand({ TableName: TABLE, Key: keys.folder(v, f) }));
    }
    // A note created there between the last pass and the deletes gets its folders back.
    const late = await leftoverFolders(v, from);
    if (late.length) await upsertFolders(v, late);
  }
  return stats;
}

async function work(job: JobEvent, signal: AbortSignal): Promise<JobStats> {
  const item = await getJob(job.vaultId, job.jobId);
  if (item?.kind !== 'move' || !item.from || !item.to) throw new JobError('internal');
  try {
    return await moveFolder(job.vaultId, item.from, item.to, item.createdBy, signal);
  } catch (err) {
    // Refusals from the repo code (vault being deleted, busy) keep their code.
    if (err instanceof HttpError) throw new JobError(err.error);
    throw err;
  }
}

export const handler = (event: unknown, ctx?: Context) => runJob('move', event, ctx, work);
