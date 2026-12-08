import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  NotFound,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { MAX_FILE_BYTES } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
// Presigning needs a region and credentials, never a network call.
process.env.AWS_REGION = 'us-east-1';
process.env.AWS_ACCESS_KEY_ID = 'AKIDTEST';
process.env.AWS_SECRET_ACCESS_KEY = 'secret';
const { handler } = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);

type Opts = {
  params?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string>;
  sub?: string;
};

async function call(routeKey: string, o: Opts = {}) {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', ...o.params },
    queryStringParameters: o.query,
    headers: {},
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: { jwt: { claims: { sub: o.sub ?? 'u1', username: 'google_1' }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
}

const role = (r: string | null, sub = 'u1') =>
  ddb
    .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: `MEMBER#${sub}` } })
    .resolves(r ? { Item: { PK: 'VAULT#v1', SK: `MEMBER#${sub}`, role: r } } : {});

const fileItem = (over: Record<string, unknown> = {}) => ({
  PK: 'VAULT#v1',
  SK: 'FILE#f1',
  type: 'File',
  id: 'f1',
  name: 'Diagram.png',
  nameKey: 'diagram.png',
  size: 1234,
  contentType: 'image/png',
  status: 'ready',
  createdAt: '2026-12-07T00:00:00.000Z',
  createdBy: 'u1',
  ...over,
});

const withFile = (item: Record<string, unknown> | null, id = 'f1') =>
  ddb
    .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: `FILE#${id}` } })
    .resolves(item ? { Item: item } : {});

const cancelled = (codes: string[]) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  });

const CREATE = 'POST /api/vaults/{vaultId}/files';
const COMPLETE = 'POST /api/vaults/{vaultId}/files/{fileId}/complete';
const LIST = 'GET /api/vaults/{vaultId}/files';
const URL_ = 'GET /api/vaults/{vaultId}/files/{fileId}/url';
const DELETE = 'DELETE /api/vaults/{vaultId}/files/{fileId}';

beforeEach(() => {
  ddb.reset();
  s3.reset();
});

describe('POST files (create)', () => {
  it('stores meta + name lock in one transaction and returns a presigned POST with the size condition', async () => {
    role('editor');
    ddb.on(TransactWriteCommand).resolves({});
    const res = await call(CREATE, {
      body: { name: 'Diagram.png', size: 1234, contentType: 'image/png' },
    });
    expect(res.status).toBe(201);
    const { file, upload } = res.json;
    expect(file).toMatchObject({
      name: 'Diagram.png',
      size: 1234,
      contentType: 'image/png',
      status: 'pending',
      createdBy: 'u1',
    });
    expect(upload.url).toContain('B');
    expect(upload.fields.key).toBe(`vaults/v1/files/${file.id}`);
    expect(upload.fields['Content-Type']).toBe('image/png');

    const policy = JSON.parse(Buffer.from(upload.fields.Policy, 'base64').toString('utf8'));
    expect(policy.conditions).toEqual(
      expect.arrayContaining([
        ['content-length-range', 1, MAX_FILE_BYTES],
        { key: `vaults/v1/files/${file.id}` },
        ['eq', '$Content-Type', 'image/png'],
      ]),
    );
    const ttl = (Date.parse(policy.expiration) - Date.now()) / 1000;
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);

    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(3);
    expect(items[2]!.ConditionCheck).toMatchObject({
      Key: { PK: 'VAULT#v1', SK: 'META' },
      ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deleting)',
    });
    expect(items[0]!.Put).toMatchObject({
      Item: { PK: 'VAULT#v1', SK: 'FILENAME#diagram.png', fileId: file.id },
      ConditionExpression: 'attribute_not_exists(PK)',
    });
    expect(items[1]!.Put).toMatchObject({
      Item: { PK: 'VAULT#v1', SK: `FILE#${file.id}`, status: 'pending' },
    });
  });

  it('413 when the declared size is over MAX_FILE_BYTES', async () => {
    role('editor');
    const res = await call(CREATE, {
      body: { name: 'big.bin', size: MAX_FILE_BYTES + 1, contentType: 'application/zip' },
    });
    expect(res.status).toBe(413);
    expect(res.json).toEqual({ error: 'too_large' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('409 path_taken when the name exists (case-insensitive lock)', async () => {
    role('editor');
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None']));
    const res = await call(CREATE, {
      body: { name: 'diagram.PNG', size: 10, contentType: 'image/png' },
    });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'path_taken' });
  });

  it.each([['a/b.png'], ['a\\b.png'], [''], ['   '], ['bad\u0007name'], ['x'.repeat(201)], [42]])(
    '400 invalid_name for %j',
    async (name) => {
      role('editor');
      const res = await call(CREATE, { body: { name, size: 10, contentType: 'image/png' } });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'invalid_name' });
    },
  );

  it('400 for a zero size or a malformed content type', async () => {
    role('editor');
    expect(
      (await call(CREATE, { body: { name: 'a.png', size: 0, contentType: 'image/png' } })).status,
    ).toBe(400);
    expect(
      (await call(CREATE, { body: { name: 'a.png', size: 5, contentType: 'not a type' } })).status,
    ).toBe(400);
  });

  it('viewer cannot create (403)', async () => {
    role('viewer');
    const res = await call(CREATE, { body: { name: 'a.png', size: 5, contentType: 'image/png' } });
    expect(res.status).toBe(403);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});

describe('POST complete', () => {
  it('HeadObject ok -> status ready with the real size', async () => {
    role('editor');
    withFile(fileItem({ status: 'pending', size: 999 }));
    s3.on(HeadObjectCommand).resolves({ ContentLength: 1000 });
    ddb.on(UpdateCommand).resolves({});
    const res = await call(COMPLETE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: 'f1', status: 'ready', size: 1000 });
    expect(s3.commandCalls(HeadObjectCommand)[0]!.args[0].input).toEqual({
      Bucket: 'B',
      Key: 'vaults/v1/files/f1',
    });
    const upd = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(upd.ExpressionAttributeValues).toMatchObject({ ':ready': 'ready', ':size': 1000 });
  });

  it('409 upload_missing when the object is absent', async () => {
    role('editor');
    withFile(fileItem({ status: 'pending' }));
    s3.on(HeadObjectCommand).rejects(new NotFound({ message: 'nope', $metadata: {} }));
    const res = await call(COMPLETE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'upload_missing' });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('413 and the object is deleted when it is larger than allowed', async () => {
    role('editor');
    withFile(fileItem({ status: 'pending' }));
    s3.on(HeadObjectCommand).resolves({ ContentLength: MAX_FILE_BYTES + 1 });
    s3.on(ListObjectVersionsCommand).resolves({
      Versions: [{ Key: 'vaults/v1/files/f1', VersionId: 'a' }],
    });
    s3.on(DeleteObjectCommand).resolves({});
    const res = await call(COMPLETE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(413);
    expect(res.json).toEqual({ error: 'too_large' });
    expect(s3.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input)).toEqual([
      { Bucket: 'B', Key: 'vaults/v1/files/f1', VersionId: 'a' },
    ]);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('404 for an unknown file', async () => {
    role('editor');
    withFile(null);
    const res = await call(COMPLETE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(404);
  });
});

describe('GET files (list)', () => {
  it('viewer lists FileMeta without key attributes', async () => {
    role('viewer');
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'FILE#' } })
      .resolves({ Items: [fileItem()] });
    const res = await call(LIST);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      files: [
        {
          id: 'f1',
          name: 'Diagram.png',
          size: 1234,
          contentType: 'image/png',
          status: 'ready',
          createdAt: '2026-12-07T00:00:00.000Z',
          createdBy: 'u1',
        },
      ],
    });
  });
});

describe('GET url', () => {
  const qs = (url: string) => new URL(url).searchParams;

  it('images are inline, 300 s, with the stored content type', async () => {
    role('viewer');
    withFile(fileItem());
    const res = await call(URL_, { params: { fileId: 'f1' } });
    expect(res.status).toBe(200);
    const p = qs(res.json.url);
    expect(res.json.url).toContain('vaults/v1/files/f1');
    expect(p.get('X-Amz-Expires')).toBe('300');
    expect(p.get('response-content-disposition')).toBe("inline; filename*=UTF-8''Diagram.png");
    expect(p.get('response-content-type')).toBe('image/png');
    const ttl = (Date.parse(res.json.expiresAt) - Date.now()) / 1000;
    expect(ttl).toBeGreaterThan(290);
    expect(ttl).toBeLessThanOrEqual(300);
  });

  it('?download=1 forces attachment with an RFC 5987 filename', async () => {
    role('viewer');
    withFile(fileItem({ name: 'Résumé (final).pdf', contentType: 'application/pdf' }));
    const res = await call(URL_, { params: { fileId: 'f1' }, query: { download: '1' } });
    expect(qs(res.json.url).get('response-content-disposition')).toBe(
      "attachment; filename*=UTF-8''R%C3%A9sum%C3%A9%20%28final%29.pdf",
    );
  });

  it('other types are attachments with the stored type', async () => {
    role('viewer');
    withFile(fileItem({ name: 'a.zip', contentType: 'application/zip' }));
    const p = qs((await call(URL_, { params: { fileId: 'f1' } })).json.url);
    expect(p.get('response-content-disposition')).toMatch(/^attachment;/);
    expect(p.get('response-content-type')).toBe('application/zip');
  });

  it.each(['image/svg+xml', 'text/html', 'application/xhtml+xml'])(
    '%s is never inline: attachment + application/octet-stream',
    async (contentType) => {
      role('viewer');
      withFile(fileItem({ name: 'x', contentType }));
      const p = qs((await call(URL_, { params: { fileId: 'f1' } })).json.url);
      expect(p.get('response-content-disposition')).toMatch(/^attachment;/);
      expect(p.get('response-content-type')).toBe('application/octet-stream');
    },
  );

  it('409 upload_missing while the file is still pending', async () => {
    role('viewer');
    withFile(fileItem({ status: 'pending' }));
    const res = await call(URL_, { params: { fileId: 'f1' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'upload_missing' });
  });

  it('non-member gets 403', async () => {
    role(null);
    withFile(fileItem());
    expect((await call(URL_, { params: { fileId: 'f1' } })).status).toBe(403);
  });
});

describe('DELETE file', () => {
  it('deletes meta + name lock in one transaction, then every S3 version', async () => {
    role('editor');
    withFile(fileItem());
    ddb.on(TransactWriteCommand).resolves({});
    s3.on(ListObjectVersionsCommand).resolves({
      Versions: [
        { Key: 'vaults/v1/files/f1', VersionId: 'a' },
        { Key: 'vaults/v1/files/f10', VersionId: 'z' },
      ],
      DeleteMarkers: [{ Key: 'vaults/v1/files/f1', VersionId: 'm' }],
    });
    s3.on(DeleteObjectCommand).resolves({});
    const res = await call(DELETE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(204);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items.map((i) => i.Delete?.Key)).toEqual([
      { PK: 'VAULT#v1', SK: 'FILE#f1' },
      { PK: 'VAULT#v1', SK: 'FILENAME#diagram.png' },
    ]);
    const deleted = s3.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input);
    expect(deleted).toEqual([
      { Bucket: 'B', Key: 'vaults/v1/files/f1', VersionId: 'a' },
      { Bucket: 'B', Key: 'vaults/v1/files/f1', VersionId: 'm' },
    ]);
  });

  it('still 204 when S3 cleanup fails (best effort)', async () => {
    role('editor');
    withFile(fileItem());
    ddb.on(TransactWriteCommand).resolves({});
    s3.on(ListObjectVersionsCommand).rejects(new Error('boom'));
    const res = await call(DELETE, { params: { fileId: 'f1' } });
    expect(res.status).toBe(204);
  });

  it('404 for an unknown file; viewer gets 403', async () => {
    role('editor');
    withFile(null);
    expect((await call(DELETE, { params: { fileId: 'f1' } })).status).toBe(404);
    ddb.reset();
    role('viewer');
    withFile(fileItem());
    expect((await call(DELETE, { params: { fileId: 'f1' } })).status).toBe(403);
  });
});
