import { describe, expect, it } from 'vitest';
import { createApi } from '../src/api';
import { mockFetch } from '../src/mock/server';

const api = createApi(mockFetch);

describe('mock folder delete', () => {
  it('treats a folder as busy when a note uses a different casing of its path', async () => {
    await api.createFolder('empty', { path: 'Projects' });
    await api.createNote('empty', { path: 'projects/x.md', body: '' });
    await expect(api.deleteFolder('empty', 'Projects')).rejects.toMatchObject({
      status: 409,
      code: 'folder_not_empty',
    });
  });

  it('deletes an empty folder whatever casing the request uses', async () => {
    await api.createFolder('empty', { path: 'Inbox' });
    await api.deleteFolder('empty', 'inbox');
    const tree = await api.tree('empty');
    expect(tree.folders.map((f) => f.toLowerCase())).not.toContain('inbox');
  });
});

describe('mock note delete', () => {
  it('honours If-Match: a stale version gets 409 with the current note, a fresh one deletes', async () => {
    const created = await api.createNote('empty', { path: 'Delete me.md', body: 'v1' });
    const saved = await api.saveNote('empty', created.id, created.version, { body: 'v2' });
    if (saved.kind !== 'saved') throw new Error('save failed');

    const stale = await api.deleteNote('empty', created.id, created.version);
    expect(stale).toMatchObject({
      kind: 'conflict',
      conflict: { error: 'version_conflict', current: { id: created.id, body: 'v2' } },
    });
    expect((await api.getNote('empty', created.id)).body).toBe('v2');

    expect(await api.deleteNote('empty', created.id, saved.meta.version)).toEqual({
      kind: 'deleted',
    });
    await expect(api.getNote('empty', created.id)).rejects.toMatchObject({ status: 404 });
  });

  it('deletes without If-Match (delete anyway)', async () => {
    const created = await api.createNote('empty', { path: 'Delete anyway.md', body: '' });
    expect(await api.deleteNote('empty', created.id)).toEqual({ kind: 'deleted' });
  });
});
