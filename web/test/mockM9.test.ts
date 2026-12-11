import { MAX_IMPORT_BYTES, MAX_PINS } from '@notes/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApi, ForbiddenError, NotFoundError } from '../src/api';
import { uploadFile } from '../src/files/upload';
import { mockUploadTransport } from '../src/mock/files';
import { mockExportEntries, mockFetch, mockTiming } from '../src/mock/server';

const api = createApi(mockFetch, mockFetch);
const transport = mockUploadTransport;
const DAY = 86_400_000;

beforeAll(() => {
  mockTiming.jobMs = 0;
});

async function newVault(name: string) {
  return (await api.createVault({ name })).id;
}

describe('mock trash: notes', () => {
  it('delete moves a note to the trash, restore brings it back at its path', async () => {
    const v = await newVault('Trash 1');
    const n = await api.createNote(v, { path: 'A/Plan.md', body: 'x' });
    await api.deleteNote(v, n.id);
    expect((await api.tree(v)).notes).toEqual([]);
    await expect(api.getNote(v, n.id)).rejects.toBeInstanceOf(NotFoundError);

    const { notes } = await api.trash(v);
    expect(notes).toHaveLength(1);
    const t = notes[0]!;
    expect(t).toMatchObject({ id: n.id, path: 'A/Plan.md', deletedBy: 'u-dev' });
    expect(Date.parse(t.expiresAt) - Date.parse(t.deletedAt)).toBe(30 * DAY);

    const meta = await api.restoreTrashedNote(v, n.id);
    expect(meta.path).toBe('A/Plan.md');
    expect((await api.getNote(v, n.id)).body).toBe('x');
    expect((await api.trash(v)).notes).toEqual([]);
  });

  it('restores as "(restored)" and then "(restored) 2" when the path is taken', async () => {
    const v = await newVault('Trash 2');
    const a = await api.createNote(v, { path: 'Plan.md' });
    await api.deleteNote(v, a.id);
    const b = await api.createNote(v, { path: 'Plan.md' });
    await api.deleteNote(v, b.id);
    await api.createNote(v, { path: 'plan.md' });
    expect((await api.restoreTrashedNote(v, a.id)).path).toBe('Plan (restored).md');
    expect((await api.restoreTrashedNote(v, b.id)).path).toBe('Plan (restored) 2.md');
  });

  it('purges one item, empties the trash, and 404s unknown items', async () => {
    const v = await newVault('Trash 3');
    const a = await api.createNote(v, { path: 'a.md' });
    const b = await api.createNote(v, { path: 'b.md' });
    await api.deleteNote(v, a.id);
    await api.deleteNote(v, b.id);
    await api.purgeTrashedNote(v, a.id);
    expect((await api.trash(v)).notes.map((n) => n.id)).toEqual([b.id]);
    await api.emptyTrash(v);
    expect(await api.trash(v)).toEqual({ notes: [], files: [] });
    await expect(api.restoreTrashedNote(v, a.id)).rejects.toMatchObject({
      status: 404,
      code: 'trash_not_found',
    });
  });

  it('a viewer can list the trash but not change it', async () => {
    expect(await api.trash('shared')).toEqual({ notes: [], files: [] });
    await expect(api.emptyTrash('shared')).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('mock trash: files', () => {
  it('delete moves a file to the trash; restore renames on a collision', async () => {
    const v = await newVault('Files trash');
    const file = new File(['hi'], 'pic.png', { type: 'image/png' });
    const a = await uploadFile(api, v, file, { transport, folder: 'Files' });
    await api.deleteFile(v, a.id);
    expect((await api.listFiles(v)).files).toEqual([]);
    expect((await api.trash(v)).files.map((f) => f.name)).toEqual(['pic.png']);
    await uploadFile(api, v, file, { transport, folder: 'Files' });
    expect((await api.restoreTrashedFile(v, a.id)).name).toBe('pic (restored).png');
    expect((await api.listFiles(v)).files.map((f) => f.name).sort()).toEqual([
      'pic (restored).png',
      'pic.png',
    ]);
  });
});

describe('mock tasks', () => {
  it('lists task lines across notes, filtered by status, skipping code', async () => {
    const v = await newVault('Tasks');
    const n = await api.createNote(v, {
      path: 'T.md',
      body: '- [ ] one\n- [x] two\n```\n- [ ] code\n```\n* [ ] three',
    });
    const open = (await api.tasks(v)).tasks;
    expect(open.map((t) => [t.line, t.text, t.done])).toEqual([
      [1, 'one', false],
      [6, 'three', false],
    ]);
    expect(open[0]).toMatchObject({ noteId: n.id, path: 'T.md', title: 'T' });
    expect((await api.tasks(v, 'done')).tasks.map((t) => t.text)).toEqual(['two']);
    expect((await api.tasks(v, 'all')).tasks).toHaveLength(3);
  });
});

describe('mock pins', () => {
  it('stores pins per vault, drops unknown ids, and shows them in /me', async () => {
    const v = await newVault('Pins');
    const a = await api.createNote(v, { path: 'a.md' });
    expect(await api.setPins(v, [a.id, 'nope'])).toEqual({ noteIds: [a.id] });
    const me = await api.me();
    expect(me.vaults.find((x) => x.id === v)?.pins).toEqual([a.id]);
  });

  it('refuses more than MAX_PINS', async () => {
    const ids = Array.from({ length: MAX_PINS + 1 }, (_, i) => `n${i}`);
    await expect(api.setPins('empty', ids)).rejects.toMatchObject({
      status: 400,
      code: 'too_many_pins',
    });
  });
});

describe('mock vault settings', () => {
  it('the owner PATCHes settings; the rest are kept', async () => {
    const v = await newVault('Settings');
    const s = await api.renameVault(v, { settings: { dailyFolder: 'Daily/' } });
    expect(s.name).toBe('Settings');
    expect(s.settings).toEqual({
      dailyFolder: 'Daily',
      dailyFormat: 'YYYY-MM-DD',
      templatesFolder: 'Templates',
    });
  });

  it("dailyTemplate '' clears the template", async () => {
    const v = await newVault('Settings 2');
    await api.renameVault(v, { settings: { dailyTemplate: 'Templates/Daily.md' } });
    const s = await api.renameVault(v, { settings: { dailyTemplate: '' } });
    expect(s.settings.dailyTemplate).toBeUndefined();
  });

  it('an editor cannot', async () => {
    await expect(
      api.renameVault('team', { settings: { dailyFolder: 'x' } }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('mock public links', () => {
  it('publish (idempotent) -> public GET -> unpublish -> 404', async () => {
    const v = await newVault('Public');
    const n = await api.createNote(v, { path: 'Hello.md', body: 'Hi there' });
    const p = await api.publish(v, n.id);
    expect(p.url).toMatch(new RegExp(`/p/${p.token}$`));
    expect((await api.publish(v, n.id)).token).toBe(p.token);
    expect((await api.getNote(v, n.id)).publicToken).toBe(p.token);
    expect(await api.publicNote(p.token)).toMatchObject({ title: 'Hello', body: 'Hi there' });
    await api.unpublish(v, n.id);
    await expect(api.publicNote(p.token)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('trashing a note revokes its link', async () => {
    const v = await newVault('Public 2');
    const n = await api.createNote(v, { path: 'x.md' });
    const p = await api.publish(v, n.id);
    await api.deleteNote(v, n.id);
    await expect(api.publicNote(p.token)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('a viewer cannot publish', async () => {
    const tree = await api.tree('shared');
    await expect(api.publish('shared', tree.notes[0]!.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('mock export / import', () => {
  it('an export job finishes with a download URL', async () => {
    const { job } = await api.startExport('personal');
    expect(job.kind).toBe('export');
    const done = (await api.job('personal', job.id)).job;
    expect(done.status).toBe('done');
    expect(done.url).toBeTruthy();
  });

  it('an import uploads the zip, runs and reports stats', async () => {
    const v = await newVault('Import');
    const zip = new File(['PK'], 'vault.zip', { type: 'application/zip' });
    const { job, upload } = await api.createImport(v, zip.size);
    await transport(upload.url, upload.fields, zip, () => {});
    await api.startImport(v, job.id);
    const done = (await api.job(v, job.id)).job;
    expect(done).toMatchObject({ kind: 'import', status: 'done' });
    expect(done.stats?.notes).toBeGreaterThan(0);
    expect((await api.tree(v)).notes.length).toBe(done.stats?.notes);
  });

  it('refuses an oversized import and unknown jobs', async () => {
    await expect(api.createImport('personal', MAX_IMPORT_BYTES + 1)).rejects.toMatchObject({
      code: 'import_too_large',
    });
    await expect(api.job('personal', 'nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('a folder export reports its folder and zips only that folder, at relative paths', async () => {
    const v = await newVault('Folder export');
    await api.createNote(v, { path: 'Projects/Plan.md', body: 'plan' });
    await api.createNote(v, { path: 'Projects/Deep/Spec.md', body: 'spec' });
    await api.createNote(v, { path: 'Other.md', body: 'other' });
    const { job } = await api.startExport(v, 'projects/');
    expect(job.folder).toBe('projects');
    const done = (await api.job(v, job.id)).job;
    expect(done).toMatchObject({ status: 'done', folder: 'projects' });
    expect(done.url).toBeTruthy();
    expect(Object.keys(mockExportEntries(v, 'projects')).sort()).toEqual([
      'Deep/Spec.md',
      'Plan.md',
    ]);
  });

  it('a bad folder is refused like the server does', async () => {
    await expect(api.startExport('personal', '../x')).rejects.toMatchObject({
      code: 'invalid_path',
    });
  });

  it('a viewer can export but not import', async () => {
    expect((await api.startExport('shared')).job.kind).toBe('export');
    await expect(api.createImport('shared', 10)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
