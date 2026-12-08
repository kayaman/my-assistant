import { MAX_BATCH_NOTES, type Note, type Tree } from '@notes/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, type Fetcher } from '../src/api';
import { mockFetch, mockLimits } from '../src/mock/server';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('M10 client: tree with ETag', () => {
  it('sends If-None-Match and reports 304 as not modified', async () => {
    const seen: Headers[] = [];
    const fetcher: Fetcher = async (_p, init) => {
      seen.push(new Headers(init?.headers));
      return new Response(null, { status: 304 });
    };
    const api = createApi(fetcher);
    expect(await api.treeIfChanged('v', '"abc"')).toEqual({ kind: 'notModified' });
    expect(seen[0]?.get('If-None-Match')).toBe('"abc"');
  });

  it('returns the tree and its ETag on 200, and sends no If-None-Match without one', async () => {
    const tree: Tree = { folders: [], notes: [] };
    let header: string | null = 'unset';
    const api = createApi(async (_p, init) => {
      header = new Headers(init?.headers).get('If-None-Match');
      return json(200, tree, { ETag: '"e1"' });
    });
    expect(await api.treeIfChanged('v')).toEqual({ kind: 'tree', tree, etag: '"e1"' });
    expect(header).toBeNull();
  });

  it('throws ApiError on other statuses', async () => {
    const api = createApi(async () => json(403, { error: 'not_a_member' }));
    await expect(api.treeIfChanged('v')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('M10 client: notes-batch', () => {
  it('POSTs the ids and returns notes, missing and deferred', async () => {
    let sent: unknown;
    let url = '';
    const api = createApi(async (p, init) => {
      url = p;
      sent = JSON.parse(String(init?.body));
      return json(200, { notes: [], missing: ['x'], deferred: [] });
    });
    expect(await api.notesBatch('v 1', ['a', 'x'])).toEqual({
      notes: [],
      missing: ['x'],
      deferred: [],
    });
    expect(url).toBe('/api/vaults/v%201/notes-batch');
    expect(sent).toEqual({ ids: ['a', 'x'] });
  });
});

describe('M10 mock server', () => {
  const api = createApi(mockFetch, mockFetch);
  afterEach(() => {
    mockLimits.batchBytes = 4 * 1024 * 1024;
    vi.unstubAllGlobals();
  });

  it('tags the tree with an ETag, answers 304 to it, and changes it after a write', async () => {
    const v = (await api.createVault({ name: 'Etag' })).id;
    const n = await api.createNote(v, { path: 'A.md', body: 'a' });
    const first = await api.treeIfChanged(v);
    if (first.kind !== 'tree') throw new Error('expected a tree');
    expect(first.etag).toMatch(/^"[0-9a-f]+"$/);
    expect(await api.treeIfChanged(v, first.etag)).toEqual({ kind: 'notModified' });
    await api.saveNote(v, n.id, n.version, { body: 'b' });
    const next = await api.treeIfChanged(v, first.etag);
    expect(next.kind).toBe('tree');
    if (next.kind === 'tree') expect(next.etag).not.toBe(first.etag);
  });

  it('returns current notes, missing ids (unknown or trashed), deduped', async () => {
    const v = (await api.createVault({ name: 'Batch' })).id;
    const a = await api.createNote(v, { path: 'A.md', body: 'a' });
    const b = await api.createNote(v, { path: 'B.md', body: 'b' });
    await api.saveNote(v, a.id, a.version, { body: 'a2' });
    await api.deleteNote(v, b.id);
    const res = await api.notesBatch(v, [a.id, a.id, b.id, 'nope']);
    expect(res.notes.map((x: Note) => [x.id, x.version, x.body])).toEqual([[a.id, 2, 'a2']]);
    expect(res.missing.sort()).toEqual([b.id, 'nope'].sort());
    expect(res.deferred).toEqual([]);
  });

  it('rejects more than MAX_BATCH_NOTES ids', async () => {
    const v = (await api.createVault({ name: 'Too many' })).id;
    const ids = Array.from({ length: MAX_BATCH_NOTES + 1 }, (_, i) => `n${i}`);
    await expect(api.notesBatch(v, ids)).rejects.toMatchObject({
      status: 400,
      code: 'invalid_body',
    });
  });

  it('defers what exceeds the byte budget, in request order, but always returns one note', async () => {
    const v = (await api.createVault({ name: 'Budget' })).id;
    const big = 'x'.repeat(2000);
    const ids: string[] = [];
    for (const p of ['A.md', 'B.md', 'C.md']) {
      ids.push((await api.createNote(v, { path: p, body: big })).id);
    }
    mockLimits.batchBytes = 100;
    const res = await api.notesBatch(v, ids);
    expect(res.notes.map((x) => x.id)).toEqual([ids[0]]);
    expect(res.deferred).toEqual([ids[1], ids[2]]);
  });

  it('fails like a dropped connection while the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await expect(mockFetch('/api/me')).rejects.toBeInstanceOf(TypeError);
  });
});
