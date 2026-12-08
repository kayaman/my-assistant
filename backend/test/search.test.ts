import { GetObjectCommand, NoSuchKey, S3Client } from '@aws-sdk/client-s3';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import type { SearchRes } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.INDEX_QUEUE_URL = 'https://sqs.example/q.fifo';
const { handler } = await import('../src/handlers/api');
const { newIndex, serializeIndex, toDoc } = await import('../src/search/index');
const { clearSearchCache, searchCache } = await import('../src/search/query');

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const sqs = mockClient(SQSClient);

const ROUTE = 'GET /api/vaults/{vaultId}/search';

async function search(query: Record<string, string | undefined> | undefined, sub = 'u1') {
  const event = {
    routeKey: ROUTE,
    pathParameters: { vaultId: 'v1' },
    queryStringParameters: query,
    headers: {},
    isBase64Encoded: false,
    requestContext: {
      authorizer: { jwt: { claims: { sub, username: 'google_1' }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
}

const role = (r: string | null, sub = 'u1') =>
  ddb
    .on(GetCommand, { Key: { PK: 'VAULT#v1', SK: `MEMBER#${sub}` } })
    .resolves(r ? { Item: { role: r } } : {});

type Seed = { id: string; title: string; body: string; tags?: string[] };
const item = (n: Seed, over: Record<string, unknown> = {}) => ({
  PK: 'VAULT#v1',
  SK: `NOTE#${n.id}`,
  id: n.id,
  path: `Notes/${n.title}.md`,
  pathKey: `notes/${n.title.toLowerCase()}.md`,
  title: n.title,
  tags: n.tags ?? [],
  linkTargets: [],
  version: 4,
  updatedAt: '2026-12-07T00:00:00.000Z',
  updatedBy: 'u1',
  s3VersionId: `sv-${n.id}`,
  ...over,
});

/**
 * Index in S3 (ETag "e1"), Note items in DynamoDB (BatchGet) and bodies at their pinned
 * versions. `live` limits which notes still exist (default: all).
 */
function vault(notes: Seed[], live = notes.map((n) => n.id)) {
  const ms = newIndex();
  for (const n of notes) ms.add(toDoc(item(n), n.body));
  s3.on(GetObjectCommand, { Key: 'vaults/v1/search/index.json' }).resolves({
    Body: { transformToString: async () => serializeIndex(ms) },
    ETag: '"e1"',
  } as never);
  for (const n of notes) {
    s3.on(GetObjectCommand, {
      Key: `vaults/v1/notes/${n.id}.md`,
      VersionId: `sv-${n.id}`,
    }).resolves({ Body: { transformToString: async () => n.body } } as never);
  }
  ddb.on(BatchGetCommand).callsFake((input) => {
    const want = (input.RequestItems.T.Keys as { SK: string }[]).map((k) => k.SK);
    const items = notes
      .filter((n) => live.includes(n.id) && want.includes(`NOTE#${n.id}`))
      .map((n) => item(n));
    return { Responses: { T: items.reverse() } }; // BatchGet order is arbitrary
  });
}

const indexGets = () =>
  s3
    .commandCalls(GetObjectCommand)
    .filter((c) => c.args[0].input.Key === 'vaults/v1/search/index.json');

let clock = 1_000_000;
beforeEach(() => {
  ddb.reset();
  s3.reset();
  sqs.reset();
  sqs.on(SendMessageCommand).resolves({});
  clearSearchCache();
  clock += 60_000;
  searchCache.now = () => clock;
});

describe('GET search: access and validation', () => {
  it('a viewer may search', async () => {
    role('viewer');
    vault([{ id: 'n1', title: 'Hello', body: 'world' }]);
    const res = await search({ q: 'world' });
    expect(res.status).toBe(200);
    expect((res.json as SearchRes).hits.map((h) => h.note.id)).toEqual(['n1']);
  });

  it('a non-member gets 403 and the index is never read', async () => {
    role(null);
    vault([{ id: 'n1', title: 'Hello', body: 'world' }]);
    const res = await search({ q: 'world' });
    expect(res.status).toBe(403);
    expect(indexGets()).toHaveLength(0);
  });

  it.each([undefined, { q: '' }, { q: '   ' }, { limit: '5' }])(
    'missing or blank q is 400 invalid_query (%j)',
    async (query) => {
      role('viewer');
      const res = await search(query);
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'invalid_query' });
    },
  );

  it('clamps limit to 1..50 (default 20)', async () => {
    role('viewer');
    const notes = Array.from({ length: 60 }, (_, i) => ({
      id: `n${i}`,
      title: `Note ${i}`,
      body: 'common word',
    }));
    vault(notes);
    expect((await search({ q: 'common' })).json.hits).toHaveLength(20);
    expect((await search({ q: 'common', limit: '500' })).json.hits).toHaveLength(50);
    expect((await search({ q: 'common', limit: '0' })).json.hits).toHaveLength(1);
    expect((await search({ q: 'common', limit: 'abc' })).json.hits).toHaveLength(20);
  });
});

describe('GET search: results', () => {
  it('ranks a title hit above a body hit', async () => {
    role('viewer');
    vault([
      { id: 'body', title: 'Other', body: 'we saw a zebra at the zoo today' },
      { id: 'title', title: 'Zebra', body: 'striped animals' },
    ]);
    const res = await search({ q: 'zebra' });
    expect(res.json.hits.map((h: { note: { id: string } }) => h.note.id)).toEqual([
      'title',
      'body',
    ]);
    expect(res.json.hits[0].score).toBeGreaterThan(res.json.hits[1].score);
  });

  it('returns NoteMeta from the Note items, a plain-text snippet and highlight offsets', async () => {
    role('viewer');
    const long = `${'filler text '.repeat(40)}the **Quokka** smiles. ${'more filler '.repeat(40)}`;
    vault([{ id: 'n1', title: 'Animals', body: long, tags: ['fauna'] }]);
    const res = await search({ q: 'quokka' });
    const hit = (res.json as SearchRes).hits[0]!;
    expect(hit.note).toEqual({
      id: 'n1',
      path: 'Notes/Animals.md',
      title: 'Animals',
      tags: ['fauna'],
      version: 4,
      updatedAt: '2026-12-07T00:00:00.000Z',
      updatedBy: 'u1',
    });
    expect(hit.snippet).not.toContain('**');
    expect(hit.snippet.length).toBeLessThanOrEqual(162);
    expect(hit.highlights).toHaveLength(1);
    const [a, b] = hit.highlights[0]!;
    expect(hit.snippet.slice(a, b)).toBe('Quokka');
    // The body was read at the pinned version, never "latest".
    const bodyGet = s3
      .commandCalls(GetObjectCommand)
      .find((c) => c.args[0].input.Key === 'vaults/v1/notes/n1.md');
    expect(bodyGet?.args[0].input.VersionId).toBe('sv-n1');
  });

  it('prefix and fuzzy matching (fuzzy only for terms of 4+ chars)', async () => {
    role('viewer');
    vault([
      { id: 'n1', title: 'A', body: 'motorcycle maintenance' },
      { id: 'n2', title: 'B', body: 'cat' },
    ]);
    expect((await search({ q: 'moto' })).json.hits).toHaveLength(1);
    const typo = (await search({ q: 'maintenence' })).json.hits;
    expect(typo).toHaveLength(1);
    // The fuzzy match is highlighted too.
    const [a, b] = typo[0].highlights[0];
    expect(typo[0].snippet.slice(a, b)).toBe('maintenance');
    expect((await search({ q: 'cot' })).json.hits).toHaveLength(0); // too short for fuzzy
  });

  it('a short query over a huge note answers quickly (regression: quadratic snippets)', async () => {
    role('viewer');
    const words: string[] = [];
    let len = 0;
    for (let i = 0; len < 200_000; i++) {
      const w = `a${(i % 3000).toString(36)}`;
      words.push(w);
      len += w.length + 1;
    }
    vault([{ id: 'big', title: 'Big', body: words.join(' ') }]);
    await search({ q: 'zzz' }); // load and cache the index outside the measurement
    const t0 = performance.now();
    const res = await search({ q: 'a' });
    const ms = performance.now() - t0;
    const hit = (res.json as SearchRes).hits[0]!;
    expect(hit.note.id).toBe('big');
    expect(hit.highlights.length).toBeGreaterThan(10);
    expect(ms).toBeLessThan(1500); // quadratic took seconds; generous for loaded machines
  });

  it('skips notes deleted since they were indexed', async () => {
    role('viewer');
    vault(
      [
        { id: 'gone', title: 'Gone', body: 'shared term' },
        { id: 'here', title: 'Here', body: 'shared term' },
      ],
      ['here'],
    );
    const res = await search({ q: 'shared' });
    expect(res.json.hits.map((h: { note: { id: string } }) => h.note.id)).toEqual(['here']);
  });

  it('a vault without an index answers no hits and asks for a rebuild', async () => {
    role('viewer');
    s3.on(GetObjectCommand, { Key: 'vaults/v1/search/index.json' }).rejects(
      new NoSuchKey({ message: 'no', $metadata: {} }),
    );
    const res = await search({ q: 'anything' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ hits: [] });
    const sent = sqs.commandCalls(SendMessageCommand)[0]!.args[0].input;
    expect(JSON.parse(sent.MessageBody!)).toEqual({ vaultId: 'v1', op: 'rebuild' });
    expect(sent.MessageGroupId).toBe('v1');
  });
});

describe('warm index cache', () => {
  it('reuses the index for 5 s, then revalidates with the ETag', async () => {
    role('viewer');
    vault([{ id: 'n1', title: 'Hello', body: 'world' }]);
    await search({ q: 'world' });
    await search({ q: 'world' });
    expect(indexGets()).toHaveLength(1);

    clock += 5_001;
    s3.on(GetObjectCommand, { Key: 'vaults/v1/search/index.json', IfNoneMatch: '"e1"' }).rejects(
      Object.assign(new Error('not modified'), {
        name: 'NotModified',
        $metadata: { httpStatusCode: 304 },
      }),
    );
    const res = await search({ q: 'world' });
    expect(res.json.hits).toHaveLength(1);
    expect(indexGets()).toHaveLength(2);
    expect(indexGets()[1]!.args[0].input.IfNoneMatch).toBe('"e1"');

    // Revalidated just now: no new request for another 5 s.
    await search({ q: 'world' });
    expect(indexGets()).toHaveLength(2);
  });
});
