/**
 * M9 rename relinks, run by the indexer (handlers/indexer.ts) for a RelinkMessage.
 *
 * Sources are the notes with Link items for the old title key or the old path key (GSI1
 * backlinks). Their Link items still name the old keys until this rewrite saves them; the
 * renamed note shows up only when it links to itself. Each source's current body goes through
 * core rewriteWikilinks and, when something changed, is saved with saveNote (If-Match = the
 * version read, updatedBy = the renaming user), re-reading on a conflict. Such a save never
 * changes a path, so it never enqueues another relink, and a source already rewritten has
 * nothing left to change: redelivery is harmless.
 *
 * Duplicate titles: [[Foo]] resolves to the 'Foo' note with the lowest path. When another
 * note with the old title sorted before the renamed one, bare [[Foo]] links never pointed at
 * it and must stay; rewriteWikilinks cannot leave them alone while rewriting path links in the
 * same body, so such sources are only rewritten when every link that would change is a path
 * link (others are logged and left as they are).
 *
 * The same rule at the new path: when another note already wins the new title there (a lower
 * path with that title), a bare [[New]] would point at it, so bare links that followed the
 * renamed note become path links ([[folder/New]], rewriteWikilinks bareAs 'path'), on a pure
 * move too. A root path has no path-link form; such sources are treated like a lost old title.
 *
 * Time budget: the indexer has 60 s. Sources are rewritten 4 at a time, and no new one is
 * started once less than `relinkLimits.reserveMs` is left; the rest go to a continuation
 * message (queue.ts enqueueRelinkContinuation) at the end of the vault's FIFO group. A
 * continuation rewrites towards the note's current path, in case it moved again meanwhile.
 */
import { rewriteWikilinks } from '@notes/core';
import { queryAll } from '../db/batch';
import { isVaultLive } from '../db/guards';
import { keys, noteObjectKey } from '../db/keys';
import { getBody } from '../db/s3';
import { HttpError } from '../http';
import { titleFromPath } from '../lib/parse';
import { getNoteItem, linkTargetKey, listNoteItems, saveNote } from '../repo/notes';
import { enqueueRelinkContinuation, type RelinkMessage } from './queue';

/** Conflicting concurrent saves of one source are retried this many times. */
export const RELINK_RETRIES = 3;

export const relinkLimits = {
  /** Start no new source save once less than this is left in the Lambda (ms). */
  reserveMs: 15_000,
  /** Source notes rewritten at once. */
  concurrency: 4,
  /** Source ids per continuation message (SQS bodies are capped at 256 KB). */
  idsPerMessage: 4000,
  /** Continuations before giving up (logged; the remaining links keep the old path). */
  maxHops: 50,
};

/** Remaining Lambda time; absent when the caller has no deadline (tests, scripts). */
export type Clock = { getRemainingTimeInMillis(): number };

type NotePath = { id?: unknown; path?: unknown };

/**
 * True when a note at `path` wins bare [[its title]] among `notes` (the note `noteId` itself
 * left out). Same order as core resolveWikilink: the lowest path wins.
 */
function winsTitle(notes: NotePath[], noteId: string, path: string): boolean {
  const title = titleFromPath(path).toLowerCase();
  return notes
    .filter((i) => i.id !== noteId && titleFromPath(String(i.path)).toLowerCase() === title)
    .every((o) => path < String(o.path));
}

async function sourcesOf(v: string, targets: string[]): Promise<string[]> {
  const rows = await Promise.all(
    targets.map((t) =>
      queryAll({
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': keys.backlinkPK(v, t) },
      }),
    ),
  );
  return [...new Set(rows.flat().map((r) => String(r.GSI1SK).replace(/^NOTE#/, '')))].sort();
}

type Outcome = 'saved' | 'unchanged' | 'skipped' | 'vault_gone';
type BareAs = 'title' | 'path';

async function relinkOne(
  m: RelinkMessage,
  src: string,
  bareMayChange: boolean,
  bareAs: BareAs,
): Promise<Outcome> {
  const v = m.vaultId;
  for (let attempt = 0; ; attempt++) {
    let item: Awaited<ReturnType<typeof getNoteItem>>;
    try {
      item = await getNoteItem(v, src);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return 'skipped'; // deleted meanwhile
      throw err;
    }
    const body = await getBody(noteObjectKey(v, src), item.s3VersionId);
    const next = rewriteWikilinks(body, m.fromPath, m.toPath, { bareAs });
    if (next.count === 0) return 'unchanged';
    if (!bareMayChange && rewriteWikilinks(body, m.fromPath, m.fromPath).count !== next.count) {
      console.warn('relink: source mixes links to two notes titled alike; left as is', {
        vaultId: v,
        noteId: src,
      });
      return 'skipped';
    }
    try {
      await saveNote(v, m.userId, src, item.version, { body: next.body });
      return 'saved';
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      if (err.status === 403) return 'vault_gone';
      const retryable = err.error === 'version_conflict' || err.error === 'busy';
      if (retryable && attempt < RELINK_RETRIES) continue;
      // Too large after the rewrite, deleted, or still contended: leave this one.
      console.warn('relink: source not rewritten', { vaultId: v, noteId: src, error: err.error });
      return 'skipped';
    }
  }
}

/** In a continuation, the note's current path (it may have moved again since). */
async function currentPath(m: RelinkMessage): Promise<string> {
  if (m.sources === undefined) return m.toPath;
  try {
    return (await getNoteItem(m.vaultId, m.noteId)).path;
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return m.toPath;
    throw err;
  }
}

export async function relink(msg: RelinkMessage, clock?: Clock): Promise<void> {
  const v = msg.vaultId;
  if (!(await isVaultLive(v))) {
    console.info(`relink: vault ${v} is deleted or being deleted; skipping`);
    return;
  }
  const m: RelinkMessage = { ...msg, toPath: await currentPath(msg) };
  const titleChanged = titleFromPath(m.fromPath) !== titleFromPath(m.toPath);
  const notes = await listNoteItems(v, ['id', 'path']);
  const ownedOld = winsTitle(notes, m.noteId, m.fromPath);
  const winsNew = winsTitle(notes, m.noteId, m.toPath);
  // Bare links that resolved to this note may follow it: as [[New]] when it wins that title
  // at the new path, else as a path link (impossible at the vault root).
  const bareFollow = ownedOld && (winsNew || m.toPath.includes('/'));
  const bareAs: BareAs = bareFollow && !winsNew ? 'path' : 'title';
  const bareChanges = bareFollow && (titleChanged || bareAs === 'path');
  const pathKeyOld = linkTargetKey(m.fromPath);
  const titleKeyOld = linkTargetKey(titleFromPath(m.fromPath));
  const targets = [...new Set(bareChanges ? [titleKeyOld, pathKeyOld] : [pathKeyOld])];
  const sources = m.sources ?? (await sourcesOf(v, targets));
  const counts: Record<Outcome, number> = { saved: 0, unchanged: 0, skipped: 0, vault_gone: 0 };
  const outOfTime = () =>
    clock !== undefined && clock.getRemainingTimeInMillis() < relinkLimits.reserveMs;

  // A small pool: each worker takes the next source while there is time and the vault lives.
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < sources.length && !outOfTime()) {
      const src = sources[next++] as string;
      const outcome = await relinkOne(m, src, bareChanges, bareAs);
      counts[outcome]++;
      if (outcome === 'vault_gone') stop = true;
    }
  };
  await Promise.all(Array.from({ length: relinkLimits.concurrency }, worker));

  const rest = stop ? [] : sources.slice(next);
  const hop = (m.hop ?? 0) + 1;
  if (rest.length && hop > relinkLimits.maxHops) {
    console.error('relink: gave up after too many continuations', {
      vaultId: v,
      noteId: m.noteId,
      left: rest.length,
    });
  } else if (rest.length) {
    for (let i = 0; i < rest.length; i += relinkLimits.idsPerMessage) {
      await enqueueRelinkContinuation(msg, rest.slice(i, i + relinkLimits.idsPerMessage), hop);
    }
  }
  console.info('relink done', {
    vaultId: v,
    noteId: m.noteId,
    sources: sources.length,
    continued: rest.length,
    ...counts,
  });
}
