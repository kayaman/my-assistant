/**
 * M9 export / import. Both are server jobs polled every JOB_POLL_MS. An import first uploads
 * the zip with a presigned POST (like attachments), then starts the job.
 */
import { type Job, MAX_IMPORT_BYTES } from '@notes/core';
import { type Api, ApiError } from './api';
import { formatBytes, getUploadTransport, type UploadTransport } from './files/upload';

export const JOB_POLL_MS = 2000;

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Calls `get` until the job is done or failed, every JOB_POLL_MS. */
export async function pollJob(
  get: () => Promise<Job>,
  opts: {
    signal?: AbortSignal;
    onUpdate?: (job: Job) => void;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<Job> {
  const sleep = opts.sleep ?? wait;
  for (;;) {
    if (opts.signal?.aborted) throw abortError();
    const job = await get();
    if (opts.signal?.aborted) throw abortError();
    opts.onUpdate?.(job);
    if (job.status === 'done' || job.status === 'failed') return job;
    await sleep(JOB_POLL_MS);
  }
}

/** Why `file` can't be imported, or undefined. */
export function checkImportFile(file: { name: string; size: number }): string | undefined {
  if (!/\.zip$/i.test(file.name)) return 'Choose a .zip file, like an Obsidian vault export.';
  if (file.size < 1) return 'That file is empty.';
  if (file.size > MAX_IMPORT_BYTES) {
    return `That file is ${formatBytes(file.size)}. Imports can be up to ${formatBytes(MAX_IMPORT_BYTES)}.`;
  }
  return undefined;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function statsText(stats: NonNullable<Job['stats']>): string {
  let s = `Imported ${plural(stats.notes, 'note', 'notes')} and ${plural(stats.files, 'attachment', 'attachments')}.`;
  if (stats.skipped) {
    s += ` ${plural(stats.skipped, 'file was', 'files were')} skipped.`;
  }
  if (stats.renamed) {
    s += ` ${stats.renamed} ${stats.renamed === 1 ? 'was' : 'were'} renamed to avoid a clash.`;
  }
  return s;
}

/** Messages for Job.error codes. */
export function jobErrorText(job: Job): string {
  if (job.error === 'invalid_archive') return 'That file isn’t a zip archive we can read.';
  if (job.error === 'import_too_large') return 'That archive is too large to import.';
  return `The job failed${job.error ? ` (${job.error})` : ''}. Try again later.`;
}

/** What to show when starting or running an export/import throws. */
export function transferErrorText(e: unknown, kind: 'export' | 'import'): string {
  if (e instanceof ApiError && e.code === 'job_running') {
    return kind === 'export'
      ? 'An export of this library is already in progress. Try again in a few minutes.'
      : 'An import into this library is already in progress. Try again in a few minutes.';
  }
  return `Couldn’t ${kind}. ${e instanceof Error ? e.message : String(e)}`;
}

export async function runImport(
  api: Pick<Api, 'createImport' | 'startImport' | 'job'>,
  vaultId: string,
  file: File,
  opts: {
    transport?: UploadTransport;
    onProgress?: (fraction: number) => void;
    onJob?: (job: Job) => void;
    signal?: AbortSignal;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<Job> {
  const bad = checkImportFile(file);
  if (bad) throw new Error(bad);
  const progress = opts.onProgress ?? (() => {});
  progress(0);
  const created = await api.createImport(vaultId, file.size);
  const transport = opts.transport ?? getUploadTransport();
  await transport(created.upload.url, created.upload.fields, file, (f) => progress(f * 0.99));
  progress(1);
  const started = await api.startImport(vaultId, created.job.id);
  opts.onJob?.(started.job);
  return pollJob(async () => (await api.job(vaultId, created.job.id)).job, {
    signal: opts.signal,
    onUpdate: opts.onJob,
    sleep: opts.sleep,
  });
}
