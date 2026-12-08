/**
 * Events PurgeFn (handlers/purge.ts) handles, and the delayed queue that feeds it.
 *
 *   { vaultId, hop? }            purge one vault of a deleted account (hop: continuation count)
 *   { kind: 'account', sub, pass? }  finish deleting the account `sub` (repo/account.ts)
 *
 * They arrive as direct async invocations (InvocationType Event: Lambda retries twice, then the
 * PurgeFailures destination keeps the event) or as SQS messages on PURGE_QUEUE_URL, a standard
 * queue whose messages are delivered after a delay (a Lambda cannot delay its own invocation).
 * The queue redrives to PurgeFailures too.
 */
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

export type VaultPurgeEvent = { vaultId: string; hop?: number };
export type AccountEvent = { kind: 'account'; sub: string; pass?: number };
export type PurgeFnEvent = VaultPurgeEvent | AccountEvent;

export const sqs = new SQSClient({});

/** SQS caps DelaySeconds at 15 minutes. */
export const MAX_DELAY_SECONDS = 900;

/** Delivers `event` to PurgeFn after `delaySeconds` (clamped to 0..900). */
export async function sendDelayed(event: PurgeFnEvent, delaySeconds: number): Promise<void> {
  const QueueUrl = process.env.PURGE_QUEUE_URL;
  if (!QueueUrl) throw new Error('PURGE_QUEUE_URL is not set');
  await sqs.send(
    new SendMessageCommand({
      QueueUrl,
      MessageBody: JSON.stringify(event),
      DelaySeconds: Math.max(0, Math.min(MAX_DELAY_SECONDS, Math.ceil(delaySeconds))),
    }),
  );
}
