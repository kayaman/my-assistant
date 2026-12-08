/**
 * SQS FIFO consumer (batch size 10, ReportBatchItemFailures). Messages are grouped by vault;
 * each vault's relinks (M9, search/relink.ts) run first, in queue order, then its index is
 * loaded once, updated with all of its index messages, and saved once. When a vault fails, all
 * of its messages are reported as failures (FIFO needs a failed message and everything after
 * it in its group to be retried; relinks are idempotent); other vaults' messages succeed.
 */
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { indexVault } from '../search/build';
import { type IndexMessage, parseIndexMessage, type RelinkMessage } from '../search/queue';
import { relink } from '../search/relink';

type Group = { ids: string[]; index: IndexMessage[]; relinks: RelinkMessage[] };

export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const groups = new Map<string, Group>();
  for (const r of event.Records) {
    const msg = parseIndexMessage(r.body);
    if (!msg) {
      // Retrying would never help; log and let it be deleted.
      console.error(`dropping malformed index message ${r.messageId}: ${r.body.slice(0, 200)}`);
      continue;
    }
    const g = groups.get(msg.vaultId) ?? { ids: [], index: [], relinks: [] };
    g.ids.push(r.messageId);
    if ('type' in msg) g.relinks.push(msg);
    else g.index.push(msg);
    groups.set(msg.vaultId, g);
  }

  const failed: string[] = [];
  await Promise.all(
    [...groups].map(async ([vaultId, g]) => {
      try {
        for (const m of g.relinks) await relink(m);
        if (g.index.length) await indexVault(vaultId, g.index);
      } catch (err) {
        console.error(`indexing vault ${vaultId} failed`, err);
        failed.push(...g.ids);
      }
    }),
  );
  return { batchItemFailures: failed.map((itemIdentifier) => ({ itemIdentifier })) };
}
