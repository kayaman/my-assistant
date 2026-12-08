/**
 * Events PurgeFn (handlers/purge.ts) handles, and the delayed queue that feeds it.
 *
 *   { vaultId, hop? }            purge one vault of a deleted account (hop: continuation count)
 *   { kind: 'account', sub, pass? }  finish deleting the account `sub` (repo/account.ts)
 *   { kind: 'trash', vaultId, sk }   purge one trash item marked `purging` (repo/trash.ts)
 *
 * They arrive as direct async invocations (InvocationType Event: Lambda retries twice, then the
 * PurgeFailures destination keeps the event) or as SQS messages on PURGE_QUEUE_URL, a standard
 * queue whose messages are delivered after a delay (a Lambda cannot delay its own invocation).
 * The queue redrives to PurgeFailures too.
 */
import { SendMessageBatchCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

export type VaultPurgeEvent = { vaultId: string; hop?: number };
export type AccountEvent = { kind: 'account'; sub: string; pass?: number };
/** `sk`: TRASH#NOTE#id or TRASH#FILE#id in partition VAULT#vaultId. */
export type TrashPurgeEvent = { kind: 'trash'; vaultId: string; sk: string };
export type PurgeFnEvent = VaultPurgeEvent | AccountEvent | TrashPurgeEvent;

export const sqs = new SQSClient({});

/** SQS caps DelaySeconds at 15 minutes. */
export const MAX_DELAY_SECONDS = 900;

function queueUrl(): string {
  const QueueUrl = process.env.PURGE_QUEUE_URL;
  if (!QueueUrl) throw new Error('PURGE_QUEUE_URL is not set');
  return QueueUrl;
}

/** Delivers `event` to PurgeFn after `delaySeconds` (clamped to 0..900). */
export async function sendDelayed(event: PurgeFnEvent, delaySeconds: number): Promise<void> {
  const QueueUrl = queueUrl();
  await sqs.send(
    new SendMessageCommand({
      QueueUrl,
      MessageBody: JSON.stringify(event),
      DelaySeconds: Math.max(0, Math.min(MAX_DELAY_SECONDS, Math.ceil(delaySeconds))),
    }),
  );
}

/** Queues `events` for PurgeFn now, 10 per SendMessageBatch; throws if any entry failed. */
export async function sendNow(events: PurgeFnEvent[]): Promise<void> {
  const QueueUrl = queueUrl();
  for (let i = 0; i < events.length; i += 10) {
    const chunk = events.slice(i, i + 10);
    const out = await sqs.send(
      new SendMessageBatchCommand({
        QueueUrl,
        Entries: chunk.map((e, j) => ({ Id: String(j), MessageBody: JSON.stringify(e) })),
      }),
    );
    if (out?.Failed?.length) {
      const f = out.Failed[0];
      throw new Error(
        `SendMessageBatch: ${out.Failed.length} failed, e.g. ${f?.Code} ${f?.Message ?? ''}`,
      );
    }
  }
}
