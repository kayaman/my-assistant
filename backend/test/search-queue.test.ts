import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.INDEX_QUEUE_URL = 'https://sqs.example/q.fifo';
const { handler } = await import('../src/handlers/api');

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const sqs = mockClient(SQSClient);

async function call(routeKey: string, o: { body?: unknown; ifMatch?: number; noteId?: string }) {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', noteId: o.noteId ?? 'n1' },
    headers: o.ifMatch === undefined ? {} : { 'if-match': `"${o.ifMatch}"` },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: { jwt: { claims: { sub: 'u1', username: 'google_1' }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
}

const noteItem = {
  PK: 'VAULT#v1',
  SK: 'NOTE#n1',
  id: 'n1',
  path: 'Foo.md',
  pathKey: 'foo.md',
  title: 'Foo',
  tags: [],
  linkTargets: [],
  version: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u1',
  s3VersionId: 'sv3',
};

/** Order of side effects across clients. */
let log: string[];

beforeEach(() => {
  ddb.reset();
  s3.reset();
  sqs.reset();
  log = [];
  ddb.on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'MEMBER#u1' } }).resolves({
    Item: { role: 'editor' },
  });
  ddb.on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTE#n1' } }).resolves({ Item: noteItem });
  ddb.on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTEVER#n1#00000001' } }).resolves({
    Item: { version: 1, s3VersionId: 'sv1', updatedAt: 'x', updatedBy: 'u1' },
  });
  ddb.on(BatchGetCommand).resolves({ Responses: { T: [] } });
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(TransactWriteCommand).callsFake(() => {
    log.push('tx');
    return {};
  });
  s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
  s3.on(GetObjectCommand).resolves({ Body: { transformToString: async () => 'old' } } as never);
  s3.on(DeleteObjectCommand).resolves({});
  sqs.on(SendMessageCommand).callsFake(() => {
    log.push('sqs');
    return {};
  });
});

const sent = () =>
  sqs.commandCalls(SendMessageCommand).map((c) => {
    const i = c.args[0].input;
    return { ...i, body: JSON.parse(i.MessageBody!) };
  });

describe('enqueueIndex on every note write', () => {
  it('create: one upsert after the transaction commits', async () => {
    const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'New.md' } });
    expect(res.status).toBe(201);
    const [m, ...rest] = sent();
    expect(rest).toEqual([]);
    expect(m!.body).toEqual({ vaultId: 'v1', noteId: res.json.id, op: 'upsert' });
    expect(m!.QueueUrl).toBe('https://sqs.example/q.fifo');
    expect(m!.MessageGroupId).toBe('v1');
    expect(m!.MessageDeduplicationId).toMatch(new RegExp(`^${res.json.id}-1-\\d+$`));
    expect(log).toEqual(['tx', 'sqs']);
  });

  it('save: one upsert with the new version in the dedup id', async () => {
    const res = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      body: { body: 'new text' },
      ifMatch: 3,
    });
    expect(res.status).toBe(200);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.body).toEqual({ vaultId: 'v1', noteId: 'n1', op: 'upsert' });
    expect(sent()[0]!.MessageDeduplicationId).toMatch(/^n1-4-\d+$/);
    expect(log).toEqual(['tx', 'sqs']);
  });

  it('rename: one upsert, then a relink (M9) in the same group, dedup id per version', async () => {
    const res = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      body: { body: 'same', path: 'Renamed.md' },
      ifMatch: 3,
    });
    expect(res.status).toBe(200);
    expect(sent().map((m) => m.body)).toEqual([
      { vaultId: 'v1', noteId: 'n1', op: 'upsert' },
      {
        type: 'relink',
        vaultId: 'v1',
        noteId: 'n1',
        fromPath: 'Foo.md',
        toPath: 'Renamed.md',
        userId: 'u1',
      },
    ]);
    expect(sent()[1]).toMatchObject({
      MessageGroupId: 'v1',
      MessageDeduplicationId: 'relink-n1-4',
    });
  });

  it('restore: one upsert', async () => {
    const res = await call('POST /api/vaults/{vaultId}/notes/{noteId}/restore', {
      body: { version: 1 },
      ifMatch: 3,
    });
    expect(res.status).toBe(200);
    expect(sent().map((m) => m.body)).toEqual([{ vaultId: 'v1', noteId: 'n1', op: 'upsert' }]);
  });

  it('delete: one delete, dedup id marked del', async () => {
    const res = await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', {});
    expect(res.status).toBe(204);
    expect(sent().map((m) => m.body)).toEqual([{ vaultId: 'v1', noteId: 'n1', op: 'delete' }]);
    expect(sent()[0]!.MessageDeduplicationId).toMatch(/^n1-del-\d+$/);
    expect(log).toEqual(['tx', 'sqs']);
  });

  it('nothing is enqueued when the write fails', async () => {
    const res = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      body: { body: 'x' },
      ifMatch: 2, // stale
    });
    expect(res.status).toBe(409);
    expect(sent()).toEqual([]);
  });

  it('an SQS failure is logged and does not fail the save', async () => {
    sqs.on(SendMessageCommand).rejects(new Error('sqs down'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      body: { body: 'new text' },
      ifMatch: 3,
    });
    expect(res.status).toBe(200);
    expect(res.json.version).toBe(4);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('enqueueIndex'), expect.any(Error));
    err.mockRestore();
  });
});
