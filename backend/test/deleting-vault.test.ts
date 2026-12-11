/**
 * A vault whose owner deleted their account is marked `deleting` and purged asynchronously.
 * A member who still has it open (and whose request got past the role check just before their
 * membership was removed) must not write anything back into it.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
const { handler } = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let table: FakeTable;

async function call(routeKey: string, body?: unknown, headers: Record<string, string> = {}) {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', noteId: 'n1' },
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims: { sub: 'u2', username: 'g_2' }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
}

function seed(deleting: boolean) {
  table.put({
    PK: 'VAULT#v1',
    SK: 'META',
    id: 'v1',
    name: 'V',
    ownerId: 'u1',
    ...(deleting ? { deleting: '2026-12-08T00:00:00.000Z' } : {}),
  });
  // u2 is the owner here so every route (incl. owner-only invites) passes the role check.
  table.put({ PK: 'VAULT#v1', SK: 'MEMBER#u2', role: 'owner', userId: 'u2', vaultId: 'v1' });
  table.put({
    PK: 'VAULT#v1',
    SK: 'NOTE#n1',
    type: 'Note',
    id: 'n1',
    path: 'a.md',
    pathKey: 'a.md',
    title: 'a',
    tags: [],
    linkTargets: [],
    version: 1,
    updatedAt: 'x',
    updatedBy: 'u1',
    s3VersionId: 'sv1',
  });
  table.put({ PK: 'VAULT#v1', SK: 'PATH#a.md', noteId: 'n1' });
  table.put({ PK: 'VAULT#v1', SK: 'NOTEVER#n1#00000001', version: 1, s3VersionId: 'sv1' });
}

const snapshot = () => JSON.stringify(table.all());

beforeEach(() => {
  ddb.reset();
  s3.reset();
  table = fakeTable(ddb);
  s3.on(PutObjectCommand).resolves({ VersionId: 'sv-new' });
  s3.on(DeleteObjectCommand).resolves({});
  s3.on(GetObjectCommand).resolves({ Body: { transformToString: async () => 'old' } } as never);
});

const dropped = () =>
  s3.commandCalls(DeleteObjectCommand).map((c) => [c.args[0].input.Key, c.args[0].input.VersionId]);

describe('writes into a deleting vault are refused', () => {
  beforeEach(() => seed(true));

  it('create note: 403, nothing written, the uploaded body version is dropped', async () => {
    const before = snapshot();
    const res = await call('POST /api/vaults/{vaultId}/notes', { path: 'b/new.md', body: 'x' });
    expect(res).toEqual({ status: 403, json: { error: 'forbidden' } });
    expect(snapshot()).toBe(before);
    expect(dropped()).toHaveLength(1);
    expect(dropped()[0]![1]).toBe('sv-new');
  });

  it('save note: 403, unchanged, the uploaded body version is dropped', async () => {
    const before = snapshot();
    const res = await call(
      'PUT /api/vaults/{vaultId}/notes/{noteId}',
      { body: 'new' },
      { 'if-match': '"1"' },
    );
    expect(res).toEqual({ status: 403, json: { error: 'forbidden' } });
    expect(snapshot()).toBe(before);
    expect(dropped()).toEqual([['vaults/v1/notes/n1.md', 'sv-new']]);
  });

  it('restore: 403', async () => {
    const res = await call(
      'POST /api/vaults/{vaultId}/notes/{noteId}/restore',
      { version: 1 },
      { 'if-match': '"1"' },
    );
    expect(res.status).toBe(403);
  });

  it('create folder: 403, no folder items', async () => {
    const res = await call('POST /api/vaults/{vaultId}/folders', { path: 'x/y' });
    expect(res.status).toBe(403);
    expect(table.all().filter((i) => String(i.SK).startsWith('FOLDER#'))).toEqual([]);
  });

  it('create file: 403, no file items', async () => {
    table.put({ PK: 'VAULT#v1', SK: 'FOLDER#files', path: 'Files' });
    const res = await call('POST /api/vaults/{vaultId}/files', {
      folder: 'Files',
      name: 'a.png',
      size: 10,
      contentType: 'image/png',
    });
    expect(res.status).toBe(403);
    expect(table.all().filter((i) => /^FILE/.test(String(i.SK)))).toEqual([]);
  });

  it('invite: 404, no invite items', async () => {
    const res = await call('POST /api/vaults/{vaultId}/members', {
      email: 'new@x.com',
      role: 'viewer',
    });
    expect(res.status).toBe(404);
    expect(table.all().filter((i) => String(i.PK).startsWith('INVITE#'))).toEqual([]);
    expect(table.all().filter((i) => String(i.SK).startsWith('INVITE#'))).toEqual([]);
  });
});

describe('the same writes into a live vault still work', () => {
  beforeEach(() => seed(false));

  it('create note: 201', async () => {
    const res = await call('POST /api/vaults/{vaultId}/notes', { path: 'b/new.md', body: 'x' });
    expect(res.status).toBe(201);
    expect(dropped()).toEqual([]);
  });

  it('save note: 200', async () => {
    const res = await call(
      'PUT /api/vaults/{vaultId}/notes/{noteId}',
      { body: 'new' },
      { 'if-match': '"1"' },
    );
    expect(res.status).toBe(200);
  });

  it('create folder: 201', async () => {
    expect((await call('POST /api/vaults/{vaultId}/folders', { path: 'x/y' })).status).toBe(201);
  });
});
