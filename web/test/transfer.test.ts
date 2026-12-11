import { type Job, MAX_IMPORT_BYTES } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { createApi } from '../src/api';
import { mockUploadTransport } from '../src/mock/files';
import { mockFetch, mockTiming } from '../src/mock/server';
import { checkImportFile, JOB_POLL_MS, pollJob, runImport, statsText } from '../src/transfer';

const job = (status: Job['status'], extra: Partial<Job> = {}): Job => ({
  id: 'j',
  kind: 'export',
  status,
  createdAt: '',
  ...extra,
});

describe('pollJob', () => {
  it('polls every 2 s until the job is done or failed', async () => {
    const seen = [job('queued'), job('running'), job('done', { url: 'u' })];
    const sleeps: number[] = [];
    const updates: string[] = [];
    const final = await pollJob(async () => seen.shift() ?? job('failed'), {
      sleep: async (ms) => void sleeps.push(ms),
      onUpdate: (j) => void updates.push(j.status),
    });
    expect(JOB_POLL_MS).toBe(2000);
    expect(final).toMatchObject({ status: 'done', url: 'u' });
    expect(updates).toEqual(['queued', 'running', 'done']);
    expect(sleeps).toEqual([2000, 2000]);
  });

  it('stops when aborted', async () => {
    const ctl = new AbortController();
    const p = pollJob(async () => job('running'), {
      sleep: async () => ctl.abort(),
      signal: ctl.signal,
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('import checks', () => {
  it('wants a non-empty .zip within MAX_IMPORT_BYTES', () => {
    expect(checkImportFile({ name: 'v.zip', size: 10 })).toBeUndefined();
    expect(checkImportFile({ name: 'v.ZIP', size: 10 })).toBeUndefined();
    expect(checkImportFile({ name: 'v.tar', size: 10 })).toMatch(/\.zip/);
    expect(checkImportFile({ name: 'v.zip', size: 0 })).toMatch(/empty/);
    expect(checkImportFile({ name: 'v.zip', size: MAX_IMPORT_BYTES + 1 })).toMatch(/500 MB/);
  });

  it('summarises the stats', () => {
    expect(statsText({ notes: 3, files: 1, skipped: 2, renamed: 1 })).toBe(
      'Imported 3 notes and 1 attachment. 2 files were skipped. 1 was renamed to avoid a clash.',
    );
    expect(statsText({ notes: 1, files: 0, skipped: 0, renamed: 0 })).toBe(
      'Imported 1 note and 0 attachments.',
    );
  });
});

describe('runImport against the mock', () => {
  it('uploads with progress, starts the job and returns its stats', async () => {
    mockTiming.jobMs = 0;
    const api = createApi(mockFetch, mockFetch);
    const v = (await api.createVault({ name: 'Import run' })).id;
    const progress: number[] = [];
    const done = await runImport(api, v, new File(['PK'], 'vault.zip'), {
      transport: mockUploadTransport,
      onProgress: (f) => void progress.push(f),
      sleep: async () => {},
    });
    expect(done.status).toBe('done');
    expect(done.stats?.notes).toBe(1);
    expect(progress.at(-1)).toBe(1);
  });
});

describe('transferErrorText', () => {
  it('explains a job already running instead of showing the raw 409', async () => {
    const { transferErrorText } = await import('../src/transfer');
    const { ApiError } = await import('../src/api');
    expect(transferErrorText(new ApiError(409, 'job_running'), 'export')).toBe(
      'An export of this library is already in progress. Try again in a few minutes.',
    );
    expect(transferErrorText(new ApiError(409, 'job_running'), 'import')).toBe(
      'An import into this library is already in progress. Try again in a few minutes.',
    );
    expect(transferErrorText(new Error('boom'), 'export')).toBe('Couldn’t export. boom');
  });
});
