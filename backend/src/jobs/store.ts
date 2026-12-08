/**
 * Export/import job items (M9, packages/core/src/api.ts "Export / import").
 *
 *   Item  PK        SK         -
 *   Job   VAULT#v   JOB#id     { id, kind, status, createdAt, createdBy, url?, error?, stats?,
 *                              startedAt?, finishedAt?, expiresAt (epoch s, table TTL) }
 *
 * Jobs live in the vault's partition, so a vault purge removes them with everything else, and
 * the table TTL drops them 7 days after creation.
 */
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Job, JobStatus } from '@notes/core';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import type { Key } from '../db/keys';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';

/** Jobs are kept 7 days (table TTL). */
export const JOB_TTL_S = 7 * 24 * 3600;

export type JobKind = Job['kind'];
export type JobStats = NonNullable<Job['stats']>;
export type JobItem = Job & {
  createdBy: string;
  startedAt?: string;
  finishedAt?: string;
  expiresAt: number;
};

export const jobKey = (v: string, id: string): Key => ({ PK: `VAULT#${v}`, SK: `JOB#${id}` });

/** Object keys in DATA_BUCKET: outside vaults/, each prefix has its own 1-day lifecycle rule. */
export const exportObjectKey = (v: string, id: string) => `exports/${v}/${id}.zip`;
export const importObjectKey = (v: string, id: string) => `imports/${v}/${id}.zip`;

export function toJob(i: Record<string, unknown>): Job {
  const job: Job = {
    id: i.id as string,
    kind: i.kind as JobKind,
    status: i.status as JobStatus,
    createdAt: i.createdAt as string,
  };
  if (typeof i.error === 'string') job.error = i.error;
  if (i.stats && typeof i.stats === 'object') job.stats = i.stats as JobStats;
  return job;
}

/** A new queued job; 403 when the vault is gone or being deleted (no new work there). */
export async function createJob(v: string, kind: JobKind, sub: string): Promise<JobItem> {
  const now = new Date();
  const item: JobItem = {
    id: crypto.randomUUID(),
    kind,
    status: 'queued',
    createdAt: now.toISOString(),
    createdBy: sub,
    expiresAt: Math.floor(now.getTime() / 1000) + JOB_TTL_S,
  };
  try {
    await transact([
      {
        Put: {
          TableName: TABLE,
          Item: { ...jobKey(v, item.id), type: 'Job', vaultId: v, ...item },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      vaultLive(v),
    ]);
  } catch (err) {
    if (canceledAt(err, 1)) throw new HttpError(403, 'forbidden');
    if (isTxConflict(err)) throw new HttpError(503, 'busy');
    throw err;
  }
  return item;
}

export async function getJob(v: string, id: string): Promise<JobItem | undefined> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: jobKey(v, id), ConsistentRead: true }),
  );
  return Item as JobItem | undefined;
}

export async function requireJob(v: string, id: string): Promise<JobItem> {
  const job = id ? await getJob(v, id) : undefined;
  if (!job) throw new HttpError(404, 'job_not_found');
  return job;
}

const isConditionFailed = (err: unknown) =>
  (err as { name?: string })?.name === 'ConditionalCheckFailedException';

/** Records the first /start of a queued job; false when it was already started. */
export async function markStarted(v: string, id: string): Promise<boolean> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: jobKey(v, id),
        UpdateExpression: 'SET #startedAt = :now',
        ConditionExpression:
          'attribute_exists(PK) AND #status = :queued AND attribute_not_exists(#startedAt)',
        ExpressionAttributeNames: { '#status': 'status', '#startedAt': 'startedAt' },
        ExpressionAttributeValues: { ':now': new Date().toISOString(), ':queued': 'queued' },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/**
 * Moves the job from `from` to `to` and sets `fields`, only if it is still in `from`.
 * Returns false when it was not (a duplicate delivery or a second /start).
 */
export async function transition(
  v: string,
  id: string,
  from: JobStatus,
  to: JobStatus,
  fields: Record<string, unknown> = {},
): Promise<boolean> {
  const all = { status: to, ...fields };
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ':from': from };
  const sets = Object.entries(all).map(([k, val], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = val;
    return `#f${i} = :v${i}`;
  });
  names['#status'] = 'status';
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: jobKey(v, id),
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: 'attribute_exists(PK) AND #status = :from',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}
