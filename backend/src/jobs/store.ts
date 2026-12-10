/**
 * Export/import job items (M9, packages/core/src/api.ts "Export / import").
 *
 *   Item     PK        SK              -
 *   Job      VAULT#v   JOB#id          { id, kind, status, createdAt, createdBy, folder?, from?,
 *                                      to? (M12 move), url?, error?, stats?, startedAt?,
 *                                      finishedAt?,
 *                                      expiresAt (TTL, epoch s) }
 *   JobLock  VAULT#v   JOBLOCK#kind    { jobId, expiresAt (TTL, epoch s) }
 *
 * Jobs live in the vault's partition, so a vault purge removes them with everything else, and
 * the table TTL drops them 7 days after creation.
 *
 * At most one queued/running job per vault and kind: creating a job also puts the kind's lock,
 * only if there is none. The worker (jobs/run.ts) releases it when the job is done or failed;
 * if that release is lost, the lock still yields once it is past its expiresAt (TTL ~20 min,
 * refreshed when an import starts), or once its job is finished or stale. A job running (or
 * started) for over JOB_STALE_MS is reported failed with 'timeout' (its Lambda crashed or was
 * killed: the 15 min timeout has passed).
 */
import { DeleteCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Job, JobStatus } from '@notes/core';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import type { Key } from '../db/keys';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';

/** Jobs are kept 7 days (table TTL). */
export const JOB_TTL_S = 7 * 24 * 3600;
/** A job lock holds for this long (s) unless released or refreshed. */
export const JOB_LOCK_TTL_S = 20 * 60;
/** A job started longer ago than this (ms) and not finished has lost its worker (15 min max). */
export const JOB_STALE_MS = 16 * 60_000;

export type JobKind = Job['kind'];
export type JobStats = NonNullable<Job['stats']>;
export type JobItem = Job & {
  createdBy: string;
  startedAt?: string;
  finishedAt?: string;
  expiresAt: number;
};

export const jobKey = (v: string, id: string): Key => ({ PK: `VAULT#${v}`, SK: `JOB#${id}` });
export const jobLockKey = (v: string, kind: JobKind): Key => ({
  PK: `VAULT#${v}`,
  SK: `JOBLOCK#${kind}`,
});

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
  if (typeof i.folder === 'string') job.folder = i.folder;
  if (typeof i.from === 'string') job.from = i.from;
  if (typeof i.to === 'string') job.to = i.to;
  if (typeof i.error === 'string') job.error = i.error;
  if (i.stats && typeof i.stats === 'object') job.stats = i.stats as JobStats;
  return job;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Started (running, or an import whose /start went through) over JOB_STALE_MS ago. */
export function isStale(job: JobItem, now = Date.now()): boolean {
  if (job.status !== 'running' && job.status !== 'queued') return false;
  const started = job.startedAt ? Date.parse(job.startedAt) : Number.NaN;
  return !Number.isNaN(started) && now - started > JOB_STALE_MS;
}

const isConditionFailed = (err: unknown) =>
  (err as { name?: string })?.name === 'ConditionalCheckFailedException';

/** Deletes the kind's lock if `jobId` holds it. Never throws (the lock expires anyway). */
export async function releaseLock(v: string, kind: JobKind, jobId: string): Promise<void> {
  try {
    await ddb.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: jobLockKey(v, kind),
        ConditionExpression: 'jobId = :id',
        ExpressionAttributeValues: { ':id': jobId },
      }),
    );
  } catch (err) {
    if (!isConditionFailed(err)) console.warn(`could not release ${kind} lock of ${v}`, err);
  }
}

/** Extends the lock `jobId` holds by JOB_LOCK_TTL_S from now (an import starting). */
export async function refreshLock(v: string, kind: JobKind, jobId: string): Promise<void> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: jobLockKey(v, kind),
        UpdateExpression: 'SET expiresAt = :exp',
        ConditionExpression: 'jobId = :id',
        ExpressionAttributeValues: { ':id': jobId, ':exp': nowSeconds() + JOB_LOCK_TTL_S },
      }),
    );
  } catch (err) {
    if (!isConditionFailed(err)) console.warn(`could not refresh ${kind} lock of ${v}`, err);
  }
}

/** Marks a stale job failed with 'timeout' and frees its lock; returns the job as stored. */
export async function expireStale(v: string, job: JobItem): Promise<JobItem> {
  const fields = { error: 'timeout', finishedAt: new Date().toISOString() };
  if (await transition(v, job.id, job.status, 'failed', fields)) {
    console.warn(`job ${v}/${job.id} (${job.kind}) timed out: its worker is gone`);
  }
  await releaseLock(v, job.kind, job.id);
  return (await getJob(v, job.id)) ?? { ...job, status: 'failed', ...fields };
}

/**
 * After the lock put failed: the job id holding it, or undefined when the lock does not count
 * any more (expired, its job finished or stale) and was removed, so creating can try again.
 */
export async function lockHolder(v: string, kind: JobKind): Promise<string | undefined> {
  const { Item: lock } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: jobLockKey(v, kind), ConsistentRead: true }),
  );
  if (!lock) return undefined;
  const jobId = String(lock.jobId);
  let holds = typeof lock.expiresAt === 'number' && lock.expiresAt > nowSeconds();
  if (holds) {
    const job = await getJob(v, jobId);
    if (job && isStale(job)) await expireStale(v, job);
    holds = !!job && !isStale(job) && (job.status === 'queued' || job.status === 'running');
  }
  if (holds) return jobId;
  await releaseLock(v, kind, jobId);
  return undefined;
}

/**
 * A new queued job, holding the vault's lock for its kind. 409 'job_running' (with the
 * holder's `jobId`) while another job of that kind is queued or running; 403 when the vault
 * is gone or being deleted (no new work there).
 */
export async function createJob(
  v: string,
  kind: JobKind,
  sub: string,
  opts: { folder?: string; from?: string; to?: string } = {},
): Promise<JobItem> {
  const now = new Date();
  const item: JobItem = {
    id: crypto.randomUUID(),
    kind,
    status: 'queued',
    createdAt: now.toISOString(),
    createdBy: sub,
    ...(opts.folder === undefined ? {} : { folder: opts.folder }),
    ...(opts.from === undefined ? {} : { from: opts.from }),
    ...(opts.to === undefined ? {} : { to: opts.to }),
    expiresAt: Math.floor(now.getTime() / 1000) + JOB_TTL_S,
  };
  for (let round = 0; ; round++) {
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
        {
          Put: {
            TableName: TABLE,
            Item: {
              ...jobLockKey(v, kind),
              type: 'JobLock',
              jobId: item.id,
              expiresAt: nowSeconds() + JOB_LOCK_TTL_S,
            },
            ConditionExpression: 'attribute_not_exists(PK)',
          },
        },
      ]);
      return item;
    } catch (err) {
      if (canceledAt(err, 1)) throw new HttpError(403, 'forbidden');
      if (canceledAt(err, 2)) {
        const holder = await lockHolder(v, kind);
        if (holder) throw new HttpError(409, 'job_running', { jobId: holder });
        if (round < 2) continue;
        throw new HttpError(503, 'busy');
      }
      if (isTxConflict(err)) throw new HttpError(503, 'busy');
      throw err;
    }
  }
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
