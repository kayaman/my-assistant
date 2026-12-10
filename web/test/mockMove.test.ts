/** M12: the mock API's POST folders/move and its 'move' job. */
import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createApi, ForbiddenError, NotFoundError, PathTakenError } from '../src/api';
import { uploadFile } from '../src/files/upload';
import { mockUploadTransport } from '../src/mock/files';
import { mockFetch, mockTiming } from '../src/mock/server';
import { pollJob } from '../src/transfer';

const api = createApi(mockFetch, mockFetch);

beforeAll(() => {
  mockTiming.jobMs = 0;
});

async function vaultWith(name: string) {
  const v = (await api.createVault({ name })).id;
  const plan = await api.createNote(v, { path: 'Work/Plan.md', body: 'plan' });
  const deep = await api.createNote(v, { path: 'Work/Q1/Deep.md', body: 'deep' });
  const other = await api.createNote(v, { path: 'Other/Keep.md', body: 'keep' });
  await api.createFolder(v, { path: 'Work/Empty' });
  const file = await uploadFile(api, v, new File(['x'], 'pic.png', { type: 'image/png' }), {
    transport: mockUploadTransport,
    folder: 'Work/Q1',
  });
  return { v, plan, deep, other, file };
}

const finish = (v: string, id: string) =>
  pollJob(async () => (await api.job(v, id)).job, { sleep: async () => {} });

describe('mock folders/move', () => {
  it('moves the notes, subfolders and attachments, as a job', async () => {
    const { v, plan, deep, other, file } = await vaultWith('Move 1');
    const { job } = await api.moveFolder(v, 'Work', 'Archive/Work');
    expect(job).toMatchObject({ kind: 'move', from: 'Work', to: 'Archive/Work' });
    const done = await finish(v, job.id);
    expect(done).toMatchObject({ status: 'done', from: 'Work', to: 'Archive/Work' });
    expect(done.stats).toMatchObject({ notes: 2, files: 1 });

    const tree = await api.tree(v);
    const paths = Object.fromEntries(tree.notes.map((n) => [n.id, n.path]));
    expect(paths[plan.id]).toBe('Archive/Work/Plan.md');
    expect(paths[deep.id]).toBe('Archive/Work/Q1/Deep.md');
    expect(paths[other.id]).toBe('Other/Keep.md');
    expect(tree.folders).toEqual(
      expect.arrayContaining(['Archive', 'Archive/Work', 'Archive/Work/Q1', 'Archive/Work/Empty']),
    );
    expect(tree.folders.some((f) => f === 'Work' || f.startsWith('Work/'))).toBe(false);
    expect(tree.files?.find((f) => f.id === file.id)?.folder).toBe('Archive/Work/Q1');
    // A moved note has a new version, so other devices refetch it; its text is unchanged.
    const moved = await api.getNote(v, plan.id);
    expect(moved.version).toBe(plan.version + 1);
    expect(moved.body).toBe('plan');
  });

  it('renames a folder, a case-only rename too', async () => {
    const { v, plan } = await vaultWith('Move 2');
    await finish(v, (await api.moveFolder(v, 'Work', 'Jobs')).job.id);
    expect((await api.getNote(v, plan.id)).path).toBe('Jobs/Plan.md');
    await finish(v, (await api.moveFolder(v, 'Jobs', 'JOBS')).job.id);
    expect((await api.getNote(v, plan.id)).path).toBe('JOBS/Plan.md');
    expect((await api.tree(v)).folders).toContain('JOBS');
  });

  it('validates like the contract', async () => {
    const { v } = await vaultWith('Move 3');
    await expect(api.moveFolder(v, 'Work', 'Work/Q1/Inner')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_path',
    });
    await expect(api.moveFolder(v, 'Work', 'Work')).rejects.toMatchObject({
      code: 'invalid_path',
    });
    await expect(api.moveFolder(v, 'Work', 'bad:name')).rejects.toMatchObject({
      code: 'invalid_path',
    });
    await expect(api.moveFolder(v, 'Nope', 'Elsewhere')).rejects.toBeInstanceOf(NotFoundError);
    await expect(api.moveFolder(v, 'Nope', 'Elsewhere')).rejects.toMatchObject({
      code: 'folder_not_found',
    });
    await expect(api.moveFolder(v, 'Work', 'other')).rejects.toBeInstanceOf(PathTakenError);
    await expect(api.moveFolder(v, 'Work/Q1', 'Other/Keep.md')).rejects.toBeInstanceOf(
      PathTakenError,
    );
  });

  it('one move at a time per vault: job_running', async () => {
    const { v } = await vaultWith('Move 4');
    mockTiming.jobMs = 60_000;
    try {
      const { job } = await api.moveFolder(v, 'Work', 'A');
      const second = api.moveFolder(v, 'Other', 'B');
      await expect(second).rejects.toBeInstanceOf(ApiError);
      await expect(api.moveFolder(v, 'Other', 'B')).rejects.toMatchObject({
        status: 409,
        code: 'job_running',
      });
      expect((await api.job(v, job.id)).job.status).toBe('running');
    } finally {
      mockTiming.jobMs = 0;
    }
  });

  it('viewers may not move folders', async () => {
    await expect(api.moveFolder('shared', 'A', 'B')).rejects.toBeInstanceOf(ForbiddenError);
  });
});
