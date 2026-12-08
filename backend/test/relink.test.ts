import { SendMessageCommand } from '@aws-sdk/client-sqs';
import type { Context, SQSEvent } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkNote, sqsMock, type World, world } from './harness';

const { handler: indexer } = await import('../src/handlers/indexer');
const { relinkLimits } = await import('../src/search/relink');

let w: World;
let consumed = 0;
beforeEach(() => {
  w = world();
  consumed = 0;
});

/** Feeds every message sent so far (and those the run sends) to the indexer. */
async function drain(rounds = 5) {
  for (let r = 0; r < rounds; r++) {
    const msgs = w.sent().slice(consumed);
    if (!msgs.length) return;
    consumed += msgs.length;
    const res = await indexer({
      Records: msgs.map((m, i) => ({ messageId: `m${consumed}-${i}`, body: JSON.stringify(m) })),
    } as SQSEvent);
    expect(res.batchItemFailures).toEqual([]);
  }
}

async function rename(id: string, version: number, path: string, body?: string, sub = 'u2') {
  const cur = await call('GET /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: id } });
  const res = await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
    params: { noteId: id },
    headers: { 'if-match': `"${version}"` },
    body: { body: body ?? cur.json.body, path },
    sub,
  });
  expect(res.status).toBe(200);
  return res.json;
}

const bodyOf = async (id: string) =>
  (await call('GET /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: id } })).json;

describe('enqueue on rename', () => {
  it('a path change enqueues a relink after the index upsert', async () => {
    const n = await mkNote('a/Foo.md', 'x');
    await rename(n.id, 1, 'b/Bar.md');
    expect(w.sent().at(-1)).toEqual({
      type: 'relink',
      vaultId: 'v1',
      noteId: n.id,
      fromPath: 'a/Foo.md',
      toPath: 'b/Bar.md',
      userId: 'u2',
    });
  });

  it('body-only saves and case-only renames do not', async () => {
    const n = await mkNote('a/Foo.md', 'x');
    await rename(n.id, 1, 'a/Foo.md', 'y');
    await rename(n.id, 2, 'A/foo.md');
    expect(w.sent().filter((m) => m.type === 'relink')).toEqual([]);
  });
});

describe('indexer relink', () => {
  it('rewrites title and path links in the sources as new versions by the renamer', async () => {
    const n = await mkNote('a/Foo.md', 'I am [[Foo]] myself');
    const s1 = await mkNote('s1.md', 'see [[Foo]], [[a/Foo|alias]] and [[foo#Head]]\n`[[Foo]]`');
    const s2 = await mkNote('s2.md', '```\n[[Foo]]\n```\n![[a/Foo.md]]');
    const other = await mkNote('o.md', 'nothing [[Else]]');
    await drain();
    await rename(n.id, 1, 'b/Bar.md');
    await drain();

    const a = await bodyOf(s1.id);
    expect(a.body).toBe('see [[Bar]], [[b/Bar|alias]] and [[Bar#Head]]\n`[[Foo]]`');
    expect(a.version).toBe(2);
    expect(a.updatedBy).toBe('u2');
    expect((await bodyOf(s2.id)).body).toBe('```\n[[Foo]]\n```\n![[b/Bar.md]]');
    // The renamed note links to itself: rewritten too.
    const self = await bodyOf(n.id);
    expect(self.body).toBe('I am [[Bar]] myself');
    expect(self.path).toBe('b/Bar.md');
    expect((await bodyOf(other.id)).version).toBe(1);
    // Backlinks follow (the sources' Link items were re-indexed by the saves).
    const bl = await call('GET /api/vaults/{vaultId}/notes/{noteId}/backlinks', {
      params: { noteId: n.id },
    });
    expect(bl.json.notes.map((x: { id: string }) => x.id).sort()).toEqual(
      [n.id, s1.id, s2.id].sort(),
    );
    // No loop: no relink besides the one rename.
    expect(w.sent().filter((m) => m.type === 'relink')).toHaveLength(1);
  });

  it('idempotent: a redelivered relink writes nothing', async () => {
    const n = await mkNote('Foo.md');
    const s = await mkNote('s.md', '[[Foo]]');
    await rename(n.id, 1, 'Bar.md');
    const msg = w.sent().at(-1);
    await drain();
    expect((await bodyOf(s.id)).version).toBe(2);
    const before = w.sent().length;
    await indexer({ Records: [{ messageId: 'again', body: JSON.stringify(msg) }] } as SQSEvent);
    expect((await bodyOf(s.id)).version).toBe(2);
    expect(w.sent().length).toBe(before);
  });

  it('a pure move only rewrites path links', async () => {
    const n = await mkNote('a/Foo.md');
    const s = await mkNote('s.md', '[[Foo]] [[a/Foo]]');
    await rename(n.id, 1, 'b/Foo.md');
    await drain();
    expect((await bodyOf(s.id)).body).toBe('[[Foo]] [[b/Foo]]');
  });

  it('retries a concurrent edit of a source with the fresh body', async () => {
    const n = await mkNote('Foo.md');
    const s = await mkNote('s.md', '[[Foo]]');
    await rename(n.id, 1, 'Bar.md');
    let raced = false;
    w.table.failWhen = (cmd, input) => {
      const items = (input.TransactItems ?? []) as { Update?: { Key: { SK: string } } }[];
      if (cmd === 'TransactWrite' && !raced && items[0]?.Update?.Key.SK === `NOTE#${s.id}`) {
        raced = true;
        // Someone else saves the source first.
        const cur = w.table.get('VAULT#v1', `NOTE#${s.id}`) as Record<string, unknown>;
        const sv = w.bucket.put(`vaults/v1/notes/${s.id}.md`, '[[Foo]] plus more');
        w.table.put({ ...cur, version: 2, s3VersionId: sv });
      }
      return undefined;
    };
    await drain();
    expect(raced).toBe(true);
    const got = await bodyOf(s.id);
    expect(got.body).toBe('[[Bar]] plus more');
    expect(got.version).toBe(3);
  });

  it('duplicate title: when another note won [[Foo]] before, bare links stay', async () => {
    await mkNote('a/Foo.md', 'the winner');
    const loser = await mkNote('c/Foo.md', 'the loser');
    const bare = await mkNote('s1.md', '[[Foo]]');
    const path = await mkNote('s2.md', '[[c/Foo]]');
    const mixed = await mkNote('s3.md', '[[Foo]] [[c/Foo]]');
    await rename(loser.id, 1, 'c/Bar.md');
    await drain();
    expect((await bodyOf(bare.id)).body).toBe('[[Foo]]');
    expect((await bodyOf(path.id)).body).toBe('[[c/Bar]]');
    // Cannot rewrite only some of its links with rewriteWikilinks: left alone.
    expect((await bodyOf(mixed.id)).body).toBe('[[Foo]] [[c/Foo]]');
  });

  it('duplicate title: when the renamed note was the winner, bare links follow it', async () => {
    const winner = await mkNote('a/Foo.md');
    await mkNote('c/Foo.md');
    const bare = await mkNote('s1.md', '[[Foo]]');
    await rename(winner.id, 1, 'a/Bar.md');
    await drain();
    expect((await bodyOf(bare.id)).body).toBe('[[Bar]]');
  });

  it('new title owned by another note: bare links become path links to the renamed note', async () => {
    await mkNote('Bar.md', 'the other Bar');
    const foo = await mkNote('Foo.md');
    const s = await mkNote('s.md', '[[Foo]] and [[Foo|alias]] and [[Foo.md]]');
    await rename(foo.id, 1, 'a/Bar.md');
    await drain();
    // [[Bar]] would resolve to the root Bar.md (lowest path), not the renamed note.
    expect((await bodyOf(s.id)).body).toBe('[[a/Bar]] and [[a/Bar|alias]] and [[a/Bar.md]]');
  });

  it('renamed to the root under a title another note wins: bare links are left alone', async () => {
    await mkNote('A/Bar.md', 'wins [[Bar]]');
    const foo = await mkNote('Foo.md');
    const s = await mkNote('s.md', '[[Foo]]');
    await rename(foo.id, 1, 'Bar.md');
    await drain();
    // Neither [[Bar]] (A/Bar.md) nor a path link can name a root note here.
    expect((await bodyOf(s.id)).body).toBe('[[Foo]]');
  });

  it('new title won at the new path: bare links stay bare', async () => {
    await mkNote('z/Bar.md', 'sorts after a/');
    const foo = await mkNote('Foo.md');
    const s = await mkNote('s.md', '[[Foo]]');
    await rename(foo.id, 1, 'a/Bar.md');
    await drain();
    expect((await bodyOf(s.id)).body).toBe('[[Bar]]');
  });

  it('a pure move that loses the title to another note: bare links follow as path links', async () => {
    await mkNote('c/Foo.md', 'the other Foo');
    const foo = await mkNote('b/Foo.md');
    const s = await mkNote('s.md', '[[Foo]] [[b/Foo]]');
    await rename(foo.id, 1, 'd/Foo.md');
    await drain();
    expect((await bodyOf(s.id)).body).toBe('[[d/Foo]] [[d/Foo]]');
  });

  it('a vault being deleted is skipped (messages acknowledged)', async () => {
    const n = await mkNote('Foo.md');
    const s = await mkNote('s.md', '[[Foo]]');
    await rename(n.id, 1, 'Bar.md');
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: 'x' });
    await drain();
    expect(w.table.get('VAULT#v1', `NOTE#${s.id}`)?.version).toBe(1);
  });

  it('stops with time to spare and continues in a new message with the remaining sources', async () => {
    const n = await mkNote('Foo.md');
    const srcs = [];
    for (let i = 0; i < 9; i++) srcs.push(await mkNote(`s${i}.md`, `[[Foo]] ${i}`));
    await drain();
    await rename(n.id, 1, 'Bar.md');
    const msg = w.sent().at(-1);
    expect(msg?.type).toBe('relink');
    const sentBefore = w.sent().length;

    // Plenty of time for the first few source saves, then under the reserve.
    let calls = 0;
    const ctx = {
      getRemainingTimeInMillis: () => (++calls <= 2 ? 60_000 : relinkLimits.reserveMs - 1),
    } as unknown as Context;
    const res = await indexer(
      { Records: [{ messageId: 'r1', body: JSON.stringify(msg) }] } as SQSEvent,
      ctx,
    );
    expect(res.batchItemFailures).toEqual([]);

    const saved = (await Promise.all(srcs.map((s) => bodyOf(s.id)))).filter((b) => b.version === 2);
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.length).toBeLessThan(srcs.length);
    expect(saved.length).toBeLessThanOrEqual(2 * relinkLimits.concurrency);

    const cont = w
      .sent()
      .slice(sentBefore)
      .filter((m) => m.type === 'relink');
    expect(cont).toHaveLength(1);
    expect(cont[0]).toMatchObject({
      type: 'relink',
      vaultId: 'v1',
      noteId: n.id,
      fromPath: 'Foo.md',
      toPath: 'Bar.md',
      userId: 'u2',
      hop: 1,
    });
    const rest = [...((cont[0]?.sources ?? []) as string[])].sort();
    const unsaved = (await Promise.all(srcs.map((s) => bodyOf(s.id))))
      .filter((b) => b.version === 1)
      .map((b) => b.id)
      .sort();
    expect(rest).toEqual(unsaved);
    // FIFO dedup: the continuation is not swallowed as a duplicate of the original message.
    const dedup = sqsMock
      .commandCalls(SendMessageCommand)
      .map((c) => c.args[0].input)
      .filter((i) => String(i.MessageBody).includes('"relink"'))
      .map((i) => i.MessageDeduplicationId);
    expect(new Set(dedup).size).toBe(dedup.length);

    // The continuation finishes the job.
    consumed = w.sent().length - 1;
    await drain();
    for (const s of srcs) expect((await bodyOf(s.id)).body).toMatch(/^\[\[Bar\]\] \d$/);
  });

  it('a relink failure fails only the relinks of that vault, not its co-batched index messages', async () => {
    const n = await mkNote('Foo.md');
    await mkNote('s.md', '[[Foo]]');
    const other = await mkNote('o.md', 'indexed');
    await drain();
    await rename(n.id, 1, 'Bar.md');
    const relinkMsg = w.sent().at(-1);
    w.table.failWhen = (cmd, input) =>
      cmd === 'Query' && input.IndexName === 'GSI1' ? new Error('throttled') : undefined;
    const later = { ...relinkMsg, fromPath: 'Bar.md', toPath: 'Baz.md' };
    const res = await indexer({
      Records: [
        { messageId: 'r1', body: JSON.stringify(relinkMsg) },
        {
          messageId: 'i1',
          body: JSON.stringify({ vaultId: 'v1', noteId: other.id, op: 'upsert' }),
        },
        { messageId: 'r2', body: JSON.stringify(later) },
      ],
    } as SQSEvent);
    // r2 must not overtake r1 (FIFO order of relinks); the index update is independent.
    expect(res.batchItemFailures.map((f) => f.itemIdentifier).sort()).toEqual(['r1', 'r2']);
    expect(w.bucket.keys()).toContain('vaults/v1/search/index.json');
  });

  it('malformed relink messages are dropped', async () => {
    const res = await indexer({
      Records: [{ messageId: 'bad', body: JSON.stringify({ type: 'relink', vaultId: 'v1' }) }],
    } as SQSEvent);
    expect(res.batchItemFailures).toEqual([]);
  });
});
