/**
 * TrashExpiryFn: DynamoDB Stream consumer (StreamViewType OLD_IMAGE; infra filters to REMOVE
 * events made by TTL). When TTL removes a TRASH#NOTE#id item, the note's history items, any
 * leftover Tag / Link items and every S3 version of its body are purged; for TRASH#FILE#id,
 * every S3 version of the file's object.
 *
 * Defensive on its own: only REMOVE records made by the TTL service are acted on (a restore
 * or purge also removes the trash item, and must never purge a live note's data), only
 * TRASH#NOTE# / TRASH#FILE# keys, and a note or file that is live again under the same id is
 * left alone. Every step is idempotent; a failure is thrown so the stream retries the batch.
 * The data purge is repo/trash.ts purgeTrashedData, which PurgeFn's trash worker shares (an
 * item the user purged is due at once, so TTL may get to it before or after the worker).
 * Env: TABLE_NAME, DATA_BUCKET.
 */
import type { AttributeValue, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import { purgeTrashedData } from '../repo/trash';

type Image = Record<string, AttributeValue>;

const str = (a: AttributeValue | undefined) => (a?.S === undefined ? undefined : a.S);
const strings = (a: AttributeValue | undefined) =>
  a?.L ? a.L.map((x) => x.S).filter((x): x is string => typeof x === 'string') : (a?.SS ?? []);

/** True when TTL (not a user or the app) removed the item. */
function byTtl(r: DynamoDBRecord): boolean {
  const u = r.userIdentity as { type?: string; principalId?: string } | undefined;
  return u?.type === 'Service' && u.principalId === 'dynamodb.amazonaws.com';
}

async function expire(r: DynamoDBRecord): Promise<void> {
  if (r.eventName !== 'REMOVE' || !byTtl(r)) return;
  const img = (r.dynamodb?.OldImage ?? r.dynamodb?.Keys) as Image | undefined;
  const pk = str(img?.PK);
  const sk = str(img?.SK);
  if (!pk?.startsWith('VAULT#') || !sk) return;
  const v = pk.slice('VAULT#'.length);
  const purged = await purgeTrashedData(v, sk, {
    tags: strings(img?.tags),
    linkTargets: strings(img?.linkTargets),
  });
  if (purged) console.info('trash expired: purged', { vaultId: v, sk });
}

export async function handler(event: DynamoDBStreamEvent): Promise<void> {
  const errors: unknown[] = [];
  for (const r of event.Records ?? []) {
    try {
      await expire(r);
    } catch (err) {
      console.error('trash expiry failed', err);
      errors.push(err);
    }
  }
  if (errors.length) throw new Error(`trash expiry: ${errors.length} record(s) failed`);
}
