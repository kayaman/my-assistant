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
 */
import { rewriteWikilinks } from '@notes/core';
import { queryAll } from '../db/batch';
import { isVaultLive } from '../db/guards';
import { keys, noteObjectKey } from '../db/keys';
import { getBody } from '../db/s3';
import { HttpError } from '../http';
import { titleFromPath } from '../lib/parse';
import { getNoteItem, linkTargetKey, listNoteItems, saveNote } from '../repo/notes';
import type { RelinkMessage } from './queue';

/** Conflicting concurrent saves of one source are retried this many times. */
export const RELINK_RETRIES = 3;

/** True when bare [[old title]] links resolved to the renamed note before the rename. */
async function ownsTitle(m: RelinkMessage): Promise<boolean> {
  const title = titleFromPath(m.fromPath).toLowerCase();
  const others = (await listNoteItems(m.vaultId, ['id', 'path'])).filter(
    (i) => i.id !== m.noteId && titleFromPath(String(i.path)).toLowerCase() === title,
  );
  // Same order as core resolveWikilink: the lowest path wins.
  return others.every((o) => m.fromPath < String(o.path));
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

async function relinkOne(m: RelinkMessage, src: string, titleIsMine: boolean): Promise<Outcome> {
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
    const next = rewriteWikilinks(body, m.fromPath, m.toPath);
    if (next.count === 0) return 'unchanged';
    if (!titleIsMine && rewriteWikilinks(body, m.fromPath, m.fromPath).count !== next.count) {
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

export async function relink(m: RelinkMessage): Promise<void> {
  const v = m.vaultId;
  if (!(await isVaultLive(v))) {
    console.info(`relink: vault ${v} is deleted or being deleted; skipping`);
    return;
  }
  const titleChanged = titleFromPath(m.fromPath) !== titleFromPath(m.toPath);
  const titleIsMine = !titleChanged || (await ownsTitle(m));
  const pathKeyOld = linkTargetKey(m.fromPath);
  const titleKeyOld = linkTargetKey(titleFromPath(m.fromPath));
  // Bare-title links only change when the title did and they resolved to this note.
  const targets = [
    ...new Set(titleChanged && titleIsMine ? [titleKeyOld, pathKeyOld] : [pathKeyOld]),
  ];
  const sources = await sourcesOf(v, targets);
  const counts: Record<Outcome, number> = { saved: 0, unchanged: 0, skipped: 0, vault_gone: 0 };
  for (const src of sources) {
    const outcome = await relinkOne(m, src, titleIsMine);
    counts[outcome]++;
    if (outcome === 'vault_gone') break;
  }
  console.info('relink done', { vaultId: v, noteId: m.noteId, sources: sources.length, ...counts });
}
