/** Applying queued note changes to a vault's index, or rebuilding it from scratch. */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db/client';
import { isVaultLive } from '../db/guards';
import { keys, noteObjectKey } from '../db/keys';
import { getBody } from '../db/s3';
import { listNoteItems } from '../repo/notes';
import {
  discardDoc,
  loadIndex,
  newIndex,
  type SearchIndex,
  saveIndex,
  toDoc,
  upsertDoc,
} from './index';
import type { IndexMessage } from './queue';

/** Runs `fn` over `xs` with at most `limit` in flight; results keep the input order. */
export async function mapLimit<T, R>(
  xs: readonly T[],
  limit: number,
  fn: (x: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  const worker = async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, worker));
  return out;
}

type NoteRow = Record<string, unknown> & {
  id: string;
  title: string;
  path: string;
  s3VersionId: string;
};

/**
 * The note's index document, its body read at the pinned S3 version. A body that cannot be
 * read is logged and indexed as empty (title, path and tags still are): one bad object must
 * not fail the vault's whole batch, again on every retry, until the messages hit the DLQ.
 */
async function docOf(v: string, item: NoteRow) {
  let body = '';
  try {
    body = await getBody(noteObjectKey(v, item.id), item.s3VersionId);
  } catch (error) {
    console.error('search: note body unreadable; indexing it without', {
      vaultId: v,
      noteId: item.id,
      error,
    });
  }
  return toDoc(item, body);
}

/**
 * A fresh index of every note in the vault, each body read at its pinned S3 version. The Note
 * items are read consistently, so the rebuild already reflects every upsert in its batch.
 */
export async function rebuildIndex(v: string): Promise<SearchIndex> {
  const items = (await listNoteItems(v, undefined, true)) as NoteRow[];
  const ms = newIndex();
  ms.addAll(await mapLimit(items, 16, (i) => docOf(v, i)));
  return ms;
}

/**
 * Applies one vault's messages (in queue order) to its index and saves it once. A missing,
 * unreadable or outdated index, or a `rebuild` message, means a full rebuild instead, which
 * already reflects every message in the batch.
 *
 * A vault that is being deleted (META marked `deleting`) or already purged (no META) is
 * skipped and its messages acknowledged: writing its index would recreate an object under the
 * prefix the purge is emptying. META is checked before the work and again right before the
 * save, so only a save already in flight when the purge starts can slip through.
 */
export async function indexVault(v: string, msgs: readonly IndexMessage[]): Promise<void> {
  if (!(await isVaultLive(v))) {
    console.info(`search: vault ${v} is deleted or being deleted; skipping its index`);
    return;
  }
  const loaded = msgs.some((m) => m.op === 'rebuild') ? undefined : await loadIndex(v);
  let ms: SearchIndex;
  if (loaded?.kind === 'ok') {
    ms = loaded.index;
    // Only the last op per note matters; upserts read the note's current state anyway.
    const last = new Map<string, 'upsert' | 'delete'>();
    for (const m of msgs) if (m.op !== 'rebuild') last.set(m.noteId, m.op);
    const updates = await mapLimit([...last], 8, async ([id, op]) => {
      if (op === 'delete') return { id };
      const { Item } = await ddb.send(
        new GetCommand({ TableName: TABLE, Key: keys.note(v, id), ConsistentRead: true }),
      );
      // Deleted since the message was sent: its delete message follows, but drop it now.
      return Item ? { id, doc: await docOf(v, Item as NoteRow) } : { id };
    });
    for (const u of updates) {
      if (u.doc) upsertDoc(ms, u.doc);
      else discardDoc(ms, u.id);
    }
  } else {
    if (loaded?.kind === 'corrupt')
      console.warn(`index of ${v} unreadable; rebuilding`, loaded.error);
    ms = await rebuildIndex(v);
  }
  if (!(await isVaultLive(v))) {
    console.info(`search: vault ${v} started deleting during indexing; not saving`);
    return;
  }
  await saveIndex(v, ms);
}
