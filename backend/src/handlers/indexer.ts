/**
 * SQS FIFO consumer (batch size 10, ReportBatchItemFailures). Messages are grouped by vault;
 * each vault's index is loaded once, updated with all of its messages, and saved once. When a
 * vault fails, all of its messages are reported as failures (FIFO needs a failed message and
 * everything after it in its group to be retried); other vaults' messages succeed.
 */
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { indexVault } from '../search/build';
import { type IndexMessage, parseIndexMessage } from '../search/queue';

export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const groups = new Map<string, { ids: string[]; msgs: IndexMessage[] }>();
  for (const r of event.Records) {
    const msg = parseIndexMessage(r.body);
    if (!msg) {
      // Retrying would never help; log and let it be deleted.
      console.error(`dropping malformed index message ${r.messageId}: ${r.body.slice(0, 200)}`);
      continue;
    }
    const g = groups.get(msg.vaultId) ?? { ids: [], msgs: [] };
    g.ids.push(r.messageId);
    g.msgs.push(msg);
    groups.set(msg.vaultId, g);
  }

  const failed: string[] = [];
  await Promise.all(
    [...groups].map(async ([vaultId, g]) => {
      try {
        await indexVault(vaultId, g.msgs);
      } catch (err) {
        console.error(`indexing vault ${vaultId} failed`, err);
        failed.push(...g.ids);
      }
    }),
  );
  return { batchItemFailures: failed.map((itemIdentifier) => ({ itemIdentifier })) };
}
