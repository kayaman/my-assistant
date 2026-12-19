/**
 * M9 export / import. Both are server jobs polled every JOB_POLL_MS. An import first uploads
 * the zip with a presigned POST (like attachments), then starts the job.
 */
import { type Job, MAX_IMPORT_BYTES } from '@notes/core';
import { type Api, ApiError } from './api';
import { formatBytes, getUploadTransport, type UploadTransport } from './files/upload';
import { t, tn } from './i18n';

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
  if (!/\.zip$/i.test(file.name)) return t('dialogs.transfer.notZip');
  if (file.size < 1) return t('dialogs.transfer.empty');
  if (file.size > MAX_IMPORT_BYTES) {
    return t('dialogs.transfer.tooBig', {
      size: formatBytes(file.size),
      max: formatBytes(MAX_IMPORT_BYTES),
    });
  }
  return undefined;
}

export function statsText(stats: NonNullable<Job['stats']>): string {
  let s = t('dialogs.transfer.imported', {
    notes: tn('dialogs.transfer.notes', stats.notes),
    files: tn('dialogs.transfer.attachments', stats.files),
  });
  if (stats.skipped) {
    s += ` ${tn('dialogs.transfer.skipped', stats.skipped)}`;
  }
  if (stats.renamed) {
    s += ` ${tn('dialogs.transfer.renamed', stats.renamed)}`;
  }
  return s;
}

/** Messages for Job.error codes. */
export function jobErrorText(job: Job): string {
  if (job.error === 'invalid_archive') return t('dialogs.transfer.badArchive');
  if (job.error === 'import_too_large') return t('dialogs.transfer.archiveTooLarge');
  return job.error
    ? t('dialogs.transfer.jobFailedCode', { code: job.error })
    : t('dialogs.transfer.jobFailed');
}

/** What to show when starting or running an export/import throws. */
export function transferErrorText(e: unknown, kind: 'export' | 'import'): string {
  if (e instanceof ApiError && e.code === 'job_running') {
    return kind === 'export'
      ? t('dialogs.transfer.exportRunning')
      : t('dialogs.transfer.importRunning');
  }
  const reason = e instanceof Error ? e.message : String(e);
  return kind === 'export'
    ? t('dialogs.transfer.exportFailed', { reason })
    : t('dialogs.transfer.importFailed', { reason });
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
