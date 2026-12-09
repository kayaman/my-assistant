/**
 * End-to-end harness for the M9 tests: the real handlers over an in-memory table (fake-ddb),
 * an in-memory versioned bucket (fake-s3) and a captured SQS queue. Import it before anything
 * from src/ (it sets the env the modules read at load time).
 */
import { S3Client } from '@aws-sdk/client-s3';
import { SendMessageBatchCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { type FakeTable, fakeTable } from './fake-ddb';
import { type FakeBucket, fakeBucket } from './fake-s3';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.INDEX_QUEUE_URL = 'https://sqs/q.fifo';
process.env.PURGE_QUEUE_URL = 'https://sqs/purge';
process.env.PUBLIC_BASE_URL = 'https://notes.example';
// Presigning needs a region and credentials, never a network call.
process.env.AWS_REGION = 'us-east-1';
process.env.AWS_ACCESS_KEY_ID = 'AKIDTEST';
process.env.AWS_SECRET_ACCESS_KEY = 'secret';

const { handler } = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
const { batchRetry } = await import('../src/db/batch');
txRetry.sleep = async () => {};
batchRetry.sleep = async () => {};

export const ddbMock = mockClient(DynamoDBDocumentClient);
export const s3Mock = mockClient(S3Client);
export const sqsMock = mockClient(SQSClient);

export type World = {
  table: FakeTable;
  bucket: FakeBucket;
  /** Index queue messages (SendMessage to INDEX_QUEUE_URL). */
  sent: () => Record<string, unknown>[];
  /** PurgeQueue messages (SendMessage / SendMessageBatch to PURGE_QUEUE_URL), in order. */
  purgeSent: () => Record<string, unknown>[];
};

/** Fresh table, bucket and queue; vault v1 owned by u1 with editor u2 and viewer u3. */
export function world(): World {
  ddbMock.reset();
  s3Mock.reset();
  sqsMock.reset();
  const table = fakeTable(ddbMock);
  const bucket = fakeBucket(s3Mock);
  sqsMock.on(SendMessageCommand).resolves({});
  sqsMock.on(SendMessageBatchCommand).resolves({ Successful: [], Failed: [] });
  table.put({ PK: 'VAULT#v1', SK: 'META', type: 'Vault', id: 'v1', name: 'V', ownerId: 'u1' });
  for (const [sub, role] of [
    ['u1', 'owner'],
    ['u2', 'editor'],
    ['u3', 'viewer'],
  ] as const) {
    table.put({
      PK: 'VAULT#v1',
      SK: `MEMBER#${sub}`,
      GSI1PK: `USER#${sub}`,
      GSI1SK: 'VAULT#v1',
      type: 'Member',
      vaultId: 'v1',
      vaultName: 'V',
      role,
      userId: sub,
    });
  }
  const parse = (body: unknown) => JSON.parse(String(body)) as Record<string, unknown>;
  const sent = () =>
    sqsMock
      .commandCalls(SendMessageCommand)
      .filter((c) => c.args[0].input.QueueUrl !== process.env.PURGE_QUEUE_URL)
      .map((c) => parse(c.args[0].input.MessageBody));
  const purgeSent = () =>
    sqsMock
      .calls()
      .map((c) => c.args[0].input as Record<string, unknown>)
      .filter((i) => i.QueueUrl === process.env.PURGE_QUEUE_URL)
      .flatMap((i) =>
        Array.isArray(i.Entries)
          ? (i.Entries as { MessageBody: string }[]).map((e) => parse(e.MessageBody))
          : [parse(i.MessageBody)],
      );
  return { table, bucket, sent, purgeSent };
}

export type Opts = {
  params?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  sub?: string;
};

export type Res = {
  status: number;
  headers: Record<string, string>;
  // biome-ignore lint/suspicious/noExplicitAny: test convenience
  json: any;
};

export async function call(routeKey: string, o: Opts = {}): Promise<Res> {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', ...o.params },
    queryStringParameters: o.query,
    headers: o.headers ?? {},
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: { jwt: { claims: { sub: o.sub ?? 'u1', username: 'google_1' }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as {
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

/** Creates a note through the API (as u1) and returns its JSON. */
export async function mkNote(path: string, body = '', sub = 'u1') {
  const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path, body }, sub });
  if (res.status !== 201)
    throw new Error(`mkNote ${path}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json as { id: string; version: number; path: string; title: string };
}

/** A ready File item + name lock + object, as if uploaded and completed. */
export function mkFile(
  w: World,
  id: string,
  name: string,
  contentType = 'image/png',
  v = 'v1',
): void {
  w.table.put({
    PK: `VAULT#${v}`,
    SK: `FILE#${id}`,
    type: 'File',
    id,
    name,
    nameKey: name.toLowerCase(),
    size: 3,
    contentType,
    status: 'ready',
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'u1',
  });
  w.table.put({
    PK: `VAULT#${v}`,
    SK: `FILENAME#${name.toLowerCase()}`,
    type: 'FileName',
    fileId: id,
  });
  w.bucket.put(`vaults/${v}/files/${id}`, 'img');
}

/** M11b: like mkFile, but in `folder` ('' = root, written WITH the folder attribute). */
export function mkFileIn(w: World, id: string, folder: string, name: string, size = 3): void {
  const nameKey = (folder ? `${folder}/${name}` : name).toLowerCase();
  w.table.put({
    PK: 'VAULT#v1',
    SK: `FILE#${id}`,
    type: 'File',
    id,
    name,
    folder,
    nameKey,
    size,
    contentType: 'image/png',
    status: 'ready',
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'u1',
  });
  w.table.put({ PK: 'VAULT#v1', SK: `FILENAME#${nameKey}`, type: 'FileName', fileId: id });
  w.bucket.put(`vaults/v1/files/${id}`, 'img');
}
