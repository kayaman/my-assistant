/**
 * Request side of export/import/move jobs (handlers/jobs.ts routes). The work itself runs in
 * ExportFn / ImportFn / MoveFn (jobs/export.ts, jobs/import.ts, jobs/move.ts), invoked
 * asynchronously by name from EXPORT_FUNCTION_NAME / IMPORT_FUNCTION_NAME / MOVE_FUNCTION_NAME.
 */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  checkFolderMove,
  type ImportStartRes,
  isNotePath,
  type Job,
  type JobRes,
  MAX_IMPORT_BYTES,
  normalizePath,
  parentFolder,
  pathKey,
} from '@notes/core';
import { batchGet, queryAll } from '../db/batch';
import { keys } from '../db/keys';
import { BUCKET, s3 } from '../db/s3';
import { HttpError } from '../http';
import { canonicalPath } from '../repo/notes';
import type { JobEvent } from './run';
import {
  createJob,
  expireStale,
  exportObjectKey,
  importObjectKey,
  isStale,
  type JobItem,
  type JobKind,
  lockHolder,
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

const FUNCTION_ENV: Record<JobKind, string> = {
  export: 'EXPORT_FUNCTION_NAME',
  import: 'IMPORT_FUNCTION_NAME',
  move: 'MOVE_FUNCTION_NAME',
};

function functionFor(kind: JobKind): string {
  const name = process.env[FUNCTION_ENV[kind]];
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

/** A MoveFolderReq path: not a string -> 400 invalid_body; malformed -> 400 invalid_path. */
function validMovePath(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_body');
  try {
    return normalizePath(input);
  } catch {
    throw new HttpError(400, 'invalid_path');
  }
}

const lastSegment = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/**
 * A move of `from` to `to` (both stored casing) that a dead worker left half done: a failed (or
 * stale) move job with the same paths. Repeating that move resumes it, even though its target
 * folder already exists (the worker is idempotent); returns that job's `to`.
 */
async function resumableTarget(v: string, from: string, to: string): Promise<string | undefined> {
  const jobs = (await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'JOB#' },
    ConsistentRead: true,
  })) as JobItem[];
  const hit = jobs.find(
    (j) =>
      j.kind === 'move' &&
      typeof j.from === 'string' &&
      typeof j.to === 'string' &&
      pathKey(j.from) === pathKey(from) &&
      pathKey(j.to) === pathKey(to) &&
      (j.status === 'failed' || isStale(j)),
  );
  return hit?.to;
}

/**
 * POST folders/move (M12): every check of the contract, in this order, before the job exists:
 * body shape (invalid_body / invalid_path), checkFolderMove (invalid_path), a move already
 * queued or running (job_running), `from` missing (folder_not_found), a folder or note at `to`
 * (path_taken; a case-only rename of the folder itself is fine, and so is repeating a move a
 * dead worker left half done), then `to` must not look like a note path (invalid_path).
 * `from` takes its stored casing; the parents of `to` take the casing of existing folders.
 */
export async function startMove(
  v: string,
  sub: string,
  body: Record<string, unknown>,
): Promise<JobRes> {
  const from = validMovePath(body.from);
  const requested = validMovePath(body.to);
  if (checkFolderMove(from, requested)) throw new HttpError(400, 'invalid_path');
  const running = await lockHolder(v, 'move');
  if (running) throw new HttpError(409, 'job_running', { jobId: running });

  const [source] = await batchGet([keys.folder(v, from)], { consistent: true });
  if (!source) throw new HttpError(404, 'folder_not_found');
  const fromPath = String(source.path);
  const caseOnly = pathKey(fromPath) === pathKey(requested);
  let to = caseOnly
    ? [parentFolder(fromPath), lastSegment(requested)].filter(Boolean).join('/')
    : await canonicalPath(v, requested, requested.split('/').length - 1);
  // Same path, unless it is a case-only rename whose dead worker had re-cased the folders.
  if (to === fromPath && !(caseOnly && (await resumableTarget(v, fromPath, to)))) {
    throw new HttpError(400, 'invalid_path');
  }
  if (!caseOnly) {
    const found = await batchGet([keys.folder(v, to), keys.pathLock(v, pathKey(to))], {
      consistent: true,
    });
    const folder = found.some((i) => String(i.SK).startsWith('FOLDER#'));
    const note = found.some((i) => String(i.SK).startsWith('PATH#'));
    const resume = folder && !note ? await resumableTarget(v, fromPath, to) : undefined;
    if (note || (folder && !resume)) throw new HttpError(409, 'path_taken');
    if (resume) to = resume;
    if (isNotePath(to)) throw new HttpError(400, 'invalid_path');
  }
  const job = await createJob(v, 'move', sub, { from: fromPath, to });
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
