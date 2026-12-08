import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { HeadObjectCommand, NotFound, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { MAX_IMPORT_BYTES } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.EXPORT_FUNCTION_NAME = 'notes-export';
process.env.IMPORT_FUNCTION_NAME = 'notes-import';
// Presigning needs a region and credentials, never a network call.
process.env.AWS_REGION = 'us-east-1';
process.env.AWS_ACCESS_KEY_ID = 'AKIDTEST';
process.env.AWS_SECRET_ACCESS_KEY = 'secret';
const { handler } = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const lambda = mockClient(LambdaClient);
let table: FakeTable;

async function call(
  routeKey: string,
  o: { params?: Record<string, string>; body?: unknown; sub?: string } = {},
) {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', ...o.params },
    headers: {},
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: { jwt: { claims: { sub: o.sub ?? 'u1', username: 'g' }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
}

const member = (sub: string, role: string, v = 'v1') =>
  table.put({ PK: `VAULT#${v}`, SK: `MEMBER#${sub}`, role, userId: sub, vaultId: v });

const jobs = () => table.all().filter((i) => String(i.SK).startsWith('JOB#'));
const invokes = () =>
  lambda.commandCalls(InvokeCommand).map((c) => ({
    fn: c.args[0].input.FunctionName,
    type: c.args[0].input.InvocationType,
    payload: JSON.parse(new TextDecoder().decode(c.args[0].input.Payload as Uint8Array)),
  }));

beforeEach(() => {
  ddb.reset();
  s3.reset();
  lambda.reset();
  table = fakeTable(ddb);
  table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'V', ownerId: 'u1' });
  table.put({ PK: 'VAULT#v2', SK: 'META', id: 'v2', name: 'W', ownerId: 'u1' });
  member('u1', 'owner');
  member('ed', 'editor');
  member('vw', 'viewer');
  member('u1', 'owner', 'v2');
  lambda.on(InvokeCommand).resolves({ StatusCode: 202 });
});

describe('POST /export', () => {
  it('viewer+: 202 queued job, stored with a 7-day TTL, ExportFn invoked asynchronously', async () => {
    const before = Math.floor(Date.now() / 1000);
    const res = await call('POST /api/vaults/{vaultId}/export', { sub: 'vw' });
    expect(res.status).toBe(202);
    const job = res.json.job;
    expect(job).toMatchObject({ kind: 'export', status: 'queued' });
    expect(Object.keys(job).sort()).toEqual(['createdAt', 'id', 'kind', 'status']);
    const [item] = jobs();
    expect(item).toMatchObject({
      PK: 'VAULT#v1',
      SK: `JOB#${job.id}`,
      id: job.id,
      kind: 'export',
      status: 'queued',
      createdBy: 'vw',
    });
    const ttl = item!.expiresAt as number;
    expect(ttl).toBeGreaterThanOrEqual(before + 7 * 86400);
    expect(ttl).toBeLessThanOrEqual(before + 7 * 86400 + 5);
    expect(invokes()).toEqual([
      { fn: 'notes-export', type: 'Event', payload: { vaultId: 'v1', jobId: job.id } },
    ]);
  });

  it('non-member: 403, nothing written or invoked', async () => {
    const res = await call('POST /api/vaults/{vaultId}/export', { sub: 'stranger' });
    expect(res.status).toBe(403);
    expect(jobs()).toEqual([]);
    expect(invokes()).toEqual([]);
  });

  it('a vault being deleted gets no job', async () => {
    table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'V', ownerId: 'u1', deleting: 'x' });
    const res = await call('POST /api/vaults/{vaultId}/export');
    expect(res.status).toBe(403);
    expect(jobs()).toEqual([]);
  });

  it('invoke failure: 500 and the job is marked failed', async () => {
    lambda.on(InvokeCommand).rejects(new Error('throttled'));
    const res = await call('POST /api/vaults/{vaultId}/export');
    expect(res.status).toBe(500);
    expect(jobs()[0]).toMatchObject({ status: 'failed', error: 'internal' });
  });
});

describe('POST /export with a folder', () => {
  const exp = (body: unknown, sub = 'vw') =>
    call('POST /api/vaults/{vaultId}/export', { sub, body });

  it('viewer+: the job carries the normalized folder, stored and returned', async () => {
    const res = await exp({ folder: ' Projects//Deep/ ' });
    expect(res.status).toBe(202);
    expect(res.json.job).toMatchObject({
      kind: 'export',
      status: 'queued',
      folder: 'Projects/Deep',
    });
    expect(jobs()[0]).toMatchObject({ folder: 'Projects/Deep', createdBy: 'vw' });
    expect(invokes()).toEqual([
      { fn: 'notes-export', type: 'Event', payload: { vaultId: 'v1', jobId: res.json.job.id } },
    ]);
  });

  it('an empty body or no folder is the vault export (no folder on the job)', async () => {
    const res = await exp({});
    expect(res.status).toBe(202);
    expect(Object.keys(res.json.job).sort()).toEqual(['createdAt', 'id', 'kind', 'status']);
    expect(jobs()[0]?.folder).toBeUndefined();
  });

  it('an invalid folder: 400 invalid_path; not a string: 400 invalid_body; nothing written', async () => {
    for (const folder of ['../x', 'a/.hidden', '   ', '/', 'a:b']) {
      expect(await exp({ folder }), folder).toMatchObject({
        status: 400,
        json: { error: 'invalid_path' },
      });
    }
    for (const folder of [5, null, ['a'], { a: 1 }]) {
      expect(await exp({ folder })).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
    }
    expect(jobs()).toEqual([]);
    expect(invokes()).toEqual([]);
  });

  it('non-member: 403 (same role rule as the vault export)', async () => {
    const res = await exp({ folder: 'Projects' }, 'stranger');
    expect(res.status).toBe(403);
    expect(jobs()).toEqual([]);
  });

  it('shares the vault export lock: 409 job_running while any export runs', async () => {
    const first = await exp({});
    const second = await exp({ folder: 'Projects' });
    expect(second).toMatchObject({
      status: 409,
      json: { error: 'job_running', jobId: first.json.job.id },
    });
  });
});

describe('one queued/running job per vault and kind', () => {
  const lock = (kind: string, v = 'v1') => table.get(`VAULT#${v}`, `JOBLOCK#${kind}`);
  const exp = (sub = 'u1') => call('POST /api/vaults/{vaultId}/export', { sub });

  it('a second export while one is queued or running: 409 job_running with its id', async () => {
    const first = await exp();
    expect(first.status).toBe(202);
    const id = first.json.job.id;
    const now = Math.floor(Date.now() / 1000);
    expect(lock('export')).toMatchObject({ jobId: id });
    expect(Number(lock('export')?.expiresAt)).toBeGreaterThanOrEqual(now + 20 * 60 - 1);
    expect(Number(lock('export')?.expiresAt)).toBeLessThanOrEqual(now + 20 * 60 + 5);

    expect(await exp('vw')).toEqual({ status: 409, json: { error: 'job_running', jobId: id } });
    table.put({ ...table.get('VAULT#v1', `JOB#${id}`), status: 'running' });
    expect((await exp()).json).toEqual({ error: 'job_running', jobId: id });
    expect(jobs()).toHaveLength(1);
    expect(invokes()).toHaveLength(1);
  });

  it('kinds and vaults are independent', async () => {
    expect((await exp()).status).toBe(202);
    const imp = await call('POST /api/vaults/{vaultId}/import', { body: { size: 10 } });
    expect(imp.status).toBe(201);
    const other = await call('POST /api/vaults/{vaultId}/export', { params: { vaultId: 'v2' } });
    expect(other.status).toBe(202);
    expect((await call('POST /api/vaults/{vaultId}/import', { body: { size: 10 } })).json).toEqual({
      error: 'job_running',
      jobId: imp.json.job.id,
    });
  });

  it('a lock whose job finished (release lost) or expired does not block', async () => {
    const first = await exp();
    table.put({ ...table.get('VAULT#v1', `JOB#${first.json.job.id}`), status: 'done' });
    const second = await exp();
    expect(second.status).toBe(202);
    expect(lock('export')).toMatchObject({ jobId: second.json.job.id });

    table.put({ ...lock('export'), expiresAt: Math.floor(Date.now() / 1000) - 1 });
    expect((await exp()).status).toBe(202);
  });

  it('a running job started over 16 min ago (crashed worker) does not block', async () => {
    const first = await exp();
    table.put({
      ...table.get('VAULT#v1', `JOB#${first.json.job.id}`),
      status: 'running',
      startedAt: new Date(Date.now() - 17 * 60_000).toISOString(),
    });
    expect((await exp()).status).toBe(202);
  });

  it('an invoke failure releases the lock, so the user can retry', async () => {
    lambda.on(InvokeCommand).rejects(new Error('throttled'));
    expect((await exp()).status).toBe(500);
    expect(lock('export')).toBeUndefined();
    lambda.on(InvokeCommand).resolves({ StatusCode: 202 });
    expect((await exp()).status).toBe(202);
  });
});

describe('POST /import', () => {
  it('editor+: 201 with a presigned POST pinned to imports/{v}/{job}.zip, zip type, size range', async () => {
    const res = await call('POST /api/vaults/{vaultId}/import', {
      sub: 'ed',
      body: { size: 1234 },
    });
    expect(res.status).toBe(201);
    const { job, upload } = res.json;
    expect(job).toMatchObject({ kind: 'import', status: 'queued' });
    expect(upload.fields.key).toBe(`imports/v1/${job.id}.zip`);
    expect(upload.fields['Content-Type']).toBe('application/zip');
    const policy = JSON.parse(Buffer.from(upload.fields.Policy, 'base64').toString('utf8'));
    expect(policy.conditions).toEqual(
      expect.arrayContaining([
        ['content-length-range', 1, MAX_IMPORT_BYTES],
        { key: `imports/v1/${job.id}.zip` },
        ['eq', '$Content-Type', 'application/zip'],
      ]),
    );
    expect(invokes()).toEqual([]); // nothing runs until /start
  });

  it('viewer: 403', async () => {
    const res = await call('POST /api/vaults/{vaultId}/import', { sub: 'vw', body: { size: 10 } });
    expect(res.status).toBe(403);
    expect(jobs()).toEqual([]);
  });

  it('over MAX_IMPORT_BYTES: 400 import_too_large; bad size: 400 invalid_body', async () => {
    const big = await call('POST /api/vaults/{vaultId}/import', {
      body: { size: MAX_IMPORT_BYTES + 1 },
    });
    expect(big).toEqual({ status: 400, json: { error: 'import_too_large' } });
    for (const size of [0, -1, 1.5, '10', undefined]) {
      const res = await call('POST /api/vaults/{vaultId}/import', { body: { size } });
      expect(res).toEqual({ status: 400, json: { error: 'invalid_body' } });
    }
    expect(jobs()).toEqual([]);
  });

  it('a vault being deleted: 403', async () => {
    table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'V', ownerId: 'u1', deleting: 'x' });
    const res = await call('POST /api/vaults/{vaultId}/import', { body: { size: 10 } });
    expect(res.status).toBe(403);
    expect(jobs()).toEqual([]);
  });
});

describe('POST /import/{jobId}/start', () => {
  async function newImport() {
    const res = await call('POST /api/vaults/{vaultId}/import', { body: { size: 100 } });
    return res.json.job.id as string;
  }
  const start = (jobId: string, sub = 'ed', vaultId = 'v1') =>
    call('POST /api/vaults/{vaultId}/import/{jobId}/start', { sub, params: { jobId, vaultId } });

  it('uploaded: 202 and ImportFn invoked once, a second start does not invoke again', async () => {
    const id = await newImport();
    s3.on(HeadObjectCommand, { Key: `imports/v1/${id}.zip` }).resolves({ ContentLength: 100 });
    const res = await start(id);
    expect(res.status).toBe(202);
    expect(res.json.job).toMatchObject({ id, kind: 'import', status: 'queued' });
    expect(invokes()).toEqual([
      { fn: 'notes-import', type: 'Event', payload: { vaultId: 'v1', jobId: id } },
    ]);
    const again = await start(id);
    expect(again.status).toBe(202);
    expect(invokes()).toHaveLength(1);
  });

  it('nothing uploaded: 409 upload_missing, not invoked', async () => {
    const id = await newImport();
    s3.on(HeadObjectCommand).rejects(new NotFound({ message: 'nf', $metadata: {} }));
    expect(await start(id)).toEqual({ status: 409, json: { error: 'upload_missing' } });
    expect(invokes()).toEqual([]);
    expect(jobs()[0]).toMatchObject({ status: 'queued' });
  });

  it('unknown job, an export job, or a job of another vault: 404 job_not_found', async () => {
    expect(await start('nope')).toEqual({ status: 404, json: { error: 'job_not_found' } });
    const exp = await call('POST /api/vaults/{vaultId}/export');
    expect((await start(exp.json.job.id)).status).toBe(404);
    const id = await newImport();
    s3.on(HeadObjectCommand).resolves({ ContentLength: 100 });
    expect((await start(id, 'u1', 'v2')).status).toBe(404);
  });

  it('viewer: 403', async () => {
    const id = await newImport();
    expect((await start(id, 'vw')).status).toBe(403);
  });
});

describe('GET /jobs/{jobId}', () => {
  const get = (jobId: string, sub = 'vw', vaultId = 'v1') =>
    call('GET /api/vaults/{vaultId}/jobs/{jobId}', { sub, params: { jobId, vaultId } });

  const putJob = (over: Record<string, unknown>) =>
    table.put({
      PK: 'VAULT#v1',
      SK: 'JOB#j1',
      id: 'j1',
      kind: 'export',
      status: 'running',
      createdAt: '2026-12-08T10:00:00.000Z',
      createdBy: 'u1',
      expiresAt: 1,
      ...over,
    });

  it('viewer sees a running job without url', async () => {
    putJob({});
    const res = await get('j1');
    expect(res).toEqual({
      status: 200,
      json: {
        job: { id: 'j1', kind: 'export', status: 'running', createdAt: '2026-12-08T10:00:00.000Z' },
      },
    });
  });

  it('a done export carries a fresh presigned GET of exports/{v}/{job}.zip as an attachment', async () => {
    const stats = { notes: 3, files: 1, skipped: 0, renamed: 0 };
    putJob({ status: 'done', stats, finishedAt: new Date().toISOString() });
    const res = await get('j1');
    expect(res.json.job).toMatchObject({ status: 'done', stats });
    const url = new URL(res.json.job.url);
    expect(url.pathname).toContain('/exports/v1/j1.zip');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-disposition')).toMatch(/^attachment;/);
  });

  it('a done folder export is named after the folder and reports it', async () => {
    putJob({ status: 'done', folder: 'Projects/Café notes', finishedAt: new Date().toISOString() });
    const res = await get('j1');
    expect(res.json.job.folder).toBe('Projects/Café notes');
    const cd = new URL(res.json.job.url).searchParams.get('response-content-disposition');
    expect(cd).toContain(`filename*=UTF-8''Caf%C3%A9%20notes.zip`);
    expect(cd).toContain('filename="Caf_ notes.zip"');
  });

  it('an export finished over a day ago (zip expired) has no url', async () => {
    putJob({ status: 'done', finishedAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
    expect((await get('j1')).json.job.url).toBeUndefined();
  });

  it('failed jobs show their error; imports never get a url', async () => {
    putJob({ kind: 'import', status: 'failed', error: 'invalid_archive' });
    const res = await get('j1');
    expect(res.json.job).toMatchObject({ status: 'failed', error: 'invalid_archive' });
    expect(res.json.job.url).toBeUndefined();
  });

  it('running and started over 16 min ago (crashed worker): failed with timeout, lock released', async () => {
    putJob({ startedAt: new Date(Date.now() - 17 * 60_000).toISOString() });
    table.put({ PK: 'VAULT#v1', SK: 'JOBLOCK#export', jobId: 'j1', expiresAt: 9e9 });
    const res = await get('j1');
    expect(res.json.job).toMatchObject({ status: 'failed', error: 'timeout' });
    expect(table.get('VAULT#v1', 'JOB#j1')).toMatchObject({ status: 'failed', error: 'timeout' });
    expect(table.get('VAULT#v1', 'JOBLOCK#export')).toBeUndefined();
  });

  it('running for less than 16 min: still running', async () => {
    putJob({ startedAt: new Date(Date.now() - 10 * 60_000).toISOString() });
    expect((await get('j1')).json.job.status).toBe('running');
  });

  it('unknown job, or a job id of another vault: 404 job_not_found; non-member 403', async () => {
    putJob({});
    expect(await get('nope')).toEqual({ status: 404, json: { error: 'job_not_found' } });
    expect(await get('j1', 'u1', 'v2')).toEqual({ status: 404, json: { error: 'job_not_found' } });
    expect((await get('j1', 'stranger')).status).toBe(403);
  });
});
