/** M11b: attachments live in folders (docs/superpowers/specs/2026-12-09-m11b-folder-attachments-design.md). */
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkFile, mkFileIn, type World, world } from './harness';

let w: World;
beforeEach(() => {
  w = world();
});

const CREATE = 'POST /api/vaults/{vaultId}/files';
const LIST = 'GET /api/vaults/{vaultId}/files';

const create = (body: Record<string, unknown>, sub = 'u1') =>
  call(CREATE, { body: { size: 10, contentType: 'image/png', ...body }, sub });
const mkFolder = (path: string) => call('POST /api/vaults/{vaultId}/folders', { body: { path } });
const fileSks = () =>
  w.table
    .all()
    .map((i) => String(i.SK))
    .filter((s) => s.startsWith('FILE'));

describe('POST files with a folder', () => {
  it('stores the folder (canonical casing) and locks the name per folder', async () => {
    await mkFolder('Trip/Day 1');
    const res = await create({ name: 'Photo.jpg', folder: 'trip/day 1/' });
    expect(res.status).toBe(201);
    expect(res.json.file).toMatchObject({ name: 'Photo.jpg', folder: 'Trip/Day 1' });
    const id = res.json.file.id;
    expect(w.table.get('VAULT#v1', `FILE#${id}`)).toMatchObject({
      folder: 'Trip/Day 1',
      nameKey: 'trip/day 1/photo.jpg',
    });
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/day 1/photo.jpg')).toMatchObject({
      fileId: id,
    });
  });

  it('400 folder_required without a folder or for the top level; nothing is written', async () => {
    for (const folder of [undefined, '', '/', ' / ']) {
      const res = await create({ name: 'A.png', ...(folder === undefined ? {} : { folder }) });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'folder_required' });
    }
    expect(fileSks()).toEqual([]);
  });

  it('allows the same name in different folders, refuses it twice in one folder', async () => {
    await mkFolder('Trip');
    await mkFolder('Work');
    await mkFolder('Files');
    expect((await create({ name: 'photo.jpg', folder: 'Files' })).status).toBe(201);
    expect((await create({ name: 'photo.jpg', folder: 'Trip' })).status).toBe(201);
    expect((await create({ name: 'photo.jpg', folder: 'Work' })).status).toBe(201);
    const dup = await create({ name: 'PHOTO.jpg', folder: 'trip' });
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual({ error: 'path_taken' });
  });

  it('404 folder_not_found for a folder that does not exist; 400 for an invalid one', async () => {
    const res = await create({ name: 'x.png', folder: 'Nope' });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'folder_not_found' });
    expect((await create({ name: 'x.png', folder: '../x' })).status).toBe(400);
    expect((await create({ name: 'x.png', folder: 7 })).status).toBe(400);
    expect(fileSks()).toEqual([]);
  });
});

describe('200 MiB uploads', () => {
  it('accepts exactly 200 MiB, the presigned POST allows up to it; one byte more is 413', async () => {
    const max = 200 * 1024 * 1024;
    await mkFolder('Files');
    const res = await create({
      name: 'big.mp4',
      size: max,
      contentType: 'video/mp4',
      folder: 'Files',
    });
    expect(res.status).toBe(201);
    const policy = JSON.parse(
      Buffer.from(res.json.upload.fields.Policy, 'base64').toString('utf8'),
    );
    expect(policy.conditions).toContainEqual(['content-length-range', 1, max]);
    expect((await create({ name: 'bigger.mp4', size: max + 1, folder: 'Files' })).status).toBe(413);
  });
});

describe('pre-M11b file items (no folder attribute)', () => {
  it('are found and listed at the root; the same name in a folder is free', async () => {
    mkFile(w, 'old', 'Legacy.png');
    const list = await call(LIST);
    expect(list.json.files).toEqual([expect.objectContaining({ id: 'old', folder: '' })]);
    const url = await call('GET /api/vaults/{vaultId}/files/{fileId}/url', {
      params: { fileId: 'old' },
    });
    expect(url.status).toBe(200);
    await mkFolder('Sub');
    expect((await create({ name: 'legacy.png', folder: 'Sub' })).status).toBe(201);
  });
});

describe('GET files', () => {
  it('lists files with their folder, sorted by folder then name', async () => {
    mkFileIn(w, 'f1', 'b', 'z.png');
    mkFileIn(w, 'f2', '', 'y.png');
    mkFileIn(w, 'f3', 'a', 'x.png');
    mkFile(w, 'f4', 'A.png');
    const list = await call(LIST);
    const got = list.json.files.map(
      (f: { folder: string; name: string }) => `${f.folder}|${f.name}`,
    );
    expect(got).toEqual(['|A.png', '|y.png', 'a|x.png', 'b|z.png']);
  });
});

const TREE = 'GET /api/vaults/{vaultId}/tree';

describe('GET tree lists files', () => {
  it('ready files only, TreeFile shape, sorted by folder then name', async () => {
    await mkFolder('a');
    mkFileIn(w, 'f1', 'a', 'z.png', 7);
    mkFile(w, 'f2', 'Legacy.png');
    const pending = await create({ name: 'pending.png', folder: 'a' });
    expect(pending.status).toBe(201);
    const tree = await call(TREE);
    expect(tree.status).toBe(200);
    expect(tree.json.files).toEqual([
      { id: 'f2', name: 'Legacy.png', folder: '', size: 3, contentType: 'image/png' },
      { id: 'f1', name: 'z.png', folder: 'a', size: 7, contentType: 'image/png' },
    ]);
  });

  it('the tree ETag changes on upload complete, move and delete', async () => {
    await mkFolder('Trip');
    await mkFolder('Files');
    const etag = async () => (await call(TREE)).headers.etag;
    const e0 = await etag();
    const created = await create({ name: 'p.png', folder: 'Files' });
    const id = created.json.file.id;
    // Pending files are not in the tree.
    expect(await etag()).toBe(e0);
    w.bucket.put(`vaults/v1/files/${id}`, 'img');
    const done = await call('POST /api/vaults/{vaultId}/files/{fileId}/complete', {
      params: { fileId: id },
    });
    expect(done.status).toBe(200);
    const e1 = await etag();
    expect(e1).not.toBe(e0);
    // An unchanged tree answers 304 to its ETag.
    expect((await call(TREE, { headers: { 'if-none-match': String(e1) } })).status).toBe(304);
    await move(id, { folder: 'Trip' });
    const e2 = await etag();
    expect(e2).not.toBe(e1);
    const del = await call('DELETE /api/vaults/{vaultId}/files/{fileId}', {
      params: { fileId: id },
    });
    expect(del.status).toBe(204);
    const e3 = await etag();
    expect(e3).not.toBe(e2);
    expect(e3).toBe(e0);
  });
});

describe('DELETE folders with files', () => {
  const delFolder = (path: string) =>
    call('DELETE /api/vaults/{vaultId}/folders', { query: { path } });

  it('409 folder_not_empty when files live directly in the folder', async () => {
    await mkFolder('Trip');
    mkFileIn(w, 'f1', 'Trip', 'a.png');
    const res = await delFolder('Trip');
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'folder_not_empty' });
  });

  it('409 folder_not_empty when files live deeper (the subfolder itself was deleted)', async () => {
    await mkFolder('Trip/Day');
    mkFileIn(w, 'f1', 'Trip/Day', 'a.png');
    w.table.items.delete('VAULT#v1\u0000FOLDER#trip/day');
    expect((await delFolder('Trip')).status).toBe(409);
  });

  it('a pending upload in progress blocks; an abandoned one is cleaned up', async () => {
    await mkFolder('Trip');
    const res = await create({ name: 'p.png', folder: 'Trip' });
    const id = res.json.file.id;
    expect((await delFolder('Trip')).status).toBe(409);
    // Abandoned: created long ago, never completed.
    w.table.put({ ...w.table.get('VAULT#v1', `FILE#${id}`), createdAt: '2026-01-01T00:00:00Z' });
    expect((await delFolder('Trip')).status).toBe(204);
    expect(w.table.get('VAULT#v1', `FILE#${id}`)).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/p.png')).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'FOLDER#trip')).toBeUndefined();
  });

  it('a file at the root or in a sibling with the same prefix does not block', async () => {
    await mkFolder('Trip');
    await mkFolder('Trips');
    mkFileIn(w, 'f1', 'Trips', 'a.png');
    mkFile(w, 'f2', 'Trip.png');
    expect((await delFolder('Trip')).status).toBe(204);
  });
});

const MOVE = 'PATCH /api/vaults/{vaultId}/files/{fileId}';
const move = (fileId: string, body: unknown, sub = 'u1') =>
  call(MOVE, { params: { fileId }, body, sub });

describe('PATCH files/{fileId} (move)', () => {
  it('moves a file to another folder, swapping the name lock', async () => {
    mkFile(w, 'f1', 'Photo.jpg');
    await mkFolder('Trip');
    const res = await move('f1', { folder: 'trip' }, 'u2');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: 'f1', name: 'Photo.jpg', folder: 'Trip' });
    expect(w.table.get('VAULT#v1', 'FILENAME#photo.jpg')).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/photo.jpg')).toMatchObject({ fileId: 'f1' });
    expect(w.table.get('VAULT#v1', 'FILE#f1')).toMatchObject({
      folder: 'Trip',
      nameKey: 'trip/photo.jpg',
    });
    // The root name is free again, but nothing moves back to the top level.
    const back = await move('f1', { folder: '' });
    expect(back.status).toBe(400);
    expect(back.json).toEqual({ error: 'folder_required' });
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/photo.jpg')).toMatchObject({ fileId: 'f1' });
  });

  it('400 folder_required for the top level, also for a file already there', async () => {
    mkFile(w, 'f1', 'a.png');
    for (const folder of ['', '/']) {
      const res = await move('f1', { folder });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'folder_required' });
    }
    expect(w.table.get('VAULT#v1', 'FILENAME#a.png')).toMatchObject({ fileId: 'f1' });
    expect(w.table.get('VAULT#v1', 'FILE#f1')).not.toHaveProperty('folder');
  });

  it('moving to the folder it is already in is a no-op 200', async () => {
    await mkFolder('Trip');
    mkFileIn(w, 'f1', 'Trip', 'a.png');
    const res = await move('f1', { folder: 'TRIP' });
    expect(res.status).toBe(200);
    expect(res.json.folder).toBe('Trip');
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/a.png')).toMatchObject({ fileId: 'f1' });
  });

  it('409 path_taken when the target folder has that name', async () => {
    await mkFolder('Trip');
    mkFile(w, 'f1', 'a.png');
    mkFileIn(w, 'f2', 'Trip', 'A.PNG');
    const res = await move('f1', { folder: 'Trip' });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'path_taken' });
    expect(w.table.get('VAULT#v1', 'FILENAME#a.png')).toMatchObject({ fileId: 'f1' });
    expect(w.table.get('VAULT#v1', 'FILE#f1')).not.toHaveProperty('folder');
  });

  it('404 folder_not_found or unknown file, 400 bad body, 403 viewer', async () => {
    mkFile(w, 'f1', 'a.png');
    expect((await move('f1', { folder: 'Nope' })).json).toEqual({ error: 'folder_not_found' });
    await mkFolder('Trip');
    expect((await move('nope', { folder: 'Trip' })).status).toBe(404);
    expect((await move('f1', {})).status).toBe(400);
    expect((await move('f1', { folder: '../x' })).status).toBe(400);
    expect((await move('f1', { folder: 'Trip' }, 'u3')).status).toBe(403);
  });
});

describe('trash and restore keep the folder', () => {
  const trash = (fileId: string) =>
    call('DELETE /api/vaults/{vaultId}/files/{fileId}', { params: { fileId } });
  const restore = (fileId: string) =>
    call('POST /api/vaults/{vaultId}/trash/files/{fileId}/restore', { params: { fileId } });

  it('trash lists the folder; restore puts the file back in it', async () => {
    await mkFolder('Trip');
    mkFileIn(w, 'f1', 'Trip', 'a.png');
    expect((await trash('f1')).status).toBe(204);
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/a.png')).toBeUndefined();
    const list = await call('GET /api/vaults/{vaultId}/trash');
    expect(list.json.files).toEqual([expect.objectContaining({ id: 'f1', folder: 'Trip' })]);
    const res = await restore('f1');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: 'f1', name: 'a.png', folder: 'Trip' });
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/a.png')).toMatchObject({ fileId: 'f1' });
    expect(w.table.get('VAULT#v1', 'FILE#f1')).toMatchObject({
      folder: 'Trip',
      nameKey: 'trip/a.png',
    });
  });

  it('name taken in the folder: restored name in that folder (root name is irrelevant)', async () => {
    await mkFolder('Trip');
    mkFileIn(w, 'f1', 'Trip', 'a.png');
    await trash('f1');
    mkFileIn(w, 'f2', 'Trip', 'A.png');
    mkFileIn(w, 'f3', '', 'a (restored).png');
    const res = await restore('f1');
    expect(res.json).toMatchObject({ name: 'a (restored).png', folder: 'Trip' });
    expect(w.table.get('VAULT#v1', 'FILENAME#trip/a (restored).png')).toMatchObject({
      fileId: 'f1',
    });
  });

  it('restores into Files/ (created) when the folder is gone', async () => {
    await mkFolder('Trip');
    mkFileIn(w, 'f1', 'Trip', 'a.png');
    await trash('f1');
    expect(
      (await call('DELETE /api/vaults/{vaultId}/folders', { query: { path: 'Trip' } })).status,
    ).toBe(204);
    const res = await restore('f1');
    expect(res.json).toMatchObject({ name: 'a.png', folder: 'Files' });
    expect(w.table.get('VAULT#v1', 'FOLDER#files')).toMatchObject({ path: 'Files' });
    expect(w.table.get('VAULT#v1', 'FILENAME#files/a.png')).toMatchObject({ fileId: 'f1' });
  });

  it('a trashed top-level file (no folder) restores into Files/, renamed if taken there', async () => {
    await mkFolder('files');
    mkFile(w, 'f1', 'Old.png');
    await trash('f1');
    mkFileIn(w, 'f2', 'files', 'old.png');
    const res = await restore('f1');
    expect(res.json).toMatchObject({ name: 'Old (restored).png', folder: 'files' });
    expect(w.table.get('VAULT#v1', 'FILENAME#files/old (restored).png')).toMatchObject({
      fileId: 'f1',
    });
  });
});
