import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { SQSEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkNote, rpc, tool, type World, world } from './mcp-harness';

process.env.MOVE_FUNCTION_NAME = 'notes-move';
const { handler: indexer } = await import('../src/handlers/indexer');
const { mcpHooks, mcpLimits } = await import('../src/mcp/tools');
const { handler: moveFn } = await import('../src/jobs/move');
const { INSTRUCTIONS } = await import('../src/mcp/server');

/** MoveFn invocations: run the worker at once (default) or leave the job queued. */
const lambda = mockClient(LambdaClient);
let runMoves = true;

let w: World;
let consumed = 0;
beforeEach(() => {
  w = world();
  consumed = 0;
  mcpHooks.beforeWrite = async () => {};
  mcpHooks.now = () => new Date('2026-12-08T10:00:00Z');
  mcpHooks.sleep = async () => {};
  runMoves = true;
  lambda.reset();
  lambda.on(InvokeCommand).callsFake(async (input: { Payload: Uint8Array }) => {
    const event = JSON.parse(new TextDecoder().decode(input.Payload));
    if (runMoves) await moveFn(event, { getRemainingTimeInMillis: () => 900_000 } as never);
    return { StatusCode: 202 };
  });
});

/** Runs the indexer over the queued messages (search and tasks indexes). */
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

const body = async (id: string) =>
  (await call('GET /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: id } })).json as {
    body: string;
    version: number;
    updatedBy: string;
  };

const tombstone = (sub: string) => w.table.put({ PK: `USER#${sub}`, SK: 'DELETED', at: 'x' });

function secondVault(name: string, id = 'v2') {
  w.table.put({ PK: `VAULT#${id}`, SK: 'META', type: 'Vault', id, name, ownerId: 'u1' });
  w.table.put({
    PK: `VAULT#${id}`,
    SK: 'MEMBER#u1',
    GSI1PK: 'USER#u1',
    GSI1SK: `VAULT#${id}`,
    type: 'Member',
    vaultId: id,
    vaultName: name,
    role: 'owner',
    userId: 'u1',
  });
}

describe('tools/list', () => {
  it('tools/list: every tool with its annotations', async () => {
    const res = await rpc('tools/list');
    const tools = (
      res.json.result as {
        tools: { name: string; annotations?: Record<string, boolean>; inputSchema: unknown }[];
      }
    ).tools;
    const byName = new Map(tools.map((t) => [t.name, t]));
    const reads = [
      'list_libraries',
      'list_vaults',
      'list_notes',
      'read_note',
      'search_notes',
      'get_backlinks',
      'list_tags',
      'list_tasks',
      'list_prompts',
      'run_prompt',
      'read_attachment',
      'list_skills',
      'use_skill',
      'read_skill_file',
    ];
    const writes = [
      'save_prompt',
      'save_skill',
      'create_note',
      'update_note',
      'append_to_note',
      'set_task',
      'open_daily_note',
      'move_note',
      'move_folder',
      'create_board',
      'add_board_card',
      'update_board_card',
      'move_board_card',
      'link_board_task',
      'remove_board_card',
      'manage_board_column',
    ];
    reads.push('list_boards', 'read_board');
    expect([...byName.keys()].sort()).toEqual([...reads, ...writes].sort());
    for (const r of reads) expect(byName.get(r)?.annotations?.readOnlyHint).toBe(true);
    for (const w of writes.filter((w) => w !== 'update_note')) {
      expect(byName.get(w)?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
      });
    }
    // update_note replaces the whole body; a retry with the same version conflicts.
    expect(byName.get('update_note')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
  });
});

describe('list_libraries', () => {
  it("lists the caller's libraries with role and daily settings", async () => {
    const res = await tool('list_libraries', {}, 'u3');
    expect(res.isError).toBe(false);
    expect(res.json.libraries).toEqual([
      {
        id: 'v1',
        name: 'V',
        role: 'viewer',
        settings: expect.objectContaining({ dailyFolder: 'Journal' }),
      },
    ]);
  });

  it('a deleted account is refused', async () => {
    tombstone('u1');
    const res = await tool('list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/account.*deleted/i);
  });

  it('list_vaults, its old name, still answers with the same list under "vaults"', async () => {
    const res = await tool('list_vaults', {}, 'u3');
    expect(res.isError).toBe(false);
    expect(res.json.vaults).toEqual((await tool('list_libraries', {}, 'u3')).json.libraries);
    tombstone('u1');
    expect((await tool('list_vaults', {})).text).toMatch(/account.*deleted/i);
  });

  it('tools/list: list_vaults says it is the old name of list_libraries', async () => {
    const res = await rpc('tools/list');
    const tools = (res.json.result as { tools: { name: string; description: string }[] }).tools;
    const old = tools.find((t) => t.name === 'list_vaults');
    expect(old?.description).toMatch(/old name of list_libraries/i);
    expect(tools.find((t) => t.name === 'list_libraries')?.description).toMatch(/libraries/);
  });
});

describe('library argument', () => {
  it('accepts the id or the name, case-insensitively', async () => {
    await mkNote('a.md', 'x');
    for (const library of ['v1', 'V', 'v']) {
      const res = await tool('list_notes', { library });
      expect(res.isError).toBe(false);
      expect(res.json.notes.map((n: { path: string }) => n.path)).toEqual(['a.md']);
    }
  });

  it('tools/list: every tool but list_libraries/list_vaults takes "library", and "vault" as its old name', async () => {
    const res = await rpc('tools/list');
    const tools = (
      res.json.result as {
        tools: {
          name: string;
          inputSchema: { properties: Record<string, { description?: string }> };
        }[];
      }
    ).tools.filter((t) => t.name !== 'list_libraries' && t.name !== 'list_vaults');
    expect(tools.length).toBeGreaterThan(10);
    for (const t of tools) {
      expect(t.inputSchema.properties.library?.description, t.name).toMatch(/library/i);
      expect(t.inputSchema.properties.vault?.description, t.name).toMatch(/old name of "library"/i);
    }
  });

  it('"vault", the old name, still works on reads and writes', async () => {
    await mkNote('a.md', 'x');
    for (const vault of ['v1', 'V']) {
      const res = await tool('list_notes', { vault });
      expect(res.isError).toBe(false);
      expect(res.json.notes.map((n: { path: string }) => n.path)).toEqual(['a.md']);
    }
    const made = await tool('create_note', { vault: 'v1', path: 'b.md', body: 'hi' });
    expect(made.isError).toBe(false);
    expect((await tool('read_note', { vault: 'V', note: 'b' })).json.body).toBe('hi');
  });

  it('"library" wins over "vault" when both are given', async () => {
    await mkNote('a.md', 'x');
    const res = await tool('list_notes', { library: 'v1', vault: 'Work' });
    expect(res.isError).toBe(false);
    expect(res.json.vault).toEqual({ id: 'v1', name: 'V' });
  });

  it('neither "library" nor "vault": an error saying to pass "library"', async () => {
    const res = await tool('list_notes', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/pass "library"/);
  });

  it('unknown library: error listing the library names', async () => {
    const res = await tool('list_notes', { library: 'Work' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/No library "Work"/);
    expect(res.text).toMatch(/"V"/);
  });

  it('two libraries with the same name: error asking for the id', async () => {
    secondVault('v');
    const res = await tool('list_notes', { library: 'V' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/v1/);
    expect(res.text).toMatch(/v2/);
  });

  it('a library the caller is not a member of is refused', async () => {
    const res = await tool('list_notes', { library: 'v1' }, 'u9');
    expect(res.isError).toBe(true);
  });

  it('a deleted account is refused on library tools too', async () => {
    tombstone('u1');
    const res = await tool('list_notes', { library: 'v1' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/account.*deleted/i);
  });
});

describe('list_notes', () => {
  it('filters by folder (any depth) and tag', async () => {
    await mkNote('Projects/a.md', '#work alpha');
    await mkNote('Projects/Deep/b.md', 'beta');
    await mkNote('c.md', '#work gamma');
    const all = await tool('list_notes', { library: 'v1' });
    expect(all.json.notes).toHaveLength(3);
    expect(all.json.notes[0]).toEqual({
      id: expect.any(String),
      path: 'c.md',
      title: 'c',
      version: 1,
      tags: ['work'],
      updatedAt: expect.any(String),
    });
    const folder = await tool('list_notes', { library: 'v1', folder: 'projects/' });
    expect(folder.json.notes.map((n: { path: string }) => n.path)).toEqual([
      'Projects/a.md',
      'Projects/Deep/b.md',
    ]);
    const tag = await tool('list_notes', { library: 'v1', tag: '#Work' });
    expect(tag.json.notes.map((n: { path: string }) => n.path)).toEqual(['c.md', 'Projects/a.md']);
  });
});

describe('read_note and note references', () => {
  it('by id, by path (with or without .md, any case) and by title', async () => {
    const n = await mkNote('Projects/Plan.md', '# Plan\n#work');
    for (const note of [n.id, 'Projects/Plan.md', 'projects/plan', 'Plan', 'plan.md']) {
      const res = await tool('read_note', { library: 'v1', note }, 'u3');
      expect(res.isError).toBe(false);
      expect(res.json).toEqual(
        expect.objectContaining({
          id: n.id,
          path: 'Projects/Plan.md',
          title: 'Plan',
          version: 1,
          tags: ['work'],
          updatedAt: expect.any(String),
          body: '# Plan\n#work',
        }),
      );
      expect(res.json.truncated).toBeUndefined();
    }
  });

  it('an ambiguous title: error listing the candidate paths', async () => {
    await mkNote('a/Same.md');
    await mkNote('b/Same.md');
    const res = await tool('read_note', { library: 'v1', note: 'same' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('a/Same.md');
    expect(res.text).toContain('b/Same.md');
  });

  it('unknown note: an error that says how to find it', async () => {
    const res = await tool('read_note', { library: 'v1', note: 'Nope' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Nope/);
    expect(res.text).toMatch(/list_notes|search_notes/);
  });

  it('caps a huge body and says so', async () => {
    const n = await mkNote('big.md', 'x'.repeat(150_000));
    const res = await tool('read_note', { library: 'v1', note: n.id });
    expect(res.json.body).toHaveLength(100_000);
    expect(res.json.truncated).toBe(true);
    expect(res.json.totalChars).toBe(150_000);
  });
});

describe('search, backlinks, tags, tasks', () => {
  it('search_notes finds by text', async () => {
    const n = await mkNote('Ideas/Garden.md', 'tomatoes and basil');
    await mkNote('Other.md', 'nothing');
    await drain();
    const res = await tool('search_notes', { library: 'v1', query: 'basil' }, 'u3');
    expect(res.isError).toBe(false);
    expect(res.json.hits).toEqual([
      expect.objectContaining({ id: n.id, path: 'Ideas/Garden.md', snippet: expect.any(String) }),
    ]);
  });

  it('search_notes rejects a blank query', async () => {
    const res = await tool('search_notes', { library: 'v1', query: '  ' });
    expect(res.isError).toBe(true);
  });

  it('get_backlinks lists the notes linking here', async () => {
    await mkNote('Target.md', 'x');
    const src = await mkNote('Src.md', 'see [[Target]]');
    const res = await tool('get_backlinks', { library: 'v1', note: 'Target' });
    expect(res.json.notes.map((n: { id: string }) => n.id)).toEqual([src.id]);
  });

  it('list_tags counts tags', async () => {
    await mkNote('a.md', '#x #y');
    await mkNote('b.md', '#x');
    const res = await tool('list_tags', { library: 'v1' });
    expect(res.json.tags).toEqual([
      { tag: 'x', count: 2 },
      { tag: 'y', count: 1 },
    ]);
  });

  it('list_tasks filters by status (open by default)', async () => {
    const n = await mkNote('t.md', '- [ ] one\n- [x] two');
    await drain();
    const open = await tool('list_tasks', { library: 'v1' });
    expect(open.json.tasks).toEqual([
      { noteId: n.id, path: 't.md', title: 't', line: 1, text: 'one', done: false },
    ]);
    const all = await tool('list_tasks', { library: 'v1', status: 'all' });
    expect(all.json.tasks).toHaveLength(2);
    const done = await tool('list_tasks', { library: 'v1', status: 'done' });
    expect(done.json.tasks.map((t: { text: string }) => t.text)).toEqual(['two']);
  });
});

describe('save_prompt', () => {
  it('saves Prompts/<name>.md; list_prompts shows it with its description and arguments', async () => {
    const res = await tool('save_prompt', {
      library: 'v1',
      name: 'Cover letter',
      text: 'Write to {{company}} as {{role}}.',
      description: "The company's letter",
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({ path: 'Prompts/Cover letter.md', version: 1 }),
    );
    expect((await body(res.json.id)).body).toBe(
      "---\ndescription: 'The company''s letter'\n---\nWrite to {{company}} as {{role}}.",
    );
    const list = await tool('list_prompts', { library: 'v1' });
    expect(list.json.prompts).toEqual([
      expect.objectContaining({
        name: 'cover-letter',
        path: 'Prompts/Cover letter.md',
        description: "The company's letter",
        arguments: ['company', 'role'],
      }),
    ]);
  });

  it('a name may hold sub-folders; ".md" and a leading "Prompts/" are dropped', async () => {
    const res = await tool('save_prompt', {
      library: 'v1',
      name: 'Prompts/Jobs/Apply.md',
      text: 'Go',
    });
    expect(res.json).toEqual(expect.objectContaining({ path: 'Prompts/Jobs/Apply.md' }));
    expect((await body(res.json.id)).body).toBe('Go');
  });

  it('a taken name is an error, nothing is overwritten', async () => {
    const n = await mkNote('Prompts/Apply.md', 'keep');
    const res = await tool('save_prompt', { library: 'v1', name: 'apply', text: 'new' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/already a prompt/i);
    expect(res.text).toMatch(/update_note/);
    expect((await body(n.id)).body).toBe('keep');
  });

  it('an invalid name is an error', async () => {
    const res = await tool('save_prompt', { library: 'v1', name: '../x', text: 'x' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/name/i);
  });

  it('viewers cannot save prompts', async () => {
    const res = await tool('save_prompt', { library: 'v1', name: 'x', text: 'x' }, 'u3');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/editor/i);
  });
});

describe('create_note', () => {
  it('appends .md, goes through the normal create path (indexed, attributed)', async () => {
    const res = await tool(
      'create_note',
      { library: 'v1', path: 'Inbox/Idea', body: 'hi #t' },
      'u2',
    );
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({ path: 'Inbox/Idea.md', version: 1, tags: ['t'] }),
    );
    const stored = await body(res.json.id);
    expect(stored.body).toBe('hi #t');
    expect(stored.updatedBy).toBe('u2');
    expect(w.sent()).toContainEqual(expect.objectContaining({ noteId: res.json.id }));
  });

  it('a taken path is an error, nothing is overwritten', async () => {
    const n = await mkNote('Idea.md', 'keep');
    const res = await tool('create_note', { library: 'v1', path: 'idea.md', body: 'new' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/already exists/i);
    expect((await body(n.id)).body).toBe('keep');
  });

  it('an invalid path is an error', async () => {
    const res = await tool('create_note', { library: 'v1', path: '../x' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/path/i);
  });

  it('viewers cannot write', async () => {
    const res = await tool('create_note', { library: 'v1', path: 'x' }, 'u3');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/editor/i);
  });
});

describe('update_note', () => {
  it('saves with the expected version', async () => {
    const n = await mkNote('a.md', 'one');
    const res = await tool(
      'update_note',
      { library: 'v1', note: n.id, body: 'two', expected_version: 1 },
      'u2',
    );
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(expect.objectContaining({ id: n.id, version: 2 }));
    expect(await body(n.id)).toEqual(
      expect.objectContaining({ body: 'two', version: 2, updatedBy: 'u2' }),
    );
  });

  it('a stale version is a conflict that never overwrites', async () => {
    const n = await mkNote('a.md', 'one');
    await tool('update_note', { library: 'v1', note: n.id, body: 'two', expected_version: 1 });
    const res = await tool('update_note', {
      library: 'v1',
      note: 'a',
      body: 'mine',
      expected_version: 1,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/version 2/);
    expect(res.text).toMatch(/read_note/);
    expect((await body(n.id)).body).toBe('two');
  });

  it('expected_id: a note replaced at the same path since the read is refused', async () => {
    const old = await mkNote('a.md', 'one');
    await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: old.id } });
    const fresh = await mkNote('a.md', 'someone else');
    expect(fresh.id).not.toBe(old.id);
    const res = await tool('update_note', {
      library: 'v1',
      note: 'a.md',
      body: 'mine',
      expected_version: 1,
      expected_id: old.id,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/replaced since you read it; re-read it/);
    expect((await body(fresh.id)).body).toBe('someone else');
  });

  it('expected_id: the matching id saves', async () => {
    const n = await mkNote('a.md', 'one');
    const res = await tool('update_note', {
      library: 'v1',
      note: 'a',
      body: 'two',
      expected_version: 1,
      expected_id: n.id,
    });
    expect(res.isError).toBe(false);
    expect((await body(n.id)).body).toBe('two');
  });

  it('expected_id is in the schema; the description and instructions ask for it', async () => {
    const list = await rpc('tools/list');
    const upd = (
      list.json.result as {
        tools: { name: string; description: string; inputSchema: { properties: object } }[];
      }
    ).tools.find((t) => t.name === 'update_note');
    expect(upd?.inputSchema.properties).toHaveProperty('expected_id');
    expect(upd?.description).toMatch(/expected_id/);
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect((init.json.result as { instructions: string }).instructions).toMatch(/expected_id/);
  });

  it('a note longer than read_note shows is refused (its body was cut), nothing saved', async () => {
    const big = 'x'.repeat(100_001);
    const n = await mkNote('big.md', big);
    const res = await tool('update_note', {
      library: 'v1',
      note: n.id,
      body: 'x'.repeat(100_000),
      expected_version: 1,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/append_to_note/);
    expect(res.text).toMatch(/set_task/);
    expect(await body(n.id)).toEqual(expect.objectContaining({ body: big, version: 1 }));
  });

  it('a note of exactly the read_note cap can still be replaced', async () => {
    const n = await mkNote('edge.md', 'x'.repeat(100_000));
    const res = await tool('update_note', {
      library: 'v1',
      note: n.id,
      body: 'short',
      expected_version: 1,
    });
    expect(res.isError).toBe(false);
    expect((await body(n.id)).body).toBe('short');
  });

  it('viewers cannot write', async () => {
    const n = await mkNote('a.md', 'one');
    const res = await tool(
      'update_note',
      { library: 'v1', note: n.id, body: 'x', expected_version: 1 },
      'u3',
    );
    expect(res.isError).toBe(true);
    expect((await body(n.id)).body).toBe('one');
  });
});

describe('append_to_note', () => {
  it('appends with the default blank-line separator', async () => {
    const n = await mkNote('a.md', 'first\n');
    const res = await tool('append_to_note', { library: 'v1', note: 'a', text: 'second' });
    expect(res.isError).toBe(false);
    expect(res.json.version).toBe(2);
    expect((await body(n.id)).body).toBe('first\n\nsecond\n');
  });

  it('custom separator; an empty note just gets the text', async () => {
    const a = await mkNote('a.md', 'x');
    await tool('append_to_note', { library: 'v1', note: a.id, text: 'y', separator: ' | ' });
    expect((await body(a.id)).body).toBe('x | y');
    const b = await mkNote('b.md', '');
    await tool('append_to_note', { library: 'v1', note: b.id, text: 'only' });
    expect((await body(b.id)).body).toBe('only');
  });

  it('retries when the note changes between read and write', async () => {
    const n = await mkNote('a.md', 'one');
    let raced = false;
    mcpHooks.beforeWrite = async () => {
      if (raced) return;
      raced = true;
      await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
        params: { noteId: n.id },
        headers: { 'if-match': '"1"' },
        body: { body: 'one (edited)' },
      });
    };
    const res = await tool('append_to_note', { library: 'v1', note: n.id, text: 'two' });
    expect(res.isError).toBe(false);
    expect(res.json.version).toBe(3);
    expect((await body(n.id)).body).toBe('one (edited)\n\ntwo');
  });

  it('gives up after 3 conflicting attempts', async () => {
    const n = await mkNote('a.md', 'one');
    let v = 1;
    mcpHooks.beforeWrite = async () => {
      await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
        params: { noteId: n.id },
        headers: { 'if-match': `"${v}"` },
        body: { body: `edit ${v}` },
      });
      v += 1;
    };
    const res = await tool('append_to_note', { library: 'v1', note: n.id, text: 'two' });
    expect(res.isError).toBe(true);
    expect(v).toBe(4);
    expect((await body(n.id)).body).toBe('edit 3');
  });
});

describe('set_task', () => {
  it('checks a task', async () => {
    const n = await mkNote('t.md', '# T\n- [ ] buy milk\n');
    const res = await tool('set_task', {
      library: 'v1',
      note: 't',
      line: 2,
      text: 'buy milk',
      done: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(expect.objectContaining({ done: true, version: 2, changed: true }));
    expect((await body(n.id)).body).toBe('# T\n- [x] buy milk\n');
  });

  it('already in the wanted state: no-op success', async () => {
    const n = await mkNote('t.md', '- [x] done thing');
    const res = await tool('set_task', {
      library: 'v1',
      note: n.id,
      line: 1,
      text: 'done thing',
      done: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(expect.objectContaining({ done: true, version: 1, changed: false }));
  });

  it('stale text or a non-task line: error, nothing written', async () => {
    const n = await mkNote('t.md', '- [ ] new text\nplain');
    for (const [line, text] of [
      [1, 'old text'],
      [2, 'plain'],
      [9, 'x'],
    ] as const) {
      const res = await tool('set_task', { library: 'v1', note: n.id, line, text, done: true });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/list_tasks|read_note/);
    }
    expect((await body(n.id)).version).toBe(1);
  });
});

describe('open_daily_note', () => {
  it("creates today's note from the vault's template, then returns it", async () => {
    await mkNote('Templates/Daily.md', '# {{title}}\n{{date:dddd}}\n- [ ] ');
    await call('PATCH /api/vaults/{vaultId}', {
      body: { settings: { dailyTemplate: 'Templates/Daily.md' } },
    });
    const res = await tool('open_daily_note', { library: 'v1' }, 'u2');
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({
        created: true,
        path: 'Journal/2026-12-08.md',
        version: 1,
        body: '# 2026-12-08\nTuesday\n- [ ] ',
      }),
    );
    const again = await tool('open_daily_note', { library: 'v1' }, 'u3');
    expect(again.json).toEqual(
      expect.objectContaining({ created: false, id: res.json.id, version: 1 }),
    );
  });

  it("uses the caller's date when given; no template: empty note", async () => {
    const res = await tool('open_daily_note', { library: 'v1', date: '2026-01-31' });
    expect(res.json).toEqual(
      expect.objectContaining({ created: true, path: 'Journal/2026-01-31.md', body: '' }),
    );
    const bad = await tool('open_daily_note', { library: 'v1', date: '31/01/2026' });
    expect(bad.isError).toBe(true);
  });

  it('years before 1000 are refused, not read as 19xx', async () => {
    for (const date of ['0099-01-31', '0026-12-08', '0999-12-31']) {
      const res = await tool('open_daily_note', { library: 'v1', date });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/Invalid date/);
    }
    const ok = await tool('open_daily_note', { library: 'v1', date: '1000-01-01' });
    expect(ok.json).toEqual(expect.objectContaining({ path: 'Journal/1000-01-01.md' }));
  });

  it('a viewer can open an existing daily note but not create one', async () => {
    const res = await tool('open_daily_note', { library: 'v1' }, 'u3');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/editor/i);
  });
});

describe('move_note', () => {
  it('moves a note into an existing folder (by title), keeping its name and body', async () => {
    const n = await mkNote('Inbox/Idea.md', 'the idea');
    await mkNote('Projects/x.md');
    const res = await tool('move_note', { library: 'V', note: 'Idea', folder: 'projects' }, 'u2');
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({ id: n.id, path: 'Projects/Idea.md', version: 2, moved: true }),
    );
    const cur = await body(n.id);
    expect(cur).toMatchObject({ body: 'the idea', version: 2, updatedBy: 'u2' });
  });

  it("'' moves the note to the vault root; same folder is a no-op", async () => {
    const n = await mkNote('Inbox/Idea.md');
    const res = await tool('move_note', { library: 'v1', note: n.id, folder: '' });
    expect(res.json).toEqual(expect.objectContaining({ path: 'Idea.md', moved: true }));
    const same = await tool('move_note', { library: 'v1', note: n.id, folder: '/' });
    expect(same.json).toEqual(
      expect.objectContaining({ path: 'Idea.md', version: 2, moved: false }),
    );
  });

  it('a missing folder is folder_not_found, nothing moves', async () => {
    const n = await mkNote('Inbox/Idea.md');
    const res = await tool('move_note', { library: 'v1', note: n.id, folder: 'Nope' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/no folder "Nope"/i);
    expect((await body(n.id)).version).toBe(1);
  });

  it('a note with that name in the target folder: path_taken, friendly', async () => {
    const n = await mkNote('Inbox/Idea.md');
    await mkNote('Projects/idea.md');
    const res = await tool('move_note', { library: 'v1', note: n.id, folder: 'Projects' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/already a note .*Projects\/Idea\.md/i);
    expect((await body(n.id)).version).toBe(1);
  });

  it('viewers cannot move', async () => {
    const n = await mkNote('Inbox/Idea.md');
    await mkNote('Projects/x.md');
    const res = await tool('move_note', { library: 'v1', note: n.id, folder: 'Projects' }, 'u3');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/editor/i);
  });
});

describe('move_folder', () => {
  it('moves a folder and waits for the job: done with stats', async () => {
    const n = await mkNote('Projects/Old/Plan.md', 'plan');
    const res = await tool('move_folder', {
      library: 'v1',
      from: 'projects/old',
      to: 'Archive/Old',
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({
        status: 'done',
        from: 'Projects/Old',
        to: 'Archive/Old',
        moved: { notes: 1, files: 0 },
      }),
    );
    expect((await body(n.id)).version).toBe(2);
    const listed = await tool('list_notes', { library: 'v1' });
    expect(listed.json.notes.map((x: { path: string }) => x.path)).toEqual(['Archive/Old/Plan.md']);
  });

  it('renames a folder in place', async () => {
    await mkNote('Projects/Old/Plan.md');
    const res = await tool('move_folder', {
      library: 'v1',
      from: 'Projects/Old',
      to: 'Projects/New',
    });
    expect(res.json).toEqual(expect.objectContaining({ status: 'done', to: 'Projects/New' }));
  });

  it('still running after the wait: the job id and a check-back message', async () => {
    runMoves = false;
    mcpLimits.movePolls = 3;
    await mkNote('Old/a.md');
    const res = await tool('move_folder', { library: 'v1', from: 'Old', to: 'New' });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({ status: 'queued', jobId: expect.any(String) }),
    );
    expect(res.json.message).toMatch(/still moving/i);
    // Asking again with the same folders waits on that job instead of refusing.
    const again = await tool('move_folder', { library: 'v1', from: 'Old', to: 'New' });
    expect(again.json).toEqual(expect.objectContaining({ jobId: res.json.jobId }));
    // Another move meanwhile is refused.
    await mkNote('B/b.md');
    const other = await tool('move_folder', { library: 'v1', from: 'B', to: 'C' });
    expect(other.isError).toBe(true);
    expect(other.text).toMatch(/another folder move is still running/i);
    mcpLimits.movePolls = 20;
  });

  it('refusals: missing folder, taken target, into itself', async () => {
    await mkNote('A/B/x.md');
    await mkNote('C/y.md');
    const missing = await tool('move_folder', { library: 'v1', from: 'Nope', to: 'X' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/no folder "Nope"/i);
    const taken = await tool('move_folder', { library: 'v1', from: 'A', to: 'c' });
    expect(taken.isError).toBe(true);
    expect(taken.text).toMatch(/already exists at "c"/i);
    const inside = await tool('move_folder', { library: 'v1', from: 'A', to: 'A/B/Z' });
    expect(inside.isError).toBe(true);
    expect(inside.text).toMatch(/into itself/i);
  });

  it('viewers cannot move folders', async () => {
    await mkNote('A/x.md');
    const res = await tool('move_folder', { library: 'v1', from: 'A', to: 'B' }, 'u3');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/editor/i);
  });

  it('the instructions introduce My Assistant by its prompts and skills, prompts first', () => {
    expect(INSTRUCTIONS).toMatch(
      /^My Assistant \(assistant-mcp\.com\): the user's saved prompts and skills/,
    );
    expect(INSTRUCTIONS).toMatch(/save_prompt/);
    // Skills: use_skill when a request matches a skill's description.
    expect(INSTRUCTIONS).toMatch(/matches a skill's description, call use_skill/);
    expect(INSTRUCTIONS).toMatch(/read_skill_file/);
    expect(INSTRUCTIONS).toMatch(/save_skill/);
    expect(INSTRUCTIONS.indexOf('run_prompt')).toBeLessThan(
      INSTRUCTIONS.indexOf('expected_version'),
    );
    expect(INSTRUCTIONS).not.toMatch(/\bin Notes\b/);
  });

  it('the words that call My Assistant: "prompt" and "assistant", in English and Portuguese', async () => {
    for (const phrase of [
      'prompt apply',
      'assistant apply',
      'roda o prompt apply',
      'assistente apply',
      'meus prompts',
      'salva isso como prompt',
    ]) {
      expect(INSTRUCTIONS).toContain(phrase);
    }
    // Claude has its own "prompt" and is itself "the assistant": say which one is meant.
    expect(INSTRUCTIONS).toMatch(/not your own instructions/);
    expect(INSTRUCTIONS).toMatch(/this library, not you/);
    // The trigger paragraph comes before the details of any tool.
    expect(INSTRUCTIONS.indexOf('assistant apply')).toBeLessThan(
      INSTRUCTIONS.indexOf('Attachments:'),
    );

    const { tools } = (await rpc('tools/list')).json.result as {
      tools: { name: string; description: string }[];
    };
    const desc = (name: string) => tools.find((t) => t.name === name)?.description ?? '';
    expect(desc('run_prompt')).toMatch(/prompt apply/);
    expect(desc('run_prompt')).toMatch(/assistente apply/);
    expect(desc('list_prompts')).toMatch(/meus prompts/);
    expect(desc('save_prompt')).toMatch(/salva isso como prompt/);
  });

  it('the instructions mention the move tools; delete and share are still impossible', () => {
    expect(INSTRUCTIONS).toMatch(/move_note/);
    expect(INSTRUCTIONS).toMatch(/move_folder/);
    expect(INSTRUCTIONS).toMatch(/no tools to delete or share/i);
    expect(INSTRUCTIONS).not.toMatch(/no tools to delete, move/i);
  });
});
