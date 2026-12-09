import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  BatchGetCommand,
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { DEFAULT_VAULT_SETTINGS, MAX_NOTE_BYTES } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
const { handler } = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);

type Opts = {
  params?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  sub?: string;
};

async function call(routeKey: string, o: Opts = {}) {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', ...o.params },
    queryStringParameters: o.query,
    headers: o.headers ?? {},
    body: o.rawBody ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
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

const role = (r: string | null, sub = 'u1') =>
  ddb
    .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: `MEMBER#${sub}` } })
    .resolves(r ? { Item: { PK: 'VAULT#v1', SK: `MEMBER#${sub}`, role: r } } : {});

const noteItem = (over: Record<string, unknown> = {}) => ({
  PK: 'VAULT#v1',
  SK: 'NOTE#n1',
  type: 'Note',
  id: 'n1',
  path: 'a/Foo.md',
  pathKey: 'a/foo.md',
  title: 'Foo',
  tags: ['old'],
  linkTargets: ['bar'],
  version: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'u1',
  s3VersionId: 'sv3',
  ...over,
});

const withNote = (item: Record<string, unknown> | null, id = 'n1') =>
  ddb
    .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: `NOTE#${id}` } })
    .resolves(item ? { Item: item } : {});

const body = (text: string) => ({ Body: { transformToString: async () => text } }) as never;

const cancelled = (codes: string[]) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  });

const vaultGuard = {
  ConditionCheck: {
    TableName: 'T',
    Key: { PK: 'VAULT#v1', SK: 'META' },
    ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deleting)',
  },
};

const txItems = (i = 0) => ddb.commandCalls(TransactWriteCommand)[i]!.args[0].input.TransactItems!;

/** Existing Folder items (display paths) returned by BatchGet, keyed like the table. */
const withFolders = (...paths: string[]) =>
  ddb.on(BatchGetCommand).callsFake((input) => {
    const want = new Set(
      (input.RequestItems.T.Keys as { SK: string }[]).map((k) => k.SK as string),
    );
    const items = paths
      .map((p) => ({ PK: 'VAULT#v1', SK: `FOLDER#${p.toLowerCase()}`, type: 'Folder', path: p }))
      .filter((i) => want.has(i.SK));
    return { Responses: { T: items } };
  });

beforeEach(() => {
  ddb.reset();
  s3.reset();
  withFolders(); // no folders exist unless a test says so
});

describe('router', () => {
  it('404 for an unknown routeKey', async () => {
    const res = await call('GET /api/nope');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'not_found' });
  });
});

describe('requireRole', () => {
  it('non-member gets 403 on GET note', async () => {
    role(null);
    withNote(noteItem());
    const res = await call('GET /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: 'n1' },
    });
    expect(res.status).toBe(403);
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
  });

  it('viewer cannot PUT (403)', async () => {
    role('viewer');
    withNote(noteItem());
    const res = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: 'n1' },
      headers: { 'if-match': '"3"' },
      body: { body: 'x' },
    });
    expect(res.status).toBe(403);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('viewer can read the tree', async () => {
    role('viewer');
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'NOTE#' } })
      .resolves({
        Items: [noteItem()],
      });
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'FOLDER#' } })
      .resolves({ Items: [{ SK: 'FOLDER#a', path: 'a' }] });
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'FILE#' } })
      .resolves({ Items: [] });
    const res = await call('GET /api/vaults/{vaultId}/tree');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      folders: ['a'],
      notes: [
        {
          id: 'n1',
          path: 'a/Foo.md',
          title: 'Foo',
          tags: ['old'],
          version: 3,
          updatedAt: '2026-01-01T00:00:00.000Z',
          updatedBy: 'u1',
        },
      ],
      files: [],
    });
  });

  it('editor cannot rename the vault (owner only)', async () => {
    role('editor');
    const res = await call('PATCH /api/vaults/{vaultId}', { body: { name: 'X' } });
    expect(res.status).toBe(403);
  });
});

describe('POST notes', () => {
  it('creates a note: 201, one transaction with lock, note, v1, folders, tags, links', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await call('POST /api/vaults/{vaultId}/notes', {
      body: { path: 'a/b/My Note.md', body: 'hi [[Bar|b]] [[Baz.md#h]] #Tag' },
    });

    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      path: 'a/b/My Note.md',
      title: 'My Note',
      tags: ['tag'],
      version: 1,
      updatedBy: 'u1',
      body: 'hi [[Bar|b]] [[Baz.md#h]] #Tag',
    });
    const id = res.json.id as string;
    const put = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
    expect(put).toMatchObject({
      Bucket: 'B',
      Key: `vaults/v1/notes/${id}.md`,
      ContentType: 'text/markdown; charset=utf-8',
    });

    const items = txItems();
    const sks = items.map((i) => i.Put?.Item?.SK ?? i.Update?.Key?.SK);
    expect(sks).toEqual(
      expect.arrayContaining([
        'PATH#a/b/my note.md',
        `NOTE#${id}`,
        `NOTEVER#${id}#00000001`,
        'FOLDER#a',
        'FOLDER#a/b',
        `TAG#tag#${id}`,
        `LINK#${id}#bar`,
        `LINK#${id}#baz`,
      ]),
    );
    expect(items).toHaveLength(9);
    // The vault must not be in the middle of being deleted.
    expect(items).toContainEqual(vaultGuard);
    const lock = items.find((i) => i.Put?.Item?.SK === 'PATH#a/b/my note.md')!.Put!;
    expect(lock.ConditionExpression).toBe('attribute_not_exists(PK)');
    const note = items.find((i) => i.Put?.Item?.SK === `NOTE#${id}`)!.Put!.Item!;
    expect(note).toMatchObject({ version: 1, s3VersionId: 'sv1', linkTargets: ['bar', 'baz'] });
    const link = items.find((i) => i.Put?.Item?.SK === `LINK#${id}#bar`)!.Put!.Item!;
    expect(link).toMatchObject({ GSI1PK: 'VAULT#v1#LINK#bar', GSI1SK: `NOTE#${id}` });
  });

  it('indexes backslash wikilink targets like core resolveWikilink (\\ -> /)', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb.on(TransactWriteCommand).resolves({});
    const res = await call('POST /api/vaults/{vaultId}/notes', {
      body: { path: 'x.md', body: '[[Projects\\Foo]] [[\\Top.md]]' },
    });
    expect(res.status).toBe(201);
    const note = txItems().find((i) => i.Put?.Item?.type === 'Note')!.Put!.Item!;
    expect(note.linkTargets).toEqual(['projects/foo', 'top']);
  });

  it('missing body becomes empty', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb.on(TransactWriteCommand).resolves({});
    const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'x.md' } });
    expect(res.status).toBe(201);
    expect(res.json.body).toBe('');
    expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input.Body).toBe('');
  });

  it('409 path_taken when the path lock exists', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None', 'None']));
    const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'x.md' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'path_taken' });
  });

  it('TransactionConflict then success: 201', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled(['None', 'None', 'TransactionConflict']))
      .resolves({});
    const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'a/x.md' } });
    expect(res.status).toBe(201);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    expect(txItems(1)).toEqual(txItems(0));
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1);
  });

  it('TransactionConflict on every attempt: 503 busy', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb.on(TransactWriteCommand).rejects(cancelled(['None', 'None', 'TransactionConflict']));
    const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'a/x.md' } });
    expect(res.status).toBe(503);
    expect(res.json).toEqual({ error: 'busy' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
  });

  it('TransactionConflict, then the path lock exists: 409 path_taken', async () => {
    role('editor');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled(['TransactionConflict', 'None']))
      .rejects(cancelled(['ConditionalCheckFailed', 'None']));
    const res = await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'x.md' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'path_taken' });
  });

  it('adopts the stored casing of existing ancestor folders, keeps its own basename', async () => {
    role('editor');
    withFolders('Projects');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv1' });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await call('POST /api/vaults/{vaultId}/notes', {
      body: { path: 'projects/new/My X.md' },
    });

    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ path: 'Projects/new/My X.md', title: 'My X' });
    const note = txItems().find((i) => i.Put?.Item?.type === 'Note')!.Put!.Item!;
    expect(note).toMatchObject({ path: 'Projects/new/My X.md', pathKey: 'projects/new/my x.md' });
    const folders = txItems()
      .filter((i) => i.Update)
      .map((i) => i.Update!.ExpressionAttributeValues![':path']);
    expect(folders).toEqual(['Projects', 'Projects/new']);
    const keys = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input.RequestItems!.T!.Keys!;
    expect(keys.map((k) => k.SK).sort()).toEqual(['FOLDER#projects', 'FOLDER#projects/new']);
  });

  it('400 on invalid path and invalid JSON', async () => {
    role('editor');
    expect(
      (await call('POST /api/vaults/{vaultId}/notes', { body: { path: '../x.md' } })).status,
    ).toBe(400);
    expect(
      (await call('POST /api/vaults/{vaultId}/notes', { body: { path: 'folder' } })).status,
    ).toBe(400);
    expect((await call('POST /api/vaults/{vaultId}/notes', { rawBody: '{nope' })).status).toBe(400);
  });

  it('413 when the body is over MAX_NOTE_BYTES', async () => {
    role('editor');
    const res = await call('POST /api/vaults/{vaultId}/notes', {
      body: { path: 'x.md', body: 'é'.repeat(MAX_NOTE_BYTES / 2 + 1) },
    });
    expect(res.status).toBe(413);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });
});

describe('GET note', () => {
  it('reads the body by s3VersionId and sets ETag', async () => {
    role('viewer');
    withNote(noteItem());
    s3.on(GetObjectCommand).resolves(body('hello'));
    const res = await call('GET /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: 'n1' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.etag).toBe('"3"');
    expect(res.json).toMatchObject({ id: 'n1', version: 3, body: 'hello', title: 'Foo' });
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input).toEqual({
      Bucket: 'B',
      Key: 'vaults/v1/notes/n1.md',
      VersionId: 'sv3',
    });
  });

  it('404 for an unknown note', async () => {
    role('viewer');
    withNote(null);
    const res = await call('GET /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: 'n1' },
    });
    expect(res.status).toBe(404);
  });
});

describe('PUT note', () => {
  const put = (headers: Record<string, string>, b: unknown) =>
    call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: 'n1' },
      headers,
      body: b,
    });

  it.each(['"3"', '3', 'W/"3"'])('saves with If-Match %s: 200, version+1', async (ifMatch) => {
    role('editor');
    withNote(noteItem());
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await put({ 'if-match': ifMatch }, { body: 'now #new [[bar]] [[Qux]]' });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: 'n1', version: 4, tags: ['new'], path: 'a/Foo.md' });
    expect(res.json.body).toBeUndefined();
    const items = txItems();
    const upd = items[0]!.Update!;
    expect(upd.Key).toEqual({ PK: 'VAULT#v1', SK: 'NOTE#n1' });
    expect(upd.ConditionExpression).toBe('#version = :expected');
    expect(upd.ExpressionAttributeValues).toMatchObject({
      ':expected': 3,
      ':next': 4,
      ':s3v': 'sv4',
    });
    expect(items[1]!.Put!.Item).toMatchObject({
      SK: 'NOTEVER#n1#00000004',
      s3VersionId: 'sv4',
      updatedBy: 'u1',
    });
    const deletes = items.filter((i) => i.Delete).map((i) => i.Delete!.Key!.SK);
    const puts = items
      .slice(2)
      .filter((i) => i.Put)
      .map((i) => i.Put!.Item!.SK);
    expect(deletes).toEqual(['TAG#old#n1']);
    expect(puts.sort()).toEqual(['LINK#n1#qux', 'TAG#new#n1']);
    expect(items).toHaveLength(6);
    expect(items).toContainEqual(vaultGuard);
  });

  it('428 without If-Match', async () => {
    role('editor');
    withNote(noteItem());
    const res = await put({}, { body: 'x' });
    expect(res.status).toBe(428);
  });

  it('400 on a garbage If-Match', async () => {
    role('editor');
    withNote(noteItem());
    expect((await put({ 'if-match': '"abc"' }, { body: 'x' })).status).toBe(400);
  });

  it('stale If-Match: 409 version_conflict with current note, no S3 write', async () => {
    role('editor');
    withNote(noteItem());
    s3.on(GetObjectCommand).resolves(body('server copy'));
    const res = await put({ 'if-match': '"2"' }, { body: 'mine' });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: 'version_conflict',
      current: { id: 'n1', version: 3, body: 'server copy' },
    });
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('lost race on the conditional write: 409 with the winner as current', async () => {
    role('editor');
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTE#n1' } })
      .resolvesOnce({ Item: noteItem() })
      .resolves({ Item: noteItem({ version: 4, s3VersionId: 'sv4b' }) });
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    s3.on(GetObjectCommand).resolves(body('winner'));
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None']));

    const res = await put({ 'if-match': '"3"' }, { body: 'mine' });

    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: 'version_conflict',
      current: { version: 4, body: 'winner' },
    });
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input.VersionId).toBe('sv4b');
  });

  it('rename onto a taken path: 409 path_taken', async () => {
    role('editor');
    withNote(noteItem());
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled(['None', 'None', 'None', 'ConditionalCheckFailed', 'None']));

    const res = await put({ 'if-match': '"3"' }, { body: 'x #old [[bar]]', path: 'b/Taken.md' });

    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'path_taken' });
    const items = txItems();
    expect(items[2]!.Delete!.Key).toEqual({ PK: 'VAULT#v1', SK: 'PATH#a/foo.md' });
    expect(items[3]!.Put).toMatchObject({
      Item: { SK: 'PATH#b/taken.md', noteId: 'n1' },
      ConditionExpression: 'attribute_not_exists(PK)',
    });
    expect(items[4]!.Update!.Key).toEqual({ PK: 'VAULT#v1', SK: 'FOLDER#b' });
  });

  it('rename success updates path and title', async () => {
    role('editor');
    withNote(noteItem());
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb.on(TransactWriteCommand).resolves({});
    const res = await put({ 'if-match': '"3"' }, { body: 'x #old [[bar]]', path: 'Top.md' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ path: 'Top.md', title: 'Top', version: 4 });
    expect(txItems()).toHaveLength(5); // note, ver, lock delete, lock put, vault guard; no diff
  });

  it('TransactionConflict then success: 200, same transaction retried, S3 written once', async () => {
    role('editor');
    withNote(noteItem());
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled(['TransactionConflict', 'None', 'None']))
      .resolves({});

    const res = await put({ 'if-match': '"3"' }, { body: 'x #old [[bar]]' });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ version: 4 });
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    expect(txItems(1)).toEqual(txItems(0));
    expect(txItems(1)[0]!.Update!.ExpressionAttributeValues).toMatchObject({ ':s3v': 'sv4' });
  });

  it('TransactionConflict and the re-read shows a newer version: 409 with current', async () => {
    role('editor');
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTE#n1' } })
      .resolvesOnce({ Item: noteItem() })
      .resolves({ Item: noteItem({ version: 4, s3VersionId: 'sv4b' }) });
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    s3.on(GetObjectCommand).resolves(body('winner'));
    ddb.on(TransactWriteCommand).rejects(cancelled(['TransactionConflict', 'None']));

    const res = await put({ 'if-match': '"3"' }, { body: 'mine' });

    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: 'version_conflict',
      current: { version: 4, body: 'winner' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1);
  });

  it('TransactionConflict on every attempt: 409 version_conflict after 3 tries', async () => {
    role('editor');
    withNote(noteItem());
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    s3.on(GetObjectCommand).resolves(body('server copy'));
    ddb.on(TransactWriteCommand).rejects(cancelled(['TransactionConflict', 'None']));

    const res = await put({ 'if-match': '"3"' }, { body: 'mine' });

    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ error: 'version_conflict', current: { version: 3 } });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1);
  });

  it('rename into a differently-cased existing folder adopts its casing', async () => {
    role('editor');
    withNote(noteItem());
    withFolders('Archive', 'Archive/Old Stuff');
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await put(
      { 'if-match': '"3"' },
      { body: 'x #old [[bar]]', path: 'archive/OLD STUFF/foo.md' },
    );

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ path: 'Archive/Old Stuff/foo.md', title: 'foo' });
    expect(txItems()[0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':path': 'Archive/Old Stuff/foo.md',
      ':pathKey': 'archive/old stuff/foo.md',
    });
  });

  it('413 when the body is over MAX_NOTE_BYTES', async () => {
    role('editor');
    withNote(noteItem());
    const res = await put({ 'if-match': '"3"' }, { body: 'a'.repeat(MAX_NOTE_BYTES + 1) });
    expect(res.status).toBe(413);
  });

  it('caps the transaction at 100 items', async () => {
    role('editor');
    withNote(noteItem({ tags: [], linkTargets: [] }));
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb.on(TransactWriteCommand).resolves({});
    const many = Array.from({ length: 150 }, (_, i) => `#t${i} [[n${i}]]`).join(' ');
    const res = await put({ 'if-match': '"3"' }, { body: many });
    expect(res.status).toBe(200);
    expect(txItems().length).toBeLessThanOrEqual(100);
    const upd = txItems()[0]!.Update!.ExpressionAttributeValues!;
    // 100 - note update - version item - vault guard.
    expect((upd[':tags'] as string[]).length + (upd[':links'] as string[]).length).toBe(97);
  });
});

describe('DELETE note', () => {
  it('moves the note to the trash with its lock freed, then drops index items: 204', async () => {
    role('editor');
    withNote(noteItem());
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(BatchWriteCommand).resolves({});
    const res = await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: 'n1' },
    });
    expect(res.status).toBe(204);
    const items = txItems();
    expect(items.map((i) => (i.Delete?.Key ?? i.Put?.Item ?? i.ConditionCheck?.Key)!.SK)).toEqual([
      'NOTE#n1',
      'PATH#a/foo.md',
      'TRASH#NOTE#n1',
      'META',
    ]);
    expect(items[2]!.Put!.Item).toMatchObject({ id: 'n1', version: 3, s3VersionId: 'sv3' });
    expect(items[3]).toEqual(vaultGuard);
    // History stays with the trashed note; only tags and links go.
    const reqs = ddb.commandCalls(BatchWriteCommand)[0]!.args[0].input.RequestItems!.T!;
    expect(reqs.map((r) => r.DeleteRequest!.Key!.SK).sort()).toEqual(['LINK#n1#bar', 'TAG#old#n1']);
    expect(s3.calls()).toHaveLength(0);
  });

  const del = (headers: Record<string, string> = {}) =>
    call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: 'n1' }, headers });

  it('conditions the note delete on version + pathKey and the lock delete on its owner', async () => {
    role('editor');
    withNote(noteItem());
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(BatchWriteCommand).resolves({});
    const res = await del();
    expect(res.status).toBe(204);
    const [noteDel, lockDel] = txItems().map((i) => i.Delete!);
    expect(noteDel!.ConditionExpression).toBe('#version = :v AND #pathKey = :pk');
    expect(noteDel!.ExpressionAttributeNames).toEqual({
      '#version': 'version',
      '#pathKey': 'pathKey',
    });
    expect(noteDel!.ExpressionAttributeValues).toEqual({ ':v': 3, ':pk': 'a/foo.md' });
    expect(lockDel!.ConditionExpression).toBe('noteId = :id');
    expect(lockDel!.ExpressionAttributeValues).toEqual({ ':id': 'n1' });
  });

  it('stale optional If-Match: 409 version_conflict with current, nothing written', async () => {
    role('editor');
    withNote(noteItem());
    s3.on(GetObjectCommand).resolves(body('server copy'));
    const res = await del({ 'if-match': '"2"' });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: 'version_conflict',
      current: { id: 'n1', version: 3, body: 'server copy' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('matching If-Match deletes: 204', async () => {
    role('editor');
    withNote(noteItem());
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(BatchWriteCommand).resolves({});
    expect((await del({ 'if-match': '"3"' })).status).toBe(204);
  });

  it('garbage If-Match: 400', async () => {
    role('editor');
    withNote(noteItem());
    expect((await del({ 'if-match': 'nope' })).status).toBe(400);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('a rename racing the delete: 409 with the fresh note, no index cleanup', async () => {
    role('editor');
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTE#n1' } })
      .resolvesOnce({ Item: noteItem() })
      .resolves({ Item: noteItem({ version: 4, path: 'b/New.md', s3VersionId: 'sv4' }) });
    s3.on(GetObjectCommand).resolves(body('renamed'));
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None']));
    const res = await del();
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: 'version_conflict',
      current: { version: 4, path: 'b/New.md', body: 'renamed' },
    });
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input.VersionId).toBe('sv4');
  });

  it('a concurrent delete won: 404', async () => {
    role('editor');
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTE#n1' } })
      .resolvesOnce({ Item: noteItem() })
      .resolves({});
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None']));
    const res = await del();
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'note_not_found' });
  });
});

describe('history', () => {
  it('lists versions newest first', async () => {
    role('viewer');
    withNote(noteItem());
    ddb.on(QueryCommand).resolves({
      Items: [
        {
          SK: 'NOTEVER#n1#00000003',
          version: 3,
          updatedAt: 't3',
          updatedBy: 'u2',
          s3VersionId: 'c',
        },
        {
          SK: 'NOTEVER#n1#00000002',
          version: 2,
          updatedAt: 't2',
          updatedBy: 'u1',
          s3VersionId: 'b',
        },
        {
          SK: 'NOTEVER#n1#00000001',
          version: 1,
          updatedAt: 't1',
          updatedBy: 'u1',
          s3VersionId: 'a',
        },
      ],
    });
    const res = await call('GET /api/vaults/{vaultId}/notes/{noteId}/history', {
      params: { noteId: 'n1' },
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      versions: [
        { version: 3, updatedAt: 't3', updatedBy: 'u2' },
        { version: 2, updatedAt: 't2', updatedBy: 'u1' },
        { version: 1, updatedAt: 't1', updatedBy: 'u1' },
      ],
    });
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ScanIndexForward).toBe(false);
    expect(q.ExpressionAttributeValues).toMatchObject({ ':sk': 'NOTEVER#n1#' });
  });

  it('GET history/{version} returns that version body', async () => {
    role('viewer');
    withNote(noteItem());
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTEVER#n1#00000002' } })
      .resolves({ Item: { version: 2, updatedAt: 't2', updatedBy: 'u9', s3VersionId: 'sv2' } });
    s3.on(GetObjectCommand).resolves(body('old #was'));
    const res = await call('GET /api/vaults/{vaultId}/notes/{noteId}/history/{version}', {
      params: { noteId: 'n1', version: '2' },
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      id: 'n1',
      version: 2,
      body: 'old #was',
      updatedBy: 'u9',
      tags: ['was'],
    });
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input.VersionId).toBe('sv2');
  });

  it('restore saves the old body as a new version', async () => {
    role('editor');
    withNote(noteItem());
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'NOTEVER#n1#00000002' } })
      .resolves({ Item: { version: 2, updatedAt: 't2', updatedBy: 'u9', s3VersionId: 'sv2' } });
    s3.on(GetObjectCommand).resolves(body('old body'));
    s3.on(PutObjectCommand).resolves({ VersionId: 'sv4' });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await call('POST /api/vaults/{vaultId}/notes/{noteId}/restore', {
      params: { noteId: 'n1' },
      headers: { 'if-match': '"3"' },
      body: { version: 2 },
    });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ version: 4, updatedBy: 'u1' });
    expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input.Body).toBe('old body');
    expect(txItems()[0]!.Update!.ExpressionAttributeValues).toMatchObject({ ':expected': 3 });
  });

  it('restore without If-Match: 428', async () => {
    role('editor');
    withNote(noteItem());
    const res = await call('POST /api/vaults/{vaultId}/notes/{noteId}/restore', {
      params: { noteId: 'n1' },
      body: { version: 2 },
    });
    expect(res.status).toBe(428);
  });
});

describe('backlinks', () => {
  it('queries GSI1 by title key and path key, dedupes sources', async () => {
    role('viewer');
    withNote(noteItem());
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1#LINK#foo' } })
      .resolves({ Items: [{ GSI1SK: 'NOTE#n2' }, { GSI1SK: 'NOTE#n3' }] });
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1#LINK#a/foo' } })
      .resolves({ Items: [{ GSI1SK: 'NOTE#n2' }] });
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        T: [noteItem({ id: 'n2', path: 'n2.md', title: 'n2' }), noteItem({ id: 'n3' })],
      },
    });

    const res = await call('GET /api/vaults/{vaultId}/notes/{noteId}/backlinks', {
      params: { noteId: 'n1' },
    });

    expect(res.status).toBe(200);
    expect(res.json.notes.map((n: { id: string }) => n.id).sort()).toEqual(['n2', 'n3']);
    const queries = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(queries.every((q) => q.IndexName === 'GSI1')).toBe(true);
    expect(queries).toHaveLength(2);
    const keys = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input.RequestItems!.T!.Keys!;
    expect(keys).toEqual([
      { PK: 'VAULT#v1', SK: 'NOTE#n2' },
      { PK: 'VAULT#v1', SK: 'NOTE#n3' },
    ]);
  });
});

describe('tags', () => {
  it('aggregates counts from note items', async () => {
    role('viewer');
    ddb
      .on(QueryCommand)
      .resolves({ Items: [{ tags: ['a', 'b'] }, { tags: ['a'] }, { tags: [] }, {}] });
    const res = await call('GET /api/vaults/{vaultId}/tags');
    expect(res.json).toEqual({
      tags: [
        { tag: 'a', count: 2 },
        { tag: 'b', count: 1 },
      ],
    });
  });
});

describe('folders', () => {
  it('create: 201, folder and ancestors', async () => {
    role('editor');
    ddb.on(TransactWriteCommand).resolves({});
    const res = await call('POST /api/vaults/{vaultId}/folders', { body: { path: 'A/B' } });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ path: 'A/B' });
    expect(txItems().map((i) => i.Update?.Key?.SK)).toEqual(['FOLDER#a', 'FOLDER#a/b', undefined]);
    expect(txItems()[2]).toEqual(vaultGuard);
  });

  it('create under a differently-cased existing folder adopts its casing', async () => {
    role('editor');
    withFolders('Projects');
    ddb.on(TransactWriteCommand).resolves({});
    const res = await call('POST /api/vaults/{vaultId}/folders', {
      body: { path: 'projects/Sub' },
    });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ path: 'Projects/Sub' });
    expect(txItems().map((i) => i.Update?.ExpressionAttributeValues?.[':path'])).toEqual([
      'Projects',
      'Projects/Sub',
      undefined,
    ]);
  });

  it('create retries a TransactionConflict: 201', async () => {
    role('editor');
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled(['TransactionConflict', 'None']))
      .resolves({});
    const res = await call('POST /api/vaults/{vaultId}/folders', { body: { path: 'A/B' } });
    expect(res.status).toBe(201);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });

  it('create: TransactionConflict on every attempt: 503 busy', async () => {
    role('editor');
    ddb.on(TransactWriteCommand).rejects(cancelled(['TransactionConflict', 'None']));
    const res = await call('POST /api/vaults/{vaultId}/folders', { body: { path: 'A/B' } });
    expect(res.status).toBe(503);
    expect(res.json).toEqual({ error: 'busy' });
  });

  it('delete non-empty: 409', async () => {
    role('editor');
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'PATH#a/' } })
      .resolves({ Items: [{ SK: 'PATH#a/x.md' }] });
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'FOLDER#a/' } })
      .resolves({ Items: [] });
    const res = await call('DELETE /api/vaults/{vaultId}/folders', { query: { path: 'A' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'folder_not_empty' });
  });

  it('delete empty: 204', async () => {
    role('editor');
    ddb.on(QueryCommand).resolves({ Items: [] });
    const res = await call('DELETE /api/vaults/{vaultId}/folders', { query: { path: 'a' } });
    expect(res.status).toBe(204);
  });
});

describe('vaults', () => {
  it('create: 201, META + owner member on GSI1', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const res = await call('POST /api/vaults', { params: {}, body: { name: ' Work ' } });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ name: 'Work', role: 'owner' });
    const items = txItems();
    expect(items[0]!.Put!.Item).toMatchObject({ PK: `VAULT#${res.json.id}`, SK: 'META' });
    expect(items[1]!.Put!.Item).toMatchObject({
      SK: 'MEMBER#u1',
      GSI1PK: 'USER#u1',
      GSI1SK: `VAULT#${res.json.id}`,
      vaultName: 'Work',
      role: 'owner',
    });
  });

  it('rename updates META and every member vaultName', async () => {
    role('owner');
    ddb.on(QueryCommand).resolves({
      Items: [
        { PK: 'VAULT#v1', SK: 'MEMBER#u1' },
        { PK: 'VAULT#v1', SK: 'MEMBER#u2' },
      ],
    });
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'META' } }).resolves({
      Item: { PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'Old' },
    });
    const res = await call('PATCH /api/vaults/{vaultId}', { body: { name: 'New' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      id: 'v1',
      name: 'New',
      role: 'owner',
      settings: DEFAULT_VAULT_SETTINGS,
      pins: [],
    });
    const items = txItems();
    expect(items.map((i) => i.Update!.Key!.SK)).toEqual(['META', 'MEMBER#u1', 'MEMBER#u2']);
    expect(items[1]!.Update!.ExpressionAttributeValues).toMatchObject({ ':name': 'New' });
  });

  it('400 on empty name', async () => {
    const res = await call('POST /api/vaults', { body: { name: '  ' } });
    expect(res.status).toBe(400);
  });
});
