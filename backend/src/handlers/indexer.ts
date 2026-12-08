/**
 * SQS FIFO consumer (batch size 10, ReportBatchItemFailures). Messages are grouped by vault;
 * each vault's relinks (M9, search/relink.ts) run first, in queue order, then its index is
 * loaded once, updated with all of its index messages, and saved once.
 *
 * Failures are reported per kind: when a relink fails, it and every later relink of the vault
 * are retried (a later rename must not overtake an earlier one; relinks are idempotent), but
 * the vault's index messages still go through (the index reads the notes as they are, in any
 * order). When the index update fails, its messages are retried. Other vaults are unaffected.
 * Relinks get the Lambda context so they can stop in time and continue in a new message.
 */
import type { Context, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { indexVault } from '../search/build';
import { type IndexMessage, parseIndexMessage, type RelinkMessage } from '../search/queue';
import { relink } from '../search/relink';

type Group = {
  indexIds: string[];
  index: IndexMessage[];
  relinks: { id: string; msg: RelinkMessage }[];
};

export async function handler(
  event: SQSEvent,
  ctx?: Pick<Context, 'getRemainingTimeInMillis'>,
): Promise<SQSBatchResponse> {
  const groups = new Map<string, Group>();
  for (const r of event.Records) {
    const msg = parseIndexMessage(r.body);
    if (!msg) {
      // Retrying would never help; log and let it be deleted.
      console.error(`dropping malformed index message ${r.messageId}: ${r.body.slice(0, 200)}`);
      continue;
    }
    const g = groups.get(msg.vaultId) ?? { indexIds: [], index: [], relinks: [] };
    if ('type' in msg) g.relinks.push({ id: r.messageId, msg });
    else {
      g.indexIds.push(r.messageId);
      g.index.push(msg);
    }
    groups.set(msg.vaultId, g);
  }

  const failed: string[] = [];
  await Promise.all(
    [...groups].map(async ([vaultId, g]) => {
      for (const [i, r] of g.relinks.entries()) {
        try {
          await relink(r.msg, ctx);
        } catch (err) {
          console.error(`relink in vault ${vaultId} failed`, err);
          failed.push(...g.relinks.slice(i).map((x) => x.id));
          break;
        }
      }
      if (!g.index.length) return;
      try {
        await indexVault(vaultId, g.index);
      } catch (err) {
        console.error(`indexing vault ${vaultId} failed`, err);
        failed.push(...g.indexIds);
      }
    }),
  );
  return { batchItemFailures: failed.map((itemIdentifier) => ({ itemIdentifier })) };
}
