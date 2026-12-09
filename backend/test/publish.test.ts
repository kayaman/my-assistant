import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkFile, mkFileIn, mkNote, type World, world } from './harness';

const { handler: publicHandler } = await import('../src/handlers/public');

let w: World;
beforeEach(() => {
  w = world();
});

const PUBLISH = 'POST /api/vaults/{vaultId}/notes/{noteId}/publish';
const UNPUBLISH = 'DELETE /api/vaults/{vaultId}/notes/{noteId}/publish';

async function pub(routeKey: string, params: Record<string, string>) {
  const event = {
    routeKey,
    rawPath: '/x',
    pathParameters: params,
    headers: {},
    isBase64Encoded: false,
    requestContext: {},
  } as unknown as APIGatewayProxyEventV2;
  const res = (await publicHandler(event)) as {
    statusCode: number;
    headers?: Record<string, string>;
    body?: string;
  };
  return {
    status: res.statusCode,
    headers: res.headers ?? {},
    json: res.body ? JSON.parse(res.body) : undefined,
  };
}
const getPublic = (token: string) => pub('GET /api/public/{token}', { token });
const getPublicFile = (token: string, name: string) =>
  pub('GET /api/public/{token}/files/{name}', { token, name });

async function publish(id: string, sub = 'u1') {
  return call(PUBLISH, { params: { noteId: id }, sub });
}

describe('publish / unpublish', () => {
  it('POST: 128-bit base64url token, url from PUBLIC_BASE_URL, GSI1 set; idempotent', async () => {
    const n = await mkNote('a/Foo.md', 'hello');
    const res = await publish(n.id, 'u2');
    expect(res.status).toBe(200);
    expect(res.json.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.json.url).toBe(`https://notes.example/p/${res.json.token}`);
    const item = w.table.get('VAULT#v1', `NOTE#${n.id}`);
    expect(item).toMatchObject({
      publicToken: res.json.token,
      GSI1PK: `PUBLIC#${res.json.token}`,
      GSI1SK: 'NOTE',
    });
    const again = await publish(n.id);
    expect(again.json).toEqual(res.json);
  });

  it('NoteMeta.publicToken is returned to members; saves keep the link', async () => {
    const n = await mkNote('a.md', 'x');
    const { token } = (await publish(n.id)).json;
    const got = await call('GET /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
      sub: 'u3',
    });
    expect(got.json.publicToken).toBe(token);
    const saved = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: n.id },
      headers: { 'if-match': '"1"' },
      body: { body: 'y', path: 'b.md' },
    });
    expect(saved.json.publicToken).toBe(token);
    const tree = await call('GET /api/vaults/{vaultId}/tree');
    expect(tree.json.notes[0].publicToken).toBe(token);
    expect((await getPublic(token)).json).toMatchObject({ title: 'b', body: 'y' });
  });

  it('DELETE: removes the token and the GSI entry; idempotent 204', async () => {
    const n = await mkNote('a.md', 'x');
    const { token } = (await publish(n.id)).json;
    expect((await call(UNPUBLISH, { params: { noteId: n.id } })).status).toBe(204);
    const item = w.table.get('VAULT#v1', `NOTE#${n.id}`);
    expect(item?.publicToken).toBeUndefined();
    expect(item?.GSI1PK).toBeUndefined();
    expect((await call(UNPUBLISH, { params: { noteId: n.id } })).status).toBe(204);
    expect((await getPublic(token)).status).toBe(404);
    // A new publish mints a new token.
    const again = await publish(n.id);
    expect(again.json.token).not.toBe(token);
  });

  it('viewer 403, unknown note 404, vault being deleted 403', async () => {
    const n = await mkNote('a.md');
    expect((await publish(n.id, 'u3')).status).toBe(403);
    expect((await call(UNPUBLISH, { params: { noteId: n.id }, sub: 'u3' })).status).toBe(403);
    expect((await publish('nope')).status).toBe(404);
    expect((await call(UNPUBLISH, { params: { noteId: 'nope' } })).status).toBe(404);
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: 'x' });
    expect((await publish(n.id)).status).toBe(403);
  });
});

describe('GET /api/public/{token}', () => {
  it('serves title, body (pinned version) and updatedAt; noindex, no-store; no ids leak', async () => {
    const n = await mkNote('a/Doc.md', 'public body');
    const { token } = (await publish(n.id)).json;
    // A stray newer S3 version (a save that did not commit) must not be served.
    w.bucket.put(`vaults/v1/notes/${n.id}.md`, 'uncommitted');
    const res = await getPublic(token);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      title: 'Doc',
      body: 'public body',
      updatedAt: w.table.get('VAULT#v1', `NOTE#${n.id}`)?.updatedAt,
    });
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['cache-control']).toBe('no-store');
    const raw = JSON.stringify(res.json);
    for (const secret of ['v1', n.id, 'u1']) expect(raw).not.toContain(secret);
  });

  it('404 not_found for unknown, malformed, trashed or deleting-vault tokens', async () => {
    const n = await mkNote('a.md', 'x');
    const { token } = (await publish(n.id)).json;
    for (const t of ['A'.repeat(22), 'short', '../../etc', '']) {
      const r = await getPublic(t);
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: 'not_found' });
      expect(r.headers['x-robots-tag']).toBe('noindex');
    }
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: 'x' });
    expect((await getPublic(token)).status).toBe(404);
    w.table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'V', ownerId: 'u1' });
    expect((await getPublic(token)).status).toBe(200);
    await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: n.id } });
    expect((await getPublic(token)).status).toBe(404);
  });

  it('a stale GSI entry whose note no longer carries the token is 404', async () => {
    const n = await mkNote('a.md', 'x');
    const { token } = (await publish(n.id)).json;
    // GSI is eventually consistent: simulate an index row that outlived an unpublish.
    w.table.put({ PK: 'VAULT#v1', SK: 'GHOST', GSI1PK: `PUBLIC#${token}`, GSI1SK: 'NOTE' });
    await call(UNPUBLISH, { params: { noteId: n.id } });
    w.table.put({
      PK: 'VAULT#v1',
      SK: `X#${n.id}`,
      GSI1PK: `PUBLIC#${token}`,
      GSI1SK: 'NOTE',
      id: n.id,
    });
    expect((await getPublic(token)).status).toBe(404);
  });
});

describe('GET /api/public/{token}/files/{name}', () => {
  it('302 to a 300 s presigned GET when the body embeds the file (case-insensitive)', async () => {
    mkFile(w, 'f1', 'Diagram.png');
    const n = await mkNote('a.md', 'look ![[diagram.PNG|200]]');
    const { token } = (await publish(n.id)).json;
    const res = await getPublicFile(token, 'Diagram.png');
    expect(res.status).toBe(302);
    const url = new URL(res.headers.location ?? '');
    expect(url.pathname).toContain('vaults/v1/files/f1');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-disposition')).toBe(
      "inline; filename*=UTF-8''Diagram.png",
    );
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('percent-encoded names are decoded', async () => {
    mkFile(w, 'f1', 'My Pic.png');
    const n = await mkNote('a.md', '![[My Pic.png]]');
    const { token } = (await publish(n.id)).json;
    expect((await getPublicFile(token, 'My%20Pic.png')).status).toBe(302);
  });

  it('active types are served as attachments with a neutral type', async () => {
    mkFile(w, 'f1', 'x.svg', 'image/svg+xml');
    const n = await mkNote('a.md', '![[x.svg]]');
    const { token } = (await publish(n.id)).json;
    const res = await getPublicFile(token, 'x.svg');
    const url = new URL(res.headers.location ?? '');
    expect(url.searchParams.get('response-content-disposition')).toMatch(/^attachment;/);
    expect(url.searchParams.get('response-content-type')).toBe('application/octet-stream');
  });

  it('404 when not embedded (plain link, code, other note), unknown, trashed or pending', async () => {
    mkFile(w, 'f1', 'a.png');
    mkFile(w, 'f2', 'b.png');
    mkFile(w, 'f3', 'c.png');
    mkFile(w, 'f4', 'd.png');
    w.table.put({ ...w.table.get('VAULT#v1', 'FILE#f4'), status: 'pending' });
    await mkNote('other.md', '![[b.png]]');
    const n = await mkNote(
      'a.md',
      '[[a.png]] `![[b.png]]`\n```\n![[b.png]]\n```\n![[c.png]] ![[d.png]] ![[zz.png]]',
    );
    const { token } = (await publish(n.id)).json;
    await call('DELETE /api/vaults/{vaultId}/files/{fileId}', { params: { fileId: 'f3' } });
    for (const name of ['a.png', 'b.png', 'c.png', 'd.png', 'zz.png']) {
      const r = await getPublicFile(token, name);
      expect(r.status, name).toBe(404);
      expect(r.json).toEqual({ error: 'not_found' });
    }
    expect((await getPublicFile('B'.repeat(22), 'a.png')).status).toBe(404);
  });

  it('M11b: resolves the embed from the note folder (resolveEmbed), path embeds too', async () => {
    mkFile(w, 'root', 'photo.jpg');
    mkFileIn(w, 'trip', 'Trip', 'photo.jpg');
    mkFileIn(w, 'work', 'Work', 'photo.jpg');
    const n = await mkNote('Trip/Day 1/a.md', '![[photo.jpg]] ![[work/PHOTO.jpg]]');
    const { token } = (await publish(n.id)).json;
    const near = await getPublicFile(token, 'photo.jpg');
    expect(new URL(near.headers.location ?? '').pathname).toContain('vaults/v1/files/trip');
    const path = await getPublicFile(token, 'Work%2Fphoto.jpg');
    expect(new URL(path.headers.location ?? '').pathname).toContain('vaults/v1/files/work');
    // Embedded by name only: a path request for another copy is not embedded.
    expect((await getPublicFile(token, 'Trip%2Fphoto.jpg')).status).toBe(404);
  });

  it('unknown route: 404 not_found', async () => {
    const r = await pub('GET /api/public/x/y', {});
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: 'not_found' });
  });
});
