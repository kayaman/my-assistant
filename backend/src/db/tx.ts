import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { ddb } from './client';

export type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

type Cancelled = { name?: string; CancellationReasons?: { Code?: string }[] };

/** The transaction was cancelled because of a ConditionalCheckFailed at `index`. */
export function canceledAt(err: unknown, index: number): boolean {
  const e = err as Cancelled;
  return (
    e?.name === 'TransactionCanceledException' &&
    e.CancellationReasons?.[index]?.Code === 'ConditionalCheckFailed'
  );
}

/**
 * The transaction overlapped another one on the same item (any reason `TransactionConflict`).
 * The SDK does not retry these.
 */
export function isTxConflict(err: unknown): boolean {
  const e = err as Cancelled;
  return (
    e?.name === 'TransactionCanceledException' &&
    (e.CancellationReasons ?? []).some((r) => r?.Code === 'TransactionConflict')
  );
}

/** Retry policy; tests swap `sleep` for a no-op. */
export const txRetry = {
  attempts: 3,
  /** Jittered backoff: 20-80 ms x attempt. */
  delay: (attempt: number) => (20 + Math.random() * 60) * attempt,
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/**
 * TransactWrite that retries on TransactionConflict, up to `txRetry.attempts` tries in all.
 * `beforeRetry` runs before each retry and may throw to abort (e.g. the item moved on).
 * Any other error, or a conflict on the last attempt, is rethrown as is.
 */
export async function transact(items: TxItem[], beforeRetry?: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await ddb.send(new TransactWriteCommand({ TransactItems: items }));
      return;
    } catch (err) {
      if (!isTxConflict(err) || attempt >= txRetry.attempts) throw err;
      await txRetry.sleep(txRetry.delay(attempt));
      await beforeRetry?.();
    }
  }
}
