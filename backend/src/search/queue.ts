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
/**
 * M9: a note moved from `fromPath` to `toPath`; rewrite the [[links]] pointing at it
 * (search/relink.ts), saving as `userId`. Same queue and group, so a vault's relinks and
 * index updates run one batch at a time, in order.
 *
 * A relink that runs low on time continues in a new message (`hop` >= 1) carrying the source
 * note ids it has not rewritten yet (`sources`); without `sources` they are looked up.
 */
export type RelinkMessage = {
  type: 'relink';
  vaultId: string;
  noteId: string;
  fromPath: string;
  toPath: string;
  userId: string;
  sources?: string[];
  hop?: number;
};
export type QueueMessage = IndexMessage | RelinkMessage;

let warned = false;

async function send(msg: QueueMessage, dedupId: string): Promise<void> {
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

/**
 * Queue the rest of a relink (`sources` not done yet) as continuation `hop`. Throws when the
 * message cannot be sent, so the relink being processed is retried instead of losing them.
 * The dedup id names the hop and the remaining sources, so it never matches the original
 * relink's or an earlier hop's, while a retried run that sends the same rest is deduplicated.
 */
export async function enqueueRelinkContinuation(
  m: RelinkMessage,
  sources: string[],
  hop: number,
): Promise<void> {
  const { sources: _s, hop: _h, ...base } = m;
  const tag = `${sources.length}-${sources[0] ?? ''}-${sources.at(-1) ?? ''}`;
  await send({ ...base, sources, hop }, `relink-${m.noteId}-h${hop}-${tag}`.slice(0, 128));
}

/** Ask for a full rebuild of a vault's index; at most one per vault per minute gets through. */
export async function enqueueRebuild(vaultId: string): Promise<void> {
  try {
    await send({ vaultId, op: 'rebuild' }, `rebuild-${vaultId}-${Math.floor(Date.now() / 60_000)}`);
  } catch (err) {
    console.error(`enqueueRebuild ${vaultId} failed`, err);
  }
}

/**
 * Ask for the links to a renamed note to be rewritten. Call it after the rename committed;
 * like enqueueIndex it never throws (a lost relink leaves links to the old path, as before M9).
 */
export async function enqueueRelink(
  m: Omit<RelinkMessage, 'type'>,
  version: number,
): Promise<void> {
  try {
    await send({ type: 'relink', ...m }, `relink-${m.noteId}-${version}`);
  } catch (err) {
    console.error(`enqueueRelink ${m.vaultId}/${m.noteId} failed; links keep the old path`, err);
  }
}

const nonEmpty = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

/** Parses an SQS message body; undefined when it is not a valid QueueMessage. */
export function parseIndexMessage(raw: string): QueueMessage | undefined {
  try {
    const m = JSON.parse(raw) as Record<string, unknown>;
    if (typeof m?.vaultId !== 'string' || !m.vaultId) return undefined;
    if (m.type === 'relink') {
      const { vaultId, noteId, fromPath, toPath, userId, sources, hop } = m;
      if (![noteId, fromPath, toPath, userId].every(nonEmpty)) return undefined;
      const msg: RelinkMessage = {
        type: 'relink',
        vaultId,
        noteId: noteId as string,
        fromPath: fromPath as string,
        toPath: toPath as string,
        userId: userId as string,
      };
      if (sources !== undefined) {
        if (!Array.isArray(sources) || !sources.every(nonEmpty)) return undefined;
        msg.sources = sources;
      }
      if (hop !== undefined) {
        if (typeof hop !== 'number' || !Number.isSafeInteger(hop) || hop < 0) return undefined;
        msg.hop = hop;
      }
      return msg;
    }
    if (m.op === 'rebuild') return { vaultId: m.vaultId, op: 'rebuild' };
    if ((m.op === 'upsert' || m.op === 'delete') && typeof m.noteId === 'string' && m.noteId) {
      return { vaultId: m.vaultId, noteId: m.noteId, op: m.op };
    }
  } catch {
    // fall through
  }
  return undefined;
}
