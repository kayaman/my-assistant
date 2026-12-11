import { FILES_FOLDER, uploadFolder } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { createApi, ForbiddenError, PathTakenError } from '../src/api';
import { uploadFile } from '../src/files/upload';
import { mockUploadTransport } from '../src/mock/files';
import { mockFetch } from '../src/mock/server';

const api = createApi(mockFetch);
const transport = mockUploadTransport;
const folder = FILES_FOLDER;

describe('mock attachments', () => {
  it('upload -> list -> url -> delete, with (1) on a name collision', async () => {
    const file = new File(['hello'], 'Note.txt', { type: 'text/plain' });
    const a = await uploadFile(api, 'empty', file, { transport, folder });
    const b = await uploadFile(api, 'empty', file, { transport, folder });
    expect([a.name, b.name]).toEqual(['Note.txt', 'Note (1).txt']);
    expect(a).toMatchObject({ status: 'ready', size: 5, contentType: 'text/plain' });

    const { files } = await api.listFiles('empty');
    expect(files.map((f) => f.name)).toEqual(['Note (1).txt', 'Note.txt']);

    const { url, expiresAt } = await api.fileUrl('empty', a.id);
    expect(url).toMatch(/^blob:/);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

    await api.deleteFile('empty', a.id);
    await api.deleteFile('empty', b.id);
    expect((await api.listFiles('empty')).files).toEqual([]);
  });

  it('complete without an upload is 409 upload_missing', async () => {
    const res = await api.createFile('empty', {
      name: 'never.bin',
      size: 3,
      contentType: 'application/octet-stream',
      folder,
    });
    await expect(api.completeFile('empty', res.file.id)).rejects.toMatchObject({
      status: 409,
      code: 'upload_missing',
    });
    await api.deleteFile('empty', res.file.id);
  });

  it('a viewer cannot upload', async () => {
    await expect(
      api.createFile('shared', { name: 'x.png', size: 1, contentType: 'image/png', folder }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('mock attachments in folders (M11b)', () => {
  const file = (name: string, text = 'hi') => new File([text], name, { type: 'text/plain' });

  it('uploads into a folder; names are unique per folder; folder_not_found', async () => {
    await api.createFolder('empty', { path: 'Trip/Day 1' });
    const root = await uploadFile(api, 'empty', file('photo.txt'), { transport, folder });
    const trip = await uploadFile(api, 'empty', file('photo.txt'), {
      transport,
      folder: 'trip/Day 1',
    });
    expect(root).toMatchObject({ name: 'photo.txt', folder: 'Files' });
    // The folder is stored the way the vault spells it.
    expect(trip).toMatchObject({ name: 'photo.txt', folder: 'Trip/Day 1' });
    const again = await uploadFile(api, 'empty', file('PHOTO.txt'), {
      transport,
      folder: 'Trip/Day 1',
    });
    expect(again.name).toBe('PHOTO (1).txt');
    await expect(
      api.createFile('empty', { name: 'x.txt', size: 1, contentType: 'text/plain', folder: 'No' }),
    ).rejects.toMatchObject({ status: 404, code: 'folder_not_found' });
    for (const f of [root, trip, again]) await api.deleteFile('empty', f.id);
  });

  it('no file at the top level: folder_required on create and move', async () => {
    for (const body of [{}, { folder: '' }, { folder: '/' }]) {
      await expect(
        api.createFile('empty', {
          name: 'x.txt',
          size: 1,
          contentType: 'text/plain',
          ...body,
        } as never),
      ).rejects.toMatchObject({ status: 400, code: 'folder_required' });
    }
    const a = await uploadFile(api, 'empty', file('top.txt'), { transport, folder });
    await expect(api.moveFile('empty', a.id, '')).rejects.toMatchObject({
      status: 400,
      code: 'folder_required',
    });
    await api.deleteFile('empty', a.id);
  });

  it('an upload from a note at the top level goes to Files/, created when missing', async () => {
    const v = (await api.createVault({ name: 'Top-level upload' })).id;
    const a = await uploadFile(api, v, file('pic.txt'), { transport, folder: uploadFolder('') });
    expect(a.folder).toBe('Files');
    expect((await api.tree(v)).folders).toContain('Files');
    // An existing folder keeps its casing.
    const w = (await api.createVault({ name: 'Lowercase files' })).id;
    await api.createFolder(w, { path: 'files' });
    const b = await uploadFile(api, w, file('pic.txt'), { transport, folder: uploadFolder('') });
    expect(b.folder).toBe('files');
  });

  it('the seed keeps its attachments in folders', async () => {
    const { files } = await api.listFiles('personal');
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => !f.folder)).toEqual([]);
    expect(files.find((f) => f.name === 'readme.txt')?.folder).toBe('Files');
  });

  it('the tree lists ready files and its ETag changes on upload, move and delete', async () => {
    await api.createFolder('empty', { path: 'Docs' });
    const t0 = await api.treeIfChanged('empty');
    if (t0.kind !== 'tree') throw new Error('expected a tree');
    expect(t0.tree.files).toEqual([]);
    const a = await uploadFile(api, 'empty', file('a.txt', 'abc'), { transport, folder });
    const t1 = await api.treeIfChanged('empty', t0.etag);
    if (t1.kind !== 'tree') throw new Error('expected a change');
    expect(t1.tree.files).toEqual([
      { id: a.id, name: 'a.txt', folder: 'Files', size: 3, contentType: 'text/plain' },
    ]);
    const moved = await api.moveFile('empty', a.id, 'docs');
    expect(moved.folder).toBe('Docs');
    const t2 = await api.treeIfChanged('empty', t1.etag);
    if (t2.kind !== 'tree') throw new Error('expected a change');
    expect(t2.tree.files?.[0]?.folder).toBe('Docs');
    // Pending uploads are not in the tree.
    const pending = await api.createFile('empty', {
      name: 'p.bin',
      size: 1,
      contentType: 'application/octet-stream',
      folder,
    });
    expect((await api.treeIfChanged('empty', t2.etag)).kind).toBe('notModified');

    // A folder holding a file can't be deleted.
    await expect(api.deleteFolder('empty', 'Docs')).rejects.toMatchObject({
      status: 409,
      code: 'folder_not_empty',
    });
    await api.deleteFile('empty', a.id);
    await api.deleteFile('empty', pending.file.id);
    const t3 = await api.treeIfChanged('empty', t2.etag);
    if (t3.kind !== 'tree') throw new Error('expected a change');
    expect(t3.tree.files).toEqual([]);
    await api.deleteFolder('empty', 'Docs');
  });

  it('move: path_taken in the target folder, folder_not_found, editor only', async () => {
    await api.createFolder('empty', { path: 'Box' });
    const a = await uploadFile(api, 'empty', file('same.txt'), { transport, folder });
    const b = await uploadFile(api, 'empty', file('same.txt'), { transport, folder: 'Box' });
    await expect(api.moveFile('empty', a.id, 'Box')).rejects.toBeInstanceOf(PathTakenError);
    await expect(api.moveFile('empty', a.id, 'Missing')).rejects.toMatchObject({
      status: 404,
      code: 'folder_not_found',
    });
    await api.deleteFile('empty', a.id);
    expect((await api.moveFile('empty', b.id, folder)).folder).toBe('Files');
    await api.deleteFile('empty', b.id);
  });

  it('a viewer cannot move a file', async () => {
    await expect(api.moveFile('shared', 'nope', folder)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('restore keeps the folder, or goes to Files/ when the folder is gone', async () => {
    await api.createFolder('empty', { path: 'Gone' });
    await api.createFolder('empty', { path: 'Kept' });
    const a = await uploadFile(api, 'empty', file('r.txt'), { transport, folder: 'Kept' });
    const b = await uploadFile(api, 'empty', file('s.txt'), { transport, folder: 'Gone' });
    await api.deleteFile('empty', a.id);
    await api.deleteFile('empty', b.id);
    await api.deleteFolder('empty', 'Gone');
    expect((await api.restoreTrashedFile('empty', a.id)).folder).toBe('Kept');
    expect((await api.restoreTrashedFile('empty', b.id)).folder).toBe('Files');
    for (const f of [a, b]) await api.deleteFile('empty', f.id);
  });
});
