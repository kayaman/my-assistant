import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkNote, world } from './harness';

beforeEach(() => {
  world();
});

const TREE = 'GET /api/vaults/{vaultId}/tree';

describe('M10: GET tree ETag / If-None-Match', () => {
  it('sends a strong quoted ETag that hashes the exact body', async () => {
    await mkNote('a.md', 'x');
    const res = await call(TREE, { sub: 'u3' });
    expect(res.status).toBe(200);
    expect(res.headers.etag).toMatch(/^"[0-9a-f]{32}"$/);
    const hash = createHash('sha256').update(JSON.stringify(res.json)).digest('hex').slice(0, 32);
    expect(res.headers.etag).toBe(`"${hash}"`);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is stable while nothing changes and changes when the tree does', async () => {
    const n = await mkNote('a.md', 'x');
    const a = (await call(TREE)).headers.etag;
    expect((await call(TREE)).headers.etag).toBe(a);
    await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
      headers: { 'if-match': `"${n.version}"` },
      body: { body: 'y' },
    });
    expect((await call(TREE)).headers.etag).not.toBe(a);
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    await mkNote('a.md');
    const etag = (await call(TREE)).headers.etag as string;
    const res = await call(TREE, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.json).toBeUndefined();
    expect(res.headers.etag).toBe(etag);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toBeUndefined();
  });

  it('matches within a list, weak-prefixed tags, any header case and *', async () => {
    const etag = (await call(TREE)).headers.etag as string;
    for (const h of [`"nope", ${etag}`, `W/${etag}`, `"a",W/${etag} , "b"`, '*']) {
      expect((await call(TREE, { headers: { 'If-None-Match': h } })).status, h).toBe(304);
    }
  });

  it('answers 200 with the body when the tag does not match', async () => {
    await mkNote('a.md');
    const etag = (await call(TREE)).headers.etag as string;
    for (const h of ['"other"', etag.slice(1, -1), '', 'W/"x", "y"']) {
      const res = await call(TREE, { headers: { 'if-none-match': h } });
      expect(res.status, h).toBe(200);
      expect(res.json.notes).toHaveLength(1);
    }
  });

  it('still requires membership', async () => {
    const res = await call(TREE, { sub: 'stranger', headers: { 'if-none-match': '*' } });
    expect(res.status).toBe(403);
  });
});
