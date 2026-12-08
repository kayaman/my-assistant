/**
 * PurgeFn: the asynchronous half of account deletion (events: repo/purgeEvents.ts). An event
 * `{ kind: 'account', sub }` runs the account-deletion worker (repo/account.ts); an event
 * `{ vaultId }` (one per owned vault, sent by that worker) deletes everything the vault left
 * behind. Events arrive as async invocations or, when delayed, as SQS records (batch size 1).
 *
 * Vault purge:
 *
 *   1. Every item in partition VAULT#v (Query + BatchWriteItem, unprocessed items retried with
 *      backoff; GSI entries go with their base items). An invite mirror takes its Invite
 *      (INVITE#email / VAULT#v) with it, in one transaction.
 *   2. Every object version and delete marker under vaults/{v}/ in DATA_BUCKET
 *      (ListObjectVersions + DeleteObjects, up to 1000 keys per call).
 *   3. META last, so `deleting` stays visible (write guards, indexer) until the end, and only
 *      once FINAL_SWEEP_AFTER_MS have passed since META.deletingAt: a presigned upload issued
 *      before the deletion stays valid for UPLOAD_TTL, and an indexer run that read the vault
 *      before it was marked can still save its index. Until then the sweep schedules itself
 *      again on the delayed queue; that final sweep re-lists every item and object version.
 *
 * Idempotent: every step only deletes, so a Lambda retry or a duplicate event starts over and
 * finishes. A vault whose META exists without `deleting` is never purged. When the remaining
 * time runs low the function re-invokes itself (same payload, hop + 1) and returns; after
 * `purgeLimits.maxHops` continuations it throws so the event lands in the failure destination.
 * Failures (throttling, S3 errors) throw: Lambda retries the event twice, then the on-failure
 * destination keeps it for a manual re-drive.
 */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { DeleteObjectsCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { DeleteCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Context, SQSEvent } from 'aws-lambda';
import { batchDelete } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { type Key, keys, vaultPrefix } from '../db/keys';
import { BUCKET, s3 } from '../db/s3';
import { type TxItem, transact } from '../db/tx';
import { type AccountResult, runAccountDeletion } from '../repo/account';
import { UPLOAD_TTL } from '../repo/files';
import { type PurgeFnEvent, sendDelayed, type VaultPurgeEvent } from '../repo/purgeEvents';

export type PurgeEvent = VaultPurgeEvent;
export type PurgeResult = {
  vaultId: string;
  done: boolean;
  continued?: boolean;
  /** Swept, but too soon after the deletion to finish: a final sweep is queued. */
  scheduled?: boolean;
  skipped?: 'vault_live';
};

/** META is deleted only this long after the vault was marked: upload TTL + 5 min margin. */
export const FINAL_SWEEP_AFTER_MS = (UPLOAD_TTL + 5 * 60) * 1000;

export const purgeLimits = {
  /** Stop and continue in a fresh invocation when less than this is left (ms). */
  reserveMs: 60_000,
  /** Continuations before giving up (at 15 min each, ~5 h of deleting). */
  maxHops: 20,
};

const lambda = new LambdaClient({});
const VAULT_ID = /^[A-Za-z0-9-]{1,64}$/;

type Clock = Pick<Context, 'getRemainingTimeInMillis' | 'invokedFunctionArn'>;

/** Deletes the partition except META; false when it ran out of time. */
async function purgeItems(v: string, outOfTime: () => boolean): Promise<boolean> {
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const page = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `VAULT#${v}` },
        ProjectionExpression: 'PK, SK, email',
        ConsistentRead: true,
        ExclusiveStartKey,
      }),
    );
    const items = (page.Items ?? []).filter((i) => i.SK !== 'META');
    const invites = items.filter((i) => String(i.SK).startsWith('INVITE#'));
    const others = items.filter((i) => !String(i.SK).startsWith('INVITE#'));
    // Invite + mirror always change together (db/keys.ts); 50 pairs per transaction.
    for (let i = 0; i < invites.length; i += 50) {
      await transact(
        invites
          .slice(i, i + 50)
          .flatMap((m): TxItem[] => [
            { Delete: { TableName: TABLE, Key: keys.invite(String(m.email), v) } },
            { Delete: { TableName: TABLE, Key: { PK: String(m.PK), SK: String(m.SK) } } },
          ]),
      );
    }
    await batchDelete(others.map((i): Key => ({ PK: String(i.PK), SK: String(i.SK) })));
    ExclusiveStartKey = page.LastEvaluatedKey;
    if (ExclusiveStartKey && outOfTime()) return false;
  } while (ExclusiveStartKey);
  return true;
}

/** Deletes every version and delete marker under the vault's prefix; false when out of time. */
async function purgeObjects(v: string, outOfTime: () => boolean): Promise<boolean> {
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const res = await s3.send(
      new ListObjectVersionsCommand({
        Bucket: BUCKET,
        Prefix: vaultPrefix(v),
        MaxKeys: 1000,
        KeyMarker,
        VersionIdMarker,
      }),
    );
    const objects = [...(res.Versions ?? []), ...(res.DeleteMarkers ?? [])].map((o) => ({
      Key: o.Key as string,
      VersionId: o.VersionId,
    }));
    for (let i = 0; i < objects.length; i += 1000) {
      const out = await s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: objects.slice(i, i + 1000), Quiet: true },
        }),
      );
      if (out.Errors?.length) {
        const e = out.Errors[0];
        throw new Error(
          `DeleteObjects: ${out.Errors.length} failed, e.g. ${e?.Key}@${e?.VersionId}: ${e?.Code} ${e?.Message ?? ''}`,
        );
      }
    }
    const more = res.IsTruncated === true;
    KeyMarker = more ? res.NextKeyMarker : undefined;
    VersionIdMarker = more ? res.NextVersionIdMarker : undefined;
    if (more && outOfTime()) return false;
  } while (KeyMarker);
  return true;
}

async function continueLater(event: PurgeEvent, hop: number, clock: Clock): Promise<PurgeResult> {
  await lambda.send(
    new InvokeCommand({
      FunctionName: clock.invokedFunctionArn,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify({ vaultId: event.vaultId, hop: hop + 1 })),
    }),
  );
  console.info(`purge of ${event.vaultId}: out of time, continuing (hop ${hop + 1})`);
  return { vaultId: event.vaultId, done: false, continued: true };
}

async function purgeVault(event: PurgeEvent, clock: Clock): Promise<PurgeResult> {
  const v = event?.vaultId;
  if (typeof v !== 'string' || !VAULT_ID.test(v)) {
    throw new Error(`purge: invalid vaultId ${JSON.stringify(v)}`);
  }
  const hop = event.hop ?? 0;
  if (hop > purgeLimits.maxHops) {
    throw new Error(`purge of ${v}: gave up after ${purgeLimits.maxHops} hops`);
  }

  const { Item: meta } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.vault(v), ConsistentRead: true }),
  );
  if (meta && meta.deleting === undefined) {
    // Never purge a live vault, whatever the event says.
    console.error(`purge of ${v} refused: the vault is not marked deleting`);
    return { vaultId: v, done: false, skipped: 'vault_live' };
  }

  const outOfTime = () => clock.getRemainingTimeInMillis() < purgeLimits.reserveMs;
  if (!(await purgeItems(v, outOfTime))) return continueLater(event, hop, clock);
  if (!(await purgeObjects(v, outOfTime))) return continueLater(event, hop, clock);
  if (meta) {
    const markedAt =
      typeof meta.deletingAt === 'number' ? meta.deletingAt : Date.parse(String(meta.deleting));
    const waitMs =
      (Number.isNaN(markedAt) ? Date.now() : markedAt) + FINAL_SWEEP_AFTER_MS - Date.now();
    if (waitMs > 0) {
      await sendDelayed({ vaultId: v }, waitMs / 1000 + 5);
      console.info(`purge of ${v}: swept, final sweep in ${Math.ceil(waitMs / 1000)} s`);
      return { vaultId: v, done: false, scheduled: true };
    }
  }
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: keys.vault(v) }));
  console.info(`purge of ${v}: done`);
  return { vaultId: v, done: true };
}

const SUB = /^[A-Za-z0-9-]{1,128}$/;

function dispatch(event: PurgeFnEvent, clock: Clock): Promise<PurgeResult | AccountResult> {
  if (event && 'kind' in event && event.kind === 'account') {
    if (typeof event.sub !== 'string' || !SUB.test(event.sub)) {
      throw new Error(`purge: invalid sub ${JSON.stringify(event.sub)}`);
    }
    return runAccountDeletion(event, clock.invokedFunctionArn);
  }
  return purgeVault(event as PurgeEvent, clock);
}

/** Direct (async) invocation, or the delayed queue (batch size 1: a throw retries the record). */
export async function handler(
  event: PurgeFnEvent | SQSEvent,
  clock: Clock,
): Promise<PurgeResult | AccountResult | (PurgeResult | AccountResult)[]> {
  if (event && 'Records' in event) {
    const out: (PurgeResult | AccountResult)[] = [];
    for (const r of event.Records) out.push(await dispatch(JSON.parse(r.body), clock));
    return out;
  }
  return dispatch(event, clock);
}
