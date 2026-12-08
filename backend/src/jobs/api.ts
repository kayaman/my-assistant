/**
 * Request side of export/import jobs (handlers/jobs.ts routes). The work itself runs in
 * ExportFn / ImportFn (jobs/export.ts, jobs/import.ts), invoked asynchronously by name from
 * EXPORT_FUNCTION_NAME / IMPORT_FUNCTION_NAME.
 */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  type ImportStartRes,
  type Job,
  type JobRes,
  MAX_IMPORT_BYTES,
  normalizePath,
} from '@notes/core';
import { BUCKET, s3 } from '../db/s3';
import { HttpError } from '../http';
import type { JobEvent } from './run';
import {
  createJob,
  expireStale,
  exportObjectKey,
  importObjectKey,
  isStale,
  type JobItem,
  type JobKind,
  markStarted,
  refreshLock,
  releaseLock,
  requireJob,
  toJob,
  transition,
} from './store';

export const lambda = new LambdaClient({});

/** Presigned POST lifetime for an import (s): a 500 MB upload needs a while to start. */
export const IMPORT_UPLOAD_TTL = 3600;
/** Presigned GET lifetime for a finished export (s). */
export const EXPORT_URL_TTL = 300;
/** Export zips expire after a day (bucket lifecycle); no download link after that. */
export const EXPORT_KEEP_MS = 24 * 3600 * 1000;

const ZIP = 'application/zip';

function functionFor(kind: JobKind): string {
  const name =
    kind === 'export' ? process.env.EXPORT_FUNCTION_NAME : process.env.IMPORT_FUNCTION_NAME;
  if (!name) throw new Error(`${kind.toUpperCase()}_FUNCTION_NAME is not set`);
  return name;
}

/** Fire-and-forget invoke; if Lambda refuses, the job is marked failed and the request 500s. */
async function dispatch(v: string, job: JobItem): Promise<void> {
  const payload: JobEvent = { vaultId: v, jobId: job.id };
  try {
    await lambda.send(
      new InvokeCommand({
        FunctionName: functionFor(job.kind),
        InvocationType: 'Event',
        Payload: new TextEncoder().encode(JSON.stringify(payload)),
      }),
    );
  } catch (err) {
    await transition(v, job.id, 'queued', 'failed', {
      error: 'internal',
      finishedAt: new Date().toISOString(),
    }).catch(() => false);
    await releaseLock(v, job.kind, job.id);
    throw err;
  }
}

/** ExportReq.folder: absent -> vault export; else a normalized vault path. */
export function validExportFolder(input: unknown): string | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_body');
  try {
    return normalizePath(input);
  } catch {
    throw new HttpError(400, 'invalid_path');
  }
}

export async function startExport(v: string, sub: string, folder?: unknown): Promise<JobRes> {
  const job = await createJob(v, 'export', sub, { folder: validExportFolder(folder) });
  await dispatch(v, job);
  return { job: toJob(job) };
}

function validImportSize(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) {
    throw new HttpError(400, 'invalid_body');
  }
  if (input > MAX_IMPORT_BYTES) throw new HttpError(400, 'import_too_large');
  return input;
}

export async function createImport(v: string, sub: string, size: unknown): Promise<ImportStartRes> {
  validImportSize(size);
  const job = await createJob(v, 'import', sub);
  const Key = importObjectKey(v, job.id);
  const upload = await createPresignedPost(s3, {
    Bucket: BUCKET,
    Key,
    Conditions: [
      ['content-length-range', 1, MAX_IMPORT_BYTES],
      { key: Key },
      ['eq', '$Content-Type', ZIP],
    ],
    Fields: { 'Content-Type': ZIP },
    Expires: IMPORT_UPLOAD_TTL,
  });
  return { job: toJob(job), upload: { url: upload.url, fields: upload.fields } };
}

const isNotFound = (err: unknown) => {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
};

/**
 * Starts a queued import once its zip is in the bucket. Idempotent: a second /start (or one
 * for a job already running or finished) answers the job as it is without invoking again.
 */
export async function startImport(v: string, jobId: string): Promise<JobRes> {
  const job = await requireJob(v, jobId);
  if (job.kind !== 'import') throw new HttpError(404, 'job_not_found');
  if (job.status !== 'queued' || job.startedAt) return { job: toJob(job) };
  let size: number;
  try {
    const head = await s3.send(
      new HeadObjectCommand({ Bucket: BUCKET, Key: importObjectKey(v, jobId) }),
    );
    size = head.ContentLength ?? 0;
  } catch (err) {
    if (isNotFound(err)) throw new HttpError(409, 'upload_missing');
    throw err;
  }
  if (size < 1) throw new HttpError(409, 'upload_missing');
  if (size > MAX_IMPORT_BYTES) throw new HttpError(400, 'import_too_large');
  if (!(await markStarted(v, jobId))) return { job: toJob(await requireJob(v, jobId)) };
  // The lock was taken when the upload was requested; it must now outlast the run.
  await refreshLock(v, 'import', jobId);
  await dispatch(v, job);
  return { job: toJob(job) };
}

/** RFC 5987 value: encodeURIComponent plus the characters it leaves alone but 5987 forbids. */
const rfc5987 = (s: string) =>
  encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Content-Disposition of an export download: 'notes-export-<day>.zip' for the vault, or
 * '<folder's last segment>.zip' (UTF-8 in filename*, an ASCII fallback in filename).
 */
function exportDisposition(item: JobItem): string {
  if (!item.folder) return `attachment; filename="notes-export-${item.createdAt.slice(0, 10)}.zip"`;
  const name = `${item.folder.slice(item.folder.lastIndexOf('/') + 1)}.zip`;
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${rfc5987(name)}`;
}

export async function jobStatus(v: string, jobId: string): Promise<JobRes> {
  let item = await requireJob(v, jobId);
  // Its worker crashed or was killed: report (and record) the timeout it never could.
  if (isStale(item)) item = await expireStale(v, item);
  const job: Job = toJob(item);
  const finished = item.finishedAt ? Date.parse(item.finishedAt) : Number.NaN;
  if (
    item.kind === 'export' &&
    item.status === 'done' &&
    !(Date.now() - finished > EXPORT_KEEP_MS)
  ) {
    job.url = await getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: BUCKET,
        Key: exportObjectKey(v, jobId),
        ResponseContentDisposition: exportDisposition(item),
        ResponseContentType: ZIP,
      }),
      { expiresIn: EXPORT_URL_TTL },
    );
  }
  return { job };
}
