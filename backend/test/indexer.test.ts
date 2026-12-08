import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
const { handler } = await import('../src/handlers/indexer');
const { newIndex, parseIndex, serializeIndex, toDoc } = await import('../src/search/index');

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);

const noteItem = (v: string, id: string, over: Record<string, unknown> = {}) => ({
  PK: `VAULT#${v}`,
  SK: `NOTE#${id}`,
  type: 'Note',
  id,
  path: `Folder/${id}.md`,
  pathKey: `folder/${id}.md`,
  title: id,
  tags: [],
  linkTargets: [],
  version: 2,
  updatedAt: '2026-12-07T00:00:00.000Z',
  updatedBy: 'u1',
  s3VersionId: `sv-${id}`,
  ...over,
});

const body = (text: string, etag = '"e1"') =>
  ({ Body: { transformToString: async () => text }, ETag: etag }) as never;

/** An existing index in S3 for vault `v` holding `docs` [id, body]. */
function existingIndex(v: string, docs: [string, string][]) {
  const ms = newIndex();
  for (const [id, text] of docs) ms.add(toDoc(noteItem(v, id), text));
  s3.on(GetObjectCommand, { Key: `vaults/${v}/search/index.json` }).resolves(
    body(serializeIndex(ms)),
  );
}

const noIndex = (v: string) =>
  s3
    .on(GetObjectCommand, { Key: `vaults/${v}/search/index.json` })
    .rejects(new NoSuchKey({ message: 'nope', $metadata: {} }));

const withNote = (v: string, id: string, item: Record<string, unknown> | null) =>
  ddb
    .on(GetCommand, { Key: { PK: `VAULT#${v}`, SK: `NOTE#${id}` } })
    .resolves(item ? { Item: item } : {});

const withBody = (v: string, id: string, versionId: string, text: string) =>
  s3
    .on(GetObjectCommand, { Key: `vaults/${v}/notes/${id}.md`, VersionId: versionId })
    .resolves(body(text));

let seq = 0;
const record = (msg: unknown): SQSRecord =>
  ({
    messageId: `m${++seq}`,
    body: typeof msg === 'string' ? msg : JSON.stringify(msg),
    attributes: { MessageGroupId: (msg as { vaultId?: string }).vaultId ?? 'x' },
  }) as unknown as SQSRecord;
const run = (...records: SQSRecord[]) => handler({ Records: records } as SQSEvent);

/** The index the handler saved for vault `v`, deserialized. */
function savedIndex(v: string) {
  const put = s3
    .commandCalls(PutObjectCommand)
    .find((c) => c.args[0].input.Key === `vaults/${v}/search/index.json`);
  if (!put) throw new Error(`no index saved for ${v}`);
  return parseIndex(String(put.args[0].input.Body));
}
const ids = (ms: ReturnType<typeof newIndex>, q: string) =>
  ms
    .search(q)
    .map((r) => r.id)
    .sort();

/** Vault META, read before indexing and again right before saving. */
const withMeta = (v: string, meta: Record<string, unknown> | null) =>
  ddb
    .on(GetCommand, { Key: { PK: `VAULT#${v}`, SK: 'META' } })
    .resolves(meta ? { Item: { PK: `VAULT#${v}`, SK: 'META', id: v, ...meta } } : {});
const noteGets = () =>
  ddb.commandCalls(GetCommand).filter((c) => (c.args[0].input.Key as { SK: string }).SK !== 'META');

beforeEach(() => {
  ddb.reset();
  s3.reset();
  s3.on(PutObjectCommand).resolves({ VersionId: 'iv1' });
  // M9: every vault has an (empty) tasks index unless a test stubs that key itself.
  s3.on(GetObjectCommand).callsFake((input: { Key: string }) =>
    input.Key.endsWith('/tasks/index.json')
      ? body(JSON.stringify({ schema: 1, notes: {} }))
      : undefined,
  );
  // Every vault is live unless a test says otherwise.
  ddb.on(GetCommand, { Key: { SK: 'META' } }).resolves({ Item: { SK: 'META', name: 'V' } });
});

describe('indexer', () => {
  it('upsert: reads the Note item and its pinned body version, replaces the doc, saves', async () => {
    existingIndex('v1', [
      ['n1', 'old words here'],
      ['n2', 'other note'],
    ]);
    withNote('v1', 'n1', noteItem('v1', 'n1', { s3VersionId: 'sv5', title: 'Renamed' }));
    withBody('v1', 'n1', 'sv5', 'new zebra text');

    const res = await run(record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }));

    expect(res.batchItemFailures).toEqual([]);
    const get = s3
      .commandCalls(GetObjectCommand)
      .find((c) => c.args[0].input.Key === 'vaults/v1/notes/n1.md');
    expect(get?.args[0].input.VersionId).toBe('sv5');
    const ms = savedIndex('v1');
    expect(ids(ms, 'zebra')).toEqual(['n1']);
    expect(ids(ms, 'old')).toEqual([]);
    expect(ids(ms, 'renamed')).toEqual(['n1']);
    expect(ids(ms, 'other')).toEqual(['n2']);
    expect(ms.getStoredFields('n1')).toEqual({
      id: 'n1',
      title: 'Renamed',
      path: 'Folder/n1.md',
      tags: [],
    });
  });

  it('upsert of a note that is not indexed yet adds it', async () => {
    existingIndex('v1', [['n2', 'other note']]);
    withNote('v1', 'n1', noteItem('v1', 'n1', { tags: ['todo'] }));
    withBody('v1', 'n1', 'sv-n1', 'fresh **content** #todo');
    await run(record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }));
    const ms = savedIndex('v1');
    expect(ids(ms, 'fresh')).toEqual(['n1']);
    expect(ids(ms, 'todo')).toEqual(['n1']);
  });

  it('delete: discards the doc', async () => {
    existingIndex('v1', [
      ['n1', 'shared word'],
      ['n2', 'shared word'],
    ]);
    await run(record({ vaultId: 'v1', noteId: 'n1', op: 'delete' }));
    expect(ids(savedIndex('v1'), 'shared')).toEqual(['n2']);
    // A delete needs neither the Note item nor its body.
    expect(noteGets()).toHaveLength(0);
  });

  it('upsert of a note deleted since the message was sent discards it', async () => {
    existingIndex('v1', [['n1', 'gone soon']]);
    withNote('v1', 'n1', null);
    await run(record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }));
    expect(ids(savedIndex('v1'), 'gone')).toEqual([]);
  });

  it('rebuilds from every Note item when the vault has no index yet', async () => {
    noIndex('v1');
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'VAULT#v1', ':sk': 'NOTE#' } })
      .resolves({ Items: [noteItem('v1', 'n1'), noteItem('v1', 'n2'), noteItem('v1', 'n3')] });
    withBody('v1', 'n1', 'sv-n1', 'apples and pears');
    withBody('v1', 'n2', 'sv-n2', 'pears only');
    withBody('v1', 'n3', 'sv-n3', 'nothing');

    const res = await run(record({ vaultId: 'v1', noteId: 'n9', op: 'upsert' }));

    expect(res.batchItemFailures).toEqual([]);
    const ms = savedIndex('v1');
    expect(ids(ms, 'pears')).toEqual(['n1', 'n2']);
    expect(ms.documentCount).toBe(3);
  });

  it('rebuild reads the Note items consistently (it covers the batch’s upserts)', async () => {
    noIndex('v1');
    ddb.on(QueryCommand).resolves({ Items: [noteItem('v1', 'n1')] });
    withBody('v1', 'n1', 'sv-n1', 'x');
    await run(record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }));
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ExpressionAttributeValues).toEqual({ ':pk': 'VAULT#v1', ':sk': 'NOTE#' });
    expect(q.ConsistentRead).toBe(true);
  });

  it('rebuild: an unreadable body indexes that note by title, path and tags only', async () => {
    noIndex('v1');
    ddb.on(QueryCommand).resolves({
      Items: [
        noteItem('v1', 'n1'),
        noteItem('v1', 'n2', { title: 'Broken Platypus', tags: ['damaged'] }),
        noteItem('v1', 'n3'),
      ],
    });
    withBody('v1', 'n1', 'sv-n1', 'apples');
    s3.on(GetObjectCommand, { Key: 'vaults/v1/notes/n2.md' }).rejects(new Error('AccessDenied'));
    withBody('v1', 'n3', 'sv-n3', 'pears');

    const res = await run(record({ vaultId: 'v1', op: 'rebuild' }));

    expect(res.batchItemFailures).toEqual([]);
    const ms = savedIndex('v1');
    expect(ms.documentCount).toBe(3);
    expect(ids(ms, 'apples')).toEqual(['n1']);
    expect(ids(ms, 'pears')).toEqual(['n3']);
    expect(ids(ms, 'platypus')).toEqual(['n2']);
    expect(ids(ms, 'damaged')).toEqual(['n2']);
  });

  it('upsert: an unreadable body indexes title and path and does not fail the batch', async () => {
    existingIndex('v1', [['n1', 'old words here']]);
    withNote('v1', 'n1', noteItem('v1', 'n1', { title: 'Renamed', path: 'Zoo/Renamed.md' }));
    s3.on(GetObjectCommand, { Key: 'vaults/v1/notes/n1.md' }).rejects(new Error('timeout'));

    const res = await run(record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }));

    expect(res.batchItemFailures).toEqual([]);
    const ms = savedIndex('v1');
    expect(ids(ms, 'renamed')).toEqual(['n1']);
    expect(ids(ms, 'zoo')).toEqual(['n1']);
    expect(ids(ms, 'old')).toEqual([]);
  });

  it('rebuilds when the stored index is unreadable', async () => {
    s3.on(GetObjectCommand, { Key: 'vaults/v1/search/index.json' }).resolves(body('{not json'));
    ddb.on(QueryCommand).resolves({ Items: [noteItem('v1', 'n1')] });
    withBody('v1', 'n1', 'sv-n1', 'recovered');
    await run(record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }));
    expect(ids(savedIndex('v1'), 'recovered')).toEqual(['n1']);
  });

  it('a rebuild message forces a full rebuild', async () => {
    existingIndex('v1', [['stale', 'stale doc']]);
    ddb.on(QueryCommand).resolves({ Items: [noteItem('v1', 'n1')] });
    withBody('v1', 'n1', 'sv-n1', 'current');
    await run(record({ vaultId: 'v1', op: 'rebuild' }));
    const ms = savedIndex('v1');
    expect(ids(ms, 'stale')).toEqual([]);
    expect(ids(ms, 'current')).toEqual(['n1']);
  });

  it('groups by vault, saves each index once, and reports only the failed vault', async () => {
    existingIndex('v1', [['a', 'alpha']]);
    existingIndex('v2', [['b', 'beta']]);
    withNote('v1', 'a', noteItem('v1', 'a'));
    withBody('v1', 'a', 'sv-a', 'alpha again');
    withNote('v1', 'c', noteItem('v1', 'c'));
    withBody('v1', 'c', 'sv-c', 'gamma');
    s3.on(PutObjectCommand, { Key: 'vaults/v2/search/index.json' }).rejects(new Error('boom'));

    const r1 = record({ vaultId: 'v1', noteId: 'a', op: 'upsert' });
    const r2 = record({ vaultId: 'v2', noteId: 'b', op: 'delete' });
    const r3 = record({ vaultId: 'v1', noteId: 'c', op: 'upsert' });
    const r4 = record({ vaultId: 'v1', noteId: 'a', op: 'upsert' });
    const res = await run(r1, r2, r3, r4);

    expect(res.batchItemFailures).toEqual([{ itemIdentifier: r2.messageId }]);
    const v1Puts = s3
      .commandCalls(PutObjectCommand)
      .filter((c) => c.args[0].input.Key === 'vaults/v1/search/index.json');
    expect(v1Puts).toHaveLength(1);
    expect(ids(savedIndex('v1'), 'alpha')).toEqual(['a']);
    expect(ids(savedIndex('v1'), 'gamma')).toEqual(['c']);
    // n 'a' appeared twice in the batch but is read once.
    const aReads = ddb
      .commandCalls(GetCommand)
      .filter((c) => (c.args[0].input.Key as { SK: string }).SK === 'NOTE#a');
    expect(aReads).toHaveLength(1);
  });

  it('drops malformed messages instead of retrying them forever', async () => {
    const res = await run(record('not json'), record({ vaultId: 'v1', op: 'explode' }));
    expect(res.batchItemFailures).toEqual([]);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('tags the saved index so a lifecycle rule can expire its old versions', async () => {
    existingIndex('v1', [['n1', 'x']]);
    await run(record({ vaultId: 'v1', noteId: 'n1', op: 'delete' }));
    const put = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
    expect(put.Tagging).toBe('kind=search-index');
    expect(put.ContentType).toMatch(/^application\/json/);
  });
});

describe('indexer: vaults being deleted', () => {
  it('skips a vault marked deleting: no index read or write, messages acknowledged', async () => {
    withMeta('v1', { deleting: '2026-12-08T00:00:00.000Z' });
    const res = await run(
      record({ vaultId: 'v1', noteId: 'n1', op: 'upsert' }),
      record({ vaultId: 'v1', op: 'rebuild' }),
    );
    expect(res.batchItemFailures).toEqual([]);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
    const meta = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(meta).toMatchObject({ Key: { PK: 'VAULT#v1', SK: 'META' }, ConsistentRead: true });
  });

  it('skips a vault whose META is gone (already purged)', async () => {
    withMeta('v1', null);
    const res = await run(record({ vaultId: 'v1', op: 'rebuild' }));
    expect(res.batchItemFailures).toEqual([]);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('does not save when the vault started deleting while the index was being built', async () => {
    noIndex('v1');
    ddb
      .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: 'META' } })
      .resolvesOnce({ Item: { SK: 'META' } })
      .resolves({ Item: { SK: 'META', deleting: 'now' } });
    ddb.on(QueryCommand).resolves({ Items: [] });
    const res = await run(record({ vaultId: 'v1', op: 'rebuild' }));
    expect(res.batchItemFailures).toEqual([]);
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('other vaults in the batch are still indexed', async () => {
    withMeta('v1', { deleting: 'now' });
    existingIndex('v2', [['n1', 'x']]);
    await run(
      record({ vaultId: 'v1', noteId: 'n1', op: 'delete' }),
      record({ vaultId: 'v2', noteId: 'n1', op: 'delete' }),
    );
    expect(s3.commandCalls(PutObjectCommand).map((c) => c.args[0].input.Key)).toEqual([
      'vaults/v2/search/index.json',
    ]);
  });
});
