import { createHash } from 'node:crypto';
import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { BATCH_RESPONSE_BYTES, MAX_BATCH_NOTES } from '@notes/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, ddbMock, mkNote, type World, world } from './harness';

let w: World;
beforeEach(() => {
  w = world();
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

const BATCH = 'POST /api/vaults/{vaultId}/notes-batch';
const batch = (ids: unknown, sub = 'u1') => call(BATCH, { body: { ids }, sub });

/** A Note item + its body written straight into the fakes (fast, any size, any vault). */
function rawNote(id: string, body: string, v = 'v1') {
  const s3VersionId = w.bucket.put(`vaults/${v}/notes/${id}.md`, body);
  w.table.put({
    PK: `VAULT#${v}`,
    SK: `NOTE#${id}`,
    type: 'Note',
    id,
    path: `${id}.md`,
    pathKey: `${id}.md`,
    title: id,
    tags: [],
    linkTargets: [],
    version: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    updatedBy: 'u1',
    s3VersionId,
  });
}

describe('M10: POST notes-batch', () => {
  it('returns notes in request order, same shape as GET note, for a viewer', async () => {
    const a = await mkNote('a.md', 'alpha #t');
    const b = await mkNote('b.md', 'beta');
    const res = await batch([b.id, a.id], 'u3');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json.missing).toEqual([]);
    expect(res.json.deferred).toEqual([]);
    const one = await call('GET /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: a.id },
    });
    expect(res.json.notes.map((n: { id: string }) => n.id)).toEqual([b.id, a.id]);
    expect(res.json.notes[1]).toEqual(one.json);
    expect(res.json.notes[0].body).toBe('beta');
    const gets = ddbMock.commandCalls(BatchGetCommand);
    expect(gets).toHaveLength(1);
    expect(gets[0]?.args[0].input.RequestItems?.T?.ConsistentRead).toBe(true);
  });

  it('reads the body pinned to the current version and includes publicToken', async () => {
    const n = await mkNote('a.md', 'v1 body');
    await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
      headers: { 'if-match': `"${n.version}"` },
      body: { body: 'v2 body' },
    });
    const pub = await call('POST /api/vaults/{vaultId}/notes/{noteId}/publish', {
      params: { noteId: n.id },
    });
    expect(pub.status).toBe(200);
    // A later S3 write that no Note item points at must not leak into the response.
    w.bucket.put(`vaults/v1/notes/${n.id}.md`, 'stray');
    const res = await batch([n.id]);
    expect(res.json.notes[0]).toMatchObject({ id: n.id, version: 2, body: 'v2 body' });
    expect(typeof res.json.notes[0].publicToken).toBe('string');
  });

  it('puts unknown, trashed and other-vault ids in missing; dedupes', async () => {
    const a = await mkNote('a.md', 'a');
    const t = await mkNote('t.md', 't');
    expect(
      (await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: t.id } }))
        .status,
    ).toBe(204);
    rawNote('elsewhere', 'x', 'v2');
    const res = await batch(['nope', a.id, t.id, a.id, 'elsewhere', 'nope', 'x'.repeat(500)]);
    expect(res.status).toBe(200);
    expect(res.json.notes.map((n: { id: string }) => n.id)).toEqual([a.id]);
    expect(res.json.missing).toEqual(['nope', t.id, 'elsewhere', 'x'.repeat(500)]);
    expect(res.json.deferred).toEqual([]);
  });

  it('accepts MAX_BATCH_NOTES distinct ids (and duplicates beyond that)', async () => {
    const ids = Array.from({ length: MAX_BATCH_NOTES }, (_, i) => `n${i}`);
    for (const id of ids.slice(0, 20)) rawNote(id, id);
    const res = await batch([...ids, ...ids]);
    expect(res.status).toBe(200);
    expect(res.json.notes).toHaveLength(20);
    expect(res.json.missing).toHaveLength(MAX_BATCH_NOTES - 20);
    expect(res.json.notes.map((n: { body: string }) => n.body)).toEqual(ids.slice(0, 20));
  });

  it('rejects a bad body with 400 invalid_body', async () => {
    const tooMany = Array.from({ length: MAX_BATCH_NOTES + 1 }, (_, i) => `n${i}`);
    for (const ids of [undefined, 'a', [], [1], ['a', null], { 0: 'a' }, tooMany]) {
      const res = await batch(ids);
      expect(res.status, JSON.stringify(ids)).toBe(400);
      expect(res.json.error).toBe('invalid_body');
    }
    expect((await call(BATCH, {})).status).toBe(400);
  });

  it('requires membership', async () => {
    const a = await mkNote('a.md', 'a');
    const res = await batch([a.id], 'stranger');
    expect(res.status).toBe(403);
  });

  it('defers the rest, in request order, once the response would exceed the budget', async () => {
    const big = 'x'.repeat(900_000);
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const id of ids) rawNote(id, big);
    const res = await call(BATCH, { body: { ids: ['a', 'nope', 'b', 'c', 'd', 'e', 'f'] } });
    expect(res.status).toBe(200);
    expect(res.json.notes.map((n: { id: string }) => n.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(res.json.missing).toEqual(['nope']);
    expect(res.json.deferred).toEqual(['e', 'f']);
    expect(Buffer.byteLength(JSON.stringify(res.json))).toBeLessThanOrEqual(BATCH_RESPONSE_BYTES);
  });

  it('budgets the Lambda payload, where the JSON body is escaped once more', async () => {
    // Quotes and backslashes double when the body string is serialized into the Lambda
    // response: 900k of them are ~1.8 MB of JSON but ~3.6 MB of payload each.
    const nasty = '"\\'.repeat(450_000);
    for (const id of ['a', 'b', 'c']) rawNote(id, nasty);
    const res = await batch(['a', 'b', 'c']);
    expect(res.status).toBe(200);
    expect(res.json.notes.map((n: { id: string }) => n.id)).toEqual(['a']);
    expect(res.json.deferred).toEqual(['b', 'c']);
    const payload = JSON.stringify({
      statusCode: res.status,
      headers: res.headers,
      body: JSON.stringify(res.json),
    });
    expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(BATCH_RESPONSE_BYTES);
  });

  it('fits several escape-heavy notes while the payload stays in budget', async () => {
    const nasty = '"'.repeat(300_000);
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) rawNote(id, nasty);
    const res = await batch(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    const payload = JSON.stringify({
      statusCode: res.status,
      headers: res.headers,
      body: JSON.stringify(res.json),
    });
    expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(BATCH_RESPONSE_BYTES);
    expect(res.json.notes.length).toBeGreaterThan(1);
    expect(res.json.notes.length + res.json.deferred.length).toBe(8);
  });

  it('always returns the first existing note, even when it alone exceeds the budget', async () => {
    rawNote('huge', 'y'.repeat(BATCH_RESPONSE_BYTES + 10));
    rawNote('small', 'z');
    const res = await batch(['nope', 'huge', 'small']);
    expect(res.status).toBe(200);
    expect(res.json.notes.map((n: { id: string }) => n.id)).toEqual(['huge']);
    expect(res.json.missing).toEqual(['nope']);
    expect(res.json.deferred).toEqual(['small']);
  });
});
