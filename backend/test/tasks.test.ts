import type { SQSEvent } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkNote, type World, world } from './harness';

const { handler: indexer } = await import('../src/handlers/indexer');

let w: World;
let consumed = 0;
beforeEach(() => {
  w = world();
  consumed = 0;
});

async function drain() {
  for (let r = 0; r < 5; r++) {
    const msgs = w.sent().slice(consumed);
    if (!msgs.length) return;
    consumed += msgs.length;
    const res = await indexer({
      Records: msgs.map((m, i) => ({ messageId: `m${consumed}-${i}`, body: JSON.stringify(m) })),
    } as SQSEvent);
    expect(res.batchItemFailures).toEqual([]);
  }
}

const TASKS = 'GET /api/vaults/{vaultId}/tasks';
const tasks = async (status?: string, sub = 'u3') =>
  call(TASKS, { query: status === undefined ? undefined : { status }, sub });
const stored = () => JSON.parse(w.bucket.latest('vaults/v1/tasks/index.json') ?? 'null');

describe('tasks index (indexer)', () => {
  it('built with the search index; GET filters open (default), done, all', async () => {
    const a = await mkNote(
      'b/Alpha.md',
      '- [ ] one\n- [x] two\n```\n- [ ] code\n```\n  * [ ] three',
    );
    const b = await mkNote('a/Beta.md', 'no tasks here');
    const c = await mkNote('a/Gamma.md', '1. [X] done gamma');
    await drain();
    expect(Object.keys(stored().notes).sort()).toEqual([a.id, c.id].sort());
    expect(b.id).toBeDefined();

    const open = await tasks();
    expect(open.status).toBe(200);
    expect(open.json.tasks).toEqual([
      { noteId: a.id, path: 'b/Alpha.md', title: 'Alpha', line: 1, text: 'one', done: false },
      { noteId: a.id, path: 'b/Alpha.md', title: 'Alpha', line: 6, text: 'three', done: false },
    ]);
    const done = await tasks('done');
    expect(done.json.tasks.map((t: { text: string }) => t.text)).toEqual(['done gamma', 'two']);
    const all = await tasks('all');
    expect(
      all.json.tasks.map((t: { path: string; line: number }) => `${t.path}:${t.line}`),
    ).toEqual(['a/Gamma.md:1', 'b/Alpha.md:1', 'b/Alpha.md:2', 'b/Alpha.md:6']);
  });

  it('incremental: saves, renames, trash and restore update it', async () => {
    const a = await mkNote('A.md', '- [ ] a1');
    const b = await mkNote('B.md', '- [ ] b1');
    await drain();
    await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: a.id },
      headers: { 'if-match': '"1"' },
      body: { body: '- [x] a1\n- [ ] a2', path: 'Z/A2.md' },
    });
    await drain();
    let all = (await tasks('all')).json.tasks;
    expect(
      all.map((t: { path: string; text: string; done: boolean }) => [t.path, t.text, t.done]),
    ).toEqual([
      ['B.md', 'b1', false],
      ['Z/A2.md', 'a1', true],
      ['Z/A2.md', 'a2', false],
    ]);

    await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: b.id } });
    await drain();
    all = (await tasks('all')).json.tasks;
    expect(all.map((t: { noteId: string }) => t.noteId)).toEqual([a.id, a.id]);

    await call('POST /api/vaults/{vaultId}/trash/notes/{noteId}/restore', {
      params: { noteId: b.id },
    });
    await drain();
    all = (await tasks('all')).json.tasks;
    expect(all.map((t: { noteId: string }) => t.noteId)).toEqual([b.id, a.id, a.id]);
  });

  it('a vault with a search index but no tasks index gets one built', async () => {
    await mkNote('A.md', '- [ ] a');
    await drain();
    w.bucket.versions = w.bucket.versions.filter((x) => !x.Key.endsWith('tasks/index.json'));
    const b = await mkNote('B.md', '- [ ] b');
    await drain();
    expect(Object.keys(stored().notes)).toHaveLength(2);
    expect(stored().notes[b.id].tasks).toEqual([{ line: 1, text: 'b', done: false }]);
  });

  it('nothing is written for a vault being deleted', async () => {
    await mkNote('A.md', '- [ ] a');
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: 'x' });
    await drain();
    expect(stored()).toBeNull();
  });
});

describe('GET tasks', () => {
  it('missing index: empty list and a rebuild is requested', async () => {
    const res = await tasks();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ tasks: [] });
    expect(w.sent()).toEqual([{ vaultId: 'v1', op: 'rebuild' }]);
  });

  it('400 invalid_query for a bad status; 403 for a non-member', async () => {
    const res = await tasks('nope');
    expect(res.status).toBe(400);
    expect(res.json.error).toBe('invalid_query');
    expect((await tasks('all', 'zz')).status).toBe(403);
  });
});
