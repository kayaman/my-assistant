import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkFile, mkNote, type World, world } from './harness';

let w: World;
beforeEach(() => {
  w = world();
});

const DEL_NOTE = 'DELETE /api/vaults/{vaultId}/notes/{noteId}';
const DEL_FILE = 'DELETE /api/vaults/{vaultId}/files/{fileId}';
const TRASH = 'GET /api/vaults/{vaultId}/trash';
const RESTORE_NOTE = 'POST /api/vaults/{vaultId}/trash/notes/{noteId}/restore';
const RESTORE_FILE = 'POST /api/vaults/{vaultId}/trash/files/{fileId}/restore';
const PURGE_NOTE = 'DELETE /api/vaults/{vaultId}/trash/notes/{noteId}';
const PURGE_FILE = 'DELETE /api/vaults/{vaultId}/trash/files/{fileId}';
const EMPTY = 'DELETE /api/vaults/{vaultId}/trash';

const sks = () => w.table.all().map((i) => String(i.SK));
const DAY = 86_400_000;

async function trashNote(id: string, sub = 'u1') {
  return call(DEL_NOTE, { params: { noteId: id }, sub });
}

describe('DELETE note moves it to the trash', () => {
  it('keeps meta, body and history; frees the path; drops tags, links; enqueues a search delete', async () => {
    const n = await mkNote('a/Foo.md', 'hello #tag [[Bar]]');
    await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
      headers: { 'if-match': '"1"' },
      body: { body: 'v2 #tag [[Bar]]' },
    });
    const before = Date.now();
    const res = await trashNote(n.id, 'u2');
    expect(res.status).toBe(204);

    expect(w.table.get('VAULT#v1', `NOTE#${n.id}`)).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'PATH#a/foo.md')).toBeUndefined();
    expect(sks().filter((s) => s.startsWith('TAG#') || s.startsWith('LINK#'))).toEqual([]);
    expect(sks().filter((s) => s.startsWith(`NOTEVER#${n.id}#`))).toHaveLength(2);
    const t = w.table.get('VAULT#v1', `TRASH#NOTE#${n.id}`);
    expect(t).toMatchObject({ id: n.id, path: 'a/Foo.md', version: 2, deletedBy: 'u2' });
    // TTL attribute: epoch seconds, 30 days out.
    expect(typeof t?.expiresAt).toBe('number');
    const ttlMs = Number(t?.expiresAt) * 1000 - before;
    expect(ttlMs).toBeGreaterThan(30 * DAY - 5_000);
    expect(ttlMs).toBeLessThan(30 * DAY + 5_000);
    // The body object is untouched (no delete marker).
    expect(w.bucket.latest(`vaults/v1/notes/${n.id}.md`)).toBe('v2 #tag [[Bar]]');
    expect(w.sent().at(-1)).toEqual({ vaultId: 'v1', noteId: n.id, op: 'delete' });
  });

  it('invisible to tree, GET note, history, tags, backlinks; path reusable', async () => {
    const n = await mkNote('Foo.md', '#t');
    const src = await mkNote('Src.md', 'see [[Foo]]');
    await trashNote(n.id);
    const tree = await call('GET /api/vaults/{vaultId}/tree');
    expect(tree.json.notes.map((x: { id: string }) => x.id)).toEqual([src.id]);
    expect(
      (await call('GET /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: n.id } })).status,
    ).toBe(404);
    expect(
      (await call('GET /api/vaults/{vaultId}/notes/{noteId}/history', { params: { noteId: n.id } }))
        .status,
    ).toBe(404);
    expect((await call('GET /api/vaults/{vaultId}/tags')).json.tags).toEqual([]);
    // A new note can take the freed path.
    const again = await mkNote('Foo.md', 'new');
    const bl = await call('GET /api/vaults/{vaultId}/notes/{noteId}/backlinks', {
      params: { noteId: again.id },
    });
    expect(bl.json.notes.map((x: { id: string }) => x.id)).toEqual([src.id]);
  });

  it('If-Match: stale -> 409 with the current note; matching -> 204', async () => {
    const n = await mkNote('a.md', 'x');
    const stale = await call(DEL_NOTE, {
      params: { noteId: n.id },
      headers: { 'if-match': '"7"' },
    });
    expect(stale.status).toBe(409);
    expect(stale.json.current.id).toBe(n.id);
    const ok = await call(DEL_NOTE, { params: { noteId: n.id }, headers: { 'if-match': '"1"' } });
    expect(ok.status).toBe(204);
  });

  it('unpublishes', async () => {
    const n = await mkNote('a.md', 'x');
    w.table.put({
      ...w.table.get('VAULT#v1', `NOTE#${n.id}`),
      publicToken: 'tok',
      GSI1PK: 'PUBLIC#tok',
      GSI1SK: 'NOTE',
    });
    await trashNote(n.id);
    const t = w.table.get('VAULT#v1', `TRASH#NOTE#${n.id}`);
    expect(t?.publicToken).toBeUndefined();
    expect(t?.GSI1PK).toBeUndefined();
    expect(w.table.all().filter((i) => i.GSI1PK === 'PUBLIC#tok')).toEqual([]);
  });

  it('viewer: 403; unknown: 404; vault being deleted: 403', async () => {
    const n = await mkNote('a.md');
    expect((await trashNote(n.id, 'u3')).status).toBe(403);
    expect((await trashNote('nope')).status).toBe(404);
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: 'x' });
    expect((await trashNote(n.id)).status).toBe(403);
    expect(w.table.get('VAULT#v1', `NOTE#${n.id}`)).toBeDefined();
  });
});

describe('DELETE file moves it to the trash', () => {
  it('frees the name, keeps the object, hides it from the list and url', async () => {
    mkFile(w, 'f1', 'Pic.png');
    const res = await call(DEL_FILE, { params: { fileId: 'f1' }, sub: 'u2' });
    expect(res.status).toBe(204);
    expect(w.table.get('VAULT#v1', 'FILE#f1')).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'FILENAME#pic.png')).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'TRASH#FILE#f1')).toMatchObject({
      name: 'Pic.png',
      deletedBy: 'u2',
    });
    expect(w.bucket.latest('vaults/v1/files/f1')).toBe('img');
    expect((await call('GET /api/vaults/{vaultId}/files')).json.files).toEqual([]);
    const url = await call('GET /api/vaults/{vaultId}/files/{fileId}/url', {
      params: { fileId: 'f1' },
    });
    expect(url.status).toBe(404);
  });
});

describe('GET trash', () => {
  it('lists notes and files (newest first) with ISO deletedAt/expiresAt; viewer allowed', async () => {
    const a = await mkNote('a.md', '#x');
    const b = await mkNote('b.md');
    mkFile(w, 'f1', 'Pic.png');
    await trashNote(a.id);
    await trashNote(b.id);
    await call(DEL_FILE, { params: { fileId: 'f1' } });
    const res = await call(TRASH, { sub: 'u3' });
    expect(res.status).toBe(200);
    expect(res.json.notes.map((n: { id: string }) => n.id).sort()).toEqual([a.id, b.id].sort());
    const na = res.json.notes.find((n: { id: string }) => n.id === a.id);
    expect(na).toMatchObject({
      path: 'a.md',
      title: 'a',
      tags: ['x'],
      version: 1,
      deletedBy: 'u1',
    });
    expect(Date.parse(na.expiresAt) - Date.parse(na.deletedAt)).toBe(30 * DAY);
    expect(na.expiresAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(res.json.files).toMatchObject([{ id: 'f1', name: 'Pic.png' }]);
  });

  it('hides items past their expiry that TTL has not removed yet', async () => {
    const a = await mkNote('a.md');
    await trashNote(a.id);
    const t = w.table.get('VAULT#v1', `TRASH#NOTE#${a.id}`);
    w.table.put({ ...t, expiresAt: Math.floor(Date.now() / 1000) - 10 });
    expect((await call(TRASH)).json.notes).toEqual([]);
    const r = await call(RESTORE_NOTE, { params: { noteId: a.id } });
    expect(r.status).toBe(404);
    expect(r.json.error).toBe('trash_not_found');
  });

  it('non-member 403', async () => {
    expect((await call(TRASH, { sub: 'zz' })).status).toBe(403);
  });
});

describe('restore', () => {
  it('note: back at its path, index rebuilt from the body, search reindexed', async () => {
    const n = await mkNote('a/Foo.md', 'x #tag [[Bar]]');
    await trashNote(n.id);
    await call('DELETE /api/vaults/{vaultId}/folders', { query: { path: 'a' } });
    const res = await call(RESTORE_NOTE, { params: { noteId: n.id }, sub: 'u2' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      id: n.id,
      path: 'a/Foo.md',
      title: 'Foo',
      version: 1,
      tags: ['tag'],
    });
    expect(w.table.get('VAULT#v1', `TRASH#NOTE#${n.id}`)).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'PATH#a/foo.md')).toMatchObject({ noteId: n.id });
    expect(w.table.get('VAULT#v1', 'FOLDER#a')).toMatchObject({ path: 'a' });
    expect(w.table.get('VAULT#v1', `TAG#tag#${n.id}`)).toBeDefined();
    expect(w.table.get('VAULT#v1', `LINK#${n.id}#bar`)).toBeDefined();
    expect(w.table.get('VAULT#v1', `NOTE#${n.id}`)?.expiresAt).toBeUndefined();
    expect(w.sent().at(-1)).toEqual({ vaultId: 'v1', noteId: n.id, op: 'upsert' });
    const got = await call('GET /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
    });
    expect(got.json.body).toBe('x #tag [[Bar]]');
  });

  it('note: path taken -> "<name> (restored).md", then " (restored 2).md"', async () => {
    const a = await mkNote('d/Foo.md', '1');
    await trashNote(a.id);
    await mkNote('d/Foo.md', 'taken');
    let res = await call(RESTORE_NOTE, { params: { noteId: a.id } });
    expect(res.json.path).toBe('d/Foo (restored).md');
    expect(res.json.title).toBe('Foo (restored)');

    // Case-insensitive: 'd/foo.md' is taken too.
    await expect(mkNote('d/foo.md', 'x')).rejects.toThrow(/409/);
    const c = await mkNote('d/Bar.md', 'c');
    await trashNote(c.id);
    await mkNote('d/Bar.md', 'taken');
    await mkNote('d/Bar (restored).md', 'taken too');
    res = await call(RESTORE_NOTE, { params: { noteId: c.id } });
    expect(res.json.path).toBe('d/Bar (restored 2).md');
  });

  it('file: name taken -> "Pic (restored).png"', async () => {
    mkFile(w, 'f1', 'Pic.png');
    await call(DEL_FILE, { params: { fileId: 'f1' } });
    mkFile(w, 'f2', 'pic.PNG');
    const res = await call(RESTORE_FILE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: 'f1', name: 'Pic (restored).png', status: 'ready' });
    expect(w.table.get('VAULT#v1', 'FILENAME#pic (restored).png')).toMatchObject({ fileId: 'f1' });
    expect(w.table.get('VAULT#v1', 'FILE#f1')).toMatchObject({ nameKey: 'pic (restored).png' });
    expect(w.table.get('VAULT#v1', 'TRASH#FILE#f1')).toBeUndefined();
  });

  it('viewer 403; unknown 404 trash_not_found', async () => {
    const n = await mkNote('a.md');
    await trashNote(n.id);
    expect((await call(RESTORE_NOTE, { params: { noteId: n.id }, sub: 'u3' })).status).toBe(403);
    const r = await call(RESTORE_FILE, { params: { fileId: 'nope' } });
    expect(r.status).toBe(404);
    expect(r.json.error).toBe('trash_not_found');
  });

  it('vault being deleted: 403 and nothing restored', async () => {
    const n = await mkNote('a.md');
    await trashNote(n.id);
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: 'x' });
    expect((await call(RESTORE_NOTE, { params: { noteId: n.id } })).status).toBe(403);
    expect(w.table.get('VAULT#v1', `TRASH#NOTE#${n.id}`)).toBeDefined();
    expect(w.table.get('VAULT#v1', `NOTE#${n.id}`)).toBeUndefined();
  });
});

describe('purge', () => {
  it('one note: trash item, history and every S3 version go', async () => {
    const n = await mkNote('a.md', '1');
    await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
      headers: { 'if-match': '"1"' },
      body: { body: '2' },
    });
    const keep = await mkNote('b.md', 'keep');
    await trashNote(n.id);
    const res = await call(PURGE_NOTE, { params: { noteId: n.id }, sub: 'u2' });
    expect(res.status).toBe(204);
    expect(sks().filter((s) => s.includes(n.id))).toEqual([]);
    expect(w.bucket.versions.filter((v) => v.Key.includes(n.id))).toEqual([]);
    expect(w.bucket.latest(`vaults/v1/notes/${keep.id}.md`)).toBe('keep');
    expect((await call(PURGE_NOTE, { params: { noteId: n.id } })).json.error).toBe(
      'trash_not_found',
    );
  });

  it('one file: item and object versions go', async () => {
    mkFile(w, 'f1', 'Pic.png');
    await call(DEL_FILE, { params: { fileId: 'f1' } });
    expect((await call(PURGE_FILE, { params: { fileId: 'f1' } })).status).toBe(204);
    expect(w.table.get('VAULT#v1', 'TRASH#FILE#f1')).toBeUndefined();
    expect(w.bucket.versions.filter((v) => v.Key.includes('f1'))).toEqual([]);
  });

  it('a live note cannot be purged through the trash route', async () => {
    const n = await mkNote('a.md');
    expect((await call(PURGE_NOTE, { params: { noteId: n.id } })).status).toBe(404);
    expect(w.table.get('VAULT#v1', `NOTE#${n.id}`)).toBeDefined();
  });

  it('empty trash: everything trashed goes, live items stay; viewer 403', async () => {
    const a = await mkNote('a.md');
    const b = await mkNote('b.md');
    const live = await mkNote('c.md');
    mkFile(w, 'f1', 'Pic.png');
    await trashNote(a.id);
    await trashNote(b.id);
    await call(DEL_FILE, { params: { fileId: 'f1' } });
    expect((await call(EMPTY, { sub: 'u3' })).status).toBe(403);
    expect((await call(EMPTY)).status).toBe(204);
    expect(sks().filter((s) => s.startsWith('TRASH#'))).toEqual([]);
    expect((await call(TRASH)).json).toEqual({ notes: [], files: [] });
    expect(w.table.get('VAULT#v1', `NOTE#${live.id}`)).toBeDefined();
    expect(w.bucket.latest(`vaults/v1/notes/${live.id}.md`)).toBe('');
  });
});
