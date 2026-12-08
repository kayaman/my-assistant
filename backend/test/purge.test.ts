import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  DeleteObjectsCommand,
  type DeleteObjectsCommandInput,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandInput,
  S3Client,
} from '@aws-sdk/client-s3';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.PURGE_QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/111/purge';
const { handler, purgeLimits, FINAL_SWEEP_AFTER_MS } = await import('../src/handlers/purge');
const { UPLOAD_TTL } = await import('../src/repo/files');
const { batchRetry } = await import('../src/db/batch');
const { txRetry } = await import('../src/db/tx');
batchRetry.sleep = async () => {};
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const lambda = mockClient(LambdaClient);
const sqs = mockClient(SQSClient);
let table: FakeTable;
const HOUR = 3_600_000;

const FN_ARN = 'arn:aws:lambda:us-east-1:111:function:notes-dev-purge';
const ctx = (remainingMs = 900_000) => ({
  getRemainingTimeInMillis: () => remainingMs,
  invokedFunctionArn: FN_ARN,
});

type Obj = { Key: string; VersionId: string; marker?: boolean };
/** A fake versioned bucket: pages of `page` entries, deletions remove entries. */
function fakeBucket(objects: Obj[], page = 1000) {
  const live = [...objects];
  s3.on(ListObjectVersionsCommand).callsFake((input: ListObjectVersionsCommandInput) => {
    const all = live.filter((o) => o.Key.startsWith(input.Prefix ?? ''));
    const from = input.KeyMarker
      ? all.findIndex((o) => o.Key === input.KeyMarker && o.VersionId === input.VersionIdMarker) + 1
      : 0;
    const slice = all.slice(from, from + Math.min(page, input.MaxKeys ?? 1000));
    const truncated = from + slice.length < all.length;
    const last = slice[slice.length - 1];
    return {
      Versions: slice.filter((o) => !o.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
      DeleteMarkers: slice
        .filter((o) => o.marker)
        .map(({ Key, VersionId }) => ({ Key, VersionId })),
      IsTruncated: truncated,
      ...(truncated && last
        ? { NextKeyMarker: last.Key, NextVersionIdMarker: last.VersionId }
        : {}),
    };
  });
  s3.on(DeleteObjectsCommand).callsFake((input: DeleteObjectsCommandInput) => {
    for (const o of input.Delete?.Objects ?? []) {
      const i = live.findIndex((x) => x.Key === o.Key && x.VersionId === o.VersionId);
      if (i >= 0) live.splice(i, 1);
    }
    return {};
  });
  return live;
}

/** `deletingAgoMs`: how long ago the vault was marked deleting (default: long enough). */
function seedVault(v: string, deleting = true, deletingAgoMs = HOUR) {
  const at = Date.now() - deletingAgoMs;
  table.put({
    PK: `VAULT#${v}`,
    SK: 'META',
    id: v,
    ownerId: 'u1',
    ...(deleting ? { deleting: new Date(at).toISOString(), deletingAt: at } : {}),
  });
  table.put({ PK: `VAULT#${v}`, SK: 'NOTE#n1', id: 'n1' });
  table.put({ PK: `VAULT#${v}`, SK: 'NOTEVER#n1#00000001' });
  table.put({ PK: `VAULT#${v}`, SK: 'NOTEVER#n1#00000002' });
  table.put({ PK: `VAULT#${v}`, SK: 'PATH#a.md', noteId: 'n1' });
  table.put({ PK: `VAULT#${v}`, SK: 'FOLDER#a', path: 'a' });
  table.put({ PK: `VAULT#${v}`, SK: 'TAG#t#n1' });
  table.put({
    PK: `VAULT#${v}`,
    SK: 'LINK#n1#b',
    GSI1PK: `VAULT#${v}#LINK#b`,
    GSI1SK: 'NOTE#n1',
  });
  table.put({ PK: `VAULT#${v}`, SK: 'FILE#f1' });
  table.put({ PK: `VAULT#${v}`, SK: 'FILENAME#x.png', fileId: 'f1' });
  table.put({
    PK: `VAULT#${v}`,
    SK: 'MEMBER#u1',
    GSI1PK: 'USER#u1',
    GSI1SK: `VAULT#${v}`,
    role: 'owner',
  });
  table.put({ PK: `VAULT#${v}`, SK: 'INVITE#c@x.com', email: 'c@x.com', vaultId: v });
  table.put({ PK: 'INVITE#c@x.com', SK: `VAULT#${v}`, email: 'c@x.com', vaultId: v });
}

const partition = (v: string) => table.all().filter((i) => i.PK === `VAULT#${v}`);

beforeEach(() => {
  ddb.reset();
  s3.reset();
  lambda.reset();
  sqs.reset();
  table = fakeTable(ddb);
  lambda.on(InvokeCommand).resolves({ StatusCode: 202 });
  sqs.on(SendMessageCommand).resolves({});
});

describe('purge: DynamoDB', () => {
  it('deletes every item of the partition across pages, invites with their mirror, META last', async () => {
    seedVault('v1');
    seedVault('v2', false);
    fakeBucket([]);
    table.pageSize = 3;
    table.unprocessedOnce = [2]; // the first BatchWrite leaves 2 requests unprocessed

    const res = await handler({ vaultId: 'v1' }, ctx());

    expect(res).toMatchObject({ vaultId: 'v1', done: true });
    expect(partition('v1')).toEqual([]);
    expect(table.get('INVITE#c@x.com', 'VAULT#v1')).toBeUndefined();
    expect(table.all().filter((i) => i.GSI1PK === 'VAULT#v1#LINK#b')).toEqual([]);
    // Another vault (and the other vault's invite) is untouched.
    expect(partition('v2')).toHaveLength(12);
    expect(table.get('INVITE#c@x.com', 'VAULT#v2')).toBeDefined();
    // Consistent reads so nothing written just before the purge is missed.
    const q = ddb.calls().filter((c) => c.args[0].constructor.name === 'QueryCommand');
    expect(q.length).toBeGreaterThan(1);
    for (const c of q)
      expect((c.args[0].input as { ConsistentRead?: boolean }).ConsistentRead).toBe(true);
  });

  it('is idempotent: a second run (or a Lambda retry) is a no-op success', async () => {
    seedVault('v1');
    fakeBucket([]);
    await handler({ vaultId: 'v1' }, ctx());
    const res = await handler({ vaultId: 'v1' }, ctx());
    expect(res).toMatchObject({ done: true });
    expect(partition('v1')).toEqual([]);
  });

  it('refuses to purge a vault that is not marked deleting', async () => {
    seedVault('v1', false);
    fakeBucket([{ Key: 'vaults/v1/notes/n1.md', VersionId: 'a' }]);
    const res = await handler({ vaultId: 'v1' }, ctx());
    expect(res).toMatchObject({ done: false, skipped: 'vault_live' });
    expect(partition('v1')).toHaveLength(12);
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it('rejects a malformed payload', async () => {
    await expect(handler({ vaultId: '../x' } as never, ctx())).rejects.toThrow(/vaultId/);
    await expect(handler({} as never, ctx())).rejects.toThrow(/vaultId/);
  });
});

describe('purge: S3', () => {
  it('deletes every version and delete marker under vaults/{v}/, page by page', async () => {
    seedVault('v1');
    const objects: Obj[] = [];
    for (let i = 0; i < 1500; i++)
      objects.push({ Key: `vaults/v1/notes/n${i}.md`, VersionId: `a${i}` });
    for (let i = 0; i < 700; i++)
      objects.push({ Key: `vaults/v1/notes/n${i}.md`, VersionId: `m${i}`, marker: true });
    objects.push({ Key: 'vaults/v1/search/index.json', VersionId: 'i1' });
    objects.push({ Key: 'vaults/v10/notes/keep.md', VersionId: 'k' }); // another vault
    const bucket = fakeBucket(objects);

    const res = await handler({ vaultId: 'v1' }, ctx());

    expect(res).toMatchObject({ done: true });
    expect(bucket).toEqual([{ Key: 'vaults/v10/notes/keep.md', VersionId: 'k' }]);
    for (const c of s3.commandCalls(ListObjectVersionsCommand)) {
      expect(['vaults/v1/', 'exports/v1/', 'imports/v1/']).toContain(c.args[0].input.Prefix);
    }
    const deletes = s3.commandCalls(DeleteObjectsCommand).map((c) => c.args[0].input);
    for (const d of deletes) {
      expect(d.Bucket).toBe('B');
      expect(d.Delete?.Quiet).toBe(true);
      expect(d.Delete?.Objects?.length).toBeLessThanOrEqual(1000);
      for (const o of d.Delete?.Objects ?? []) expect(o.VersionId).toBeTruthy();
    }
    expect(deletes.reduce((n, d) => n + (d.Delete?.Objects?.length ?? 0), 0)).toBe(2201);
  });

  it("also deletes the vault's export and import zips (exports/{v}/, imports/{v}/), every version", async () => {
    seedVault('v1');
    const bucket = fakeBucket([
      { Key: 'exports/v1/j1.zip', VersionId: 'a' },
      { Key: 'exports/v1/j1.zip', VersionId: 'm', marker: true },
      { Key: 'imports/v1/j2.zip', VersionId: 'b' },
      { Key: 'imports/v1/j2.zip', VersionId: 'c' },
      { Key: 'exports/v10/j3.zip', VersionId: 'k' }, // another vault
      { Key: 'imports/v10/j4.zip', VersionId: 'k' },
    ]);

    const res = await handler({ vaultId: 'v1' }, ctx());

    expect(res).toMatchObject({ done: true });
    expect(bucket).toEqual([
      { Key: 'exports/v10/j3.zip', VersionId: 'k' },
      { Key: 'imports/v10/j4.zip', VersionId: 'k' },
    ]);
    const prefixes = s3.commandCalls(ListObjectVersionsCommand).map((c) => c.args[0].input.Prefix);
    expect(new Set(prefixes)).toEqual(new Set(['vaults/v1/', 'exports/v1/', 'imports/v1/']));
  });

  it('a DeleteObjects partial failure throws (Lambda retries; META stays for the retry)', async () => {
    seedVault('v1');
    fakeBucket([{ Key: 'vaults/v1/files/f1', VersionId: 'a' }]);
    s3.on(DeleteObjectsCommand).resolves({
      Errors: [{ Key: 'vaults/v1/files/f1', VersionId: 'a', Code: 'SlowDown' }],
    });
    await expect(handler({ vaultId: 'v1' }, ctx())).rejects.toThrow(/SlowDown/);
    expect(table.get('VAULT#v1', 'META')).toBeDefined();
  });

  it('finishes leftovers when META is already gone (retry after META was deleted)', async () => {
    table.put({ PK: 'VAULT#v1', SK: 'NOTE#stray' });
    const bucket = fakeBucket([{ Key: 'vaults/v1/notes/stray.md', VersionId: 'a' }]);
    const res = await handler({ vaultId: 'v1' }, ctx());
    expect(res).toMatchObject({ done: true });
    expect(partition('v1')).toEqual([]);
    expect(bucket).toEqual([]);
  });
});

describe('purge: large vaults', () => {
  it('re-invokes itself with a continuation when it runs low on time, keeping META', async () => {
    seedVault('v1');
    fakeBucket([{ Key: 'vaults/v1/notes/n1.md', VersionId: 'a' }]);
    table.pageSize = 2;
    let remaining = 900_000;
    const c = {
      getRemainingTimeInMillis: () => (remaining -= 400_000),
      invokedFunctionArn: FN_ARN,
    };

    const res = await handler({ vaultId: 'v1', hop: 2 }, c);

    expect(res).toMatchObject({ done: false, continued: true });
    const inv = lambda.commandCalls(InvokeCommand)[0]!.args[0].input;
    expect(inv.FunctionName).toBe(FN_ARN);
    expect(inv.InvocationType).toBe('Event');
    expect(JSON.parse(Buffer.from(inv.Payload as Uint8Array).toString())).toEqual({
      vaultId: 'v1',
      hop: 3,
    });
    expect(table.get('VAULT#v1', 'META')).toBeDefined();

    // The continuation picks up where it left off and completes.
    const done = await handler({ vaultId: 'v1', hop: 3 }, ctx());
    expect(done).toMatchObject({ done: true });
    expect(partition('v1')).toEqual([]);
  });

  it('gives up (throws, so the event reaches the failure destination) after too many hops', async () => {
    seedVault('v1');
    fakeBucket([]);
    await expect(handler({ vaultId: 'v1', hop: purgeLimits.maxHops + 1 }, ctx())).rejects.toThrow(
      /hops/,
    );
    expect(partition('v1')).toHaveLength(12);
  });
});

describe('purge: late writers (presigned uploads, in-flight index saves)', () => {
  it('waits out the presigned-upload lifetime plus a margin before finishing', () => {
    expect(FINAL_SWEEP_AFTER_MS).toBe((UPLOAD_TTL + 300) * 1000);
  });

  it('a recent deletion is swept but META stays and a final sweep is scheduled', async () => {
    seedVault('v1', true, 60_000); // marked a minute ago
    fakeBucket([{ Key: 'vaults/v1/notes/n1.md', VersionId: 'a' }]);

    const res = await handler({ vaultId: 'v1' }, ctx());

    expect(res).toMatchObject({ vaultId: 'v1', done: false, scheduled: true });
    expect(partition('v1').map((i) => i.SK)).toEqual(['META']);
    const msgs = sqs.commandCalls(SendMessageCommand).map((c) => c.args[0].input);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.QueueUrl).toBe('https://sqs.us-east-1.amazonaws.com/111/purge');
    expect(JSON.parse(String(msgs[0]?.MessageBody))).toEqual({ vaultId: 'v1' });
    // Due at deletingAt + FINAL_SWEEP_AFTER_MS (14 min from now), never past SQS's 15 min cap.
    const due = (FINAL_SWEEP_AFTER_MS - 60_000) / 1000;
    expect(msgs[0]?.DelaySeconds).toBeGreaterThanOrEqual(due);
    expect(msgs[0]?.DelaySeconds).toBeLessThanOrEqual(900);
  });

  it('the final sweep (an SQS record) re-lists every version, catching a late upload, then deletes META', async () => {
    seedVault('v1', true, 60_000);
    const bucket = fakeBucket([{ Key: 'vaults/v1/notes/n1.md', VersionId: 'a' }]);
    await handler({ vaultId: 'v1' }, ctx());
    expect(bucket).toEqual([]);

    // A presigned POST issued before the deletion lands; an in-flight indexer saves its index.
    bucket.push({ Key: 'vaults/v1/files/late', VersionId: 'b' });
    bucket.push({ Key: 'vaults/v1/search/index.json', VersionId: 'c' });
    // An export that was running when the vault was marked writes its zip.
    bucket.push({ Key: 'exports/v1/j9.zip', VersionId: 'd' });
    // Time passes: the vault was marked long enough ago.
    const meta = table.get('VAULT#v1', 'META');
    if (meta) meta.deletingAt = Date.now() - FINAL_SWEEP_AFTER_MS - 1000;

    const sqsEvent = {
      Records: [{ messageId: 'm1', body: JSON.stringify({ vaultId: 'v1' }) }],
    } as never;
    const res = await handler(sqsEvent, ctx());

    expect(res).toEqual([expect.objectContaining({ vaultId: 'v1', done: true })]);
    expect(bucket).toEqual([]);
    expect(partition('v1')).toEqual([]);
    expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(1); // only the first pass's
  });

  it('falls back to the ISO `deleting` mark when META has no deletingAt', async () => {
    seedVault('v1', true, 60_000);
    const meta = table.get('VAULT#v1', 'META');
    if (meta) delete meta.deletingAt;
    fakeBucket([]);
    const res = await handler({ vaultId: 'v1' }, ctx());
    expect(res).toMatchObject({ done: false, scheduled: true });
    expect(table.get('VAULT#v1', 'META')).toBeDefined();
  });
});
