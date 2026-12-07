/**
 * Index update queue: SQS FIFO, MessageGroupId = vaultId, so each vault has at most one
 * indexer batch in flight and its index is never updated by two writers at once.
 * The queue URL comes from INDEX_QUEUE_URL.
 */
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

export const sqs = new SQSClient({});

export type IndexOp = 'upsert' | 'delete';
/** `rebuild` is internal: sent by the search route when a vault has no (readable) index. */
export type IndexMessage =
  | { vaultId: string; noteId: string; op: IndexOp }
  | { vaultId: string; op: 'rebuild' };

let warned = false;

async function send(msg: IndexMessage, dedupId: string): Promise<void> {
  const url = process.env.INDEX_QUEUE_URL;
  if (!url) {
    if (!warned) console.warn('INDEX_QUEUE_URL is not set: search indexing is disabled');
    warned = true;
    return;
  }
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: url,
      MessageBody: JSON.stringify(msg),
      MessageGroupId: msg.vaultId,
      MessageDeduplicationId: dedupId,
    }),
  );
}

/**
 * Ask the indexer to (re)index or drop one note. Call it after the DynamoDB transaction has
 * committed. It never throws: the index is eventually consistent, so a lost message only
 * delays search until the note's next write or a rebuild; failing the user's save over it
 * would be worse.
 */
export async function enqueueIndex(
  vaultId: string,
  noteId: string,
  op: IndexOp,
  version?: number,
): Promise<void> {
  const tag = op === 'delete' ? 'del' : String(version ?? 'x');
  try {
    await send({ vaultId, noteId, op }, `${noteId}-${tag}-${Date.now()}`);
  } catch (err) {
    console.error(`enqueueIndex ${vaultId}/${noteId} ${op} failed; search may miss it`, err);
  }
}

/** Ask for a full rebuild of a vault's index; at most one per vault per minute gets through. */
export async function enqueueRebuild(vaultId: string): Promise<void> {
  try {
    await send({ vaultId, op: 'rebuild' }, `rebuild-${vaultId}-${Math.floor(Date.now() / 60_000)}`);
  } catch (err) {
    console.error(`enqueueRebuild ${vaultId} failed`, err);
  }
}

/** Parses an SQS message body; undefined when it is not a valid IndexMessage. */
export function parseIndexMessage(raw: string): IndexMessage | undefined {
  try {
    const m = JSON.parse(raw) as Record<string, unknown>;
    if (typeof m?.vaultId !== 'string' || !m.vaultId) return undefined;
    if (m.op === 'rebuild') return { vaultId: m.vaultId, op: 'rebuild' };
    if ((m.op === 'upsert' || m.op === 'delete') && typeof m.noteId === 'string' && m.noteId) {
      return { vaultId: m.vaultId, noteId: m.noteId, op: m.op };
    }
  } catch {
    // fall through
  }
  return undefined;
}
