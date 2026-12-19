import { beforeEach, describe, expect, it } from 'vitest';
import { rpc, token, tool, type World, world } from './mcp-harness';

const { mcpHooks } = await import('../src/mcp/tools');
const repo = await import('../src/repo/mcpConnections');

const T0 = new Date('2026-12-08T10:00:00.000Z');
const MIN = 60_000;
let now = T0;

let w: World;
beforeEach(() => {
  w = world();
  now = T0;
  mcpHooks.beforeWrite = async () => {};
  mcpHooks.now = () => now;
});

/** tools/call with a token whose origin_jti is `jti` (null: no origin_jti claim). */
async function callAs(jti: string | null, name: string, args: Record<string, unknown>, sub = 'u1') {
  const bearer = token({ sub, origin_jti: jti ?? undefined });
  const res = await rpc('tools/call', { name, arguments: args }, { bearer });
  expect(res.status).toBe(200);
  const result = res.json.result as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError === true, text: result.content.map((c) => c.text).join('\n') };
}

const conns = () => w.table.all().filter((i) => String(i.SK).startsWith('MCPCONN#'));
const conn = (id: string, sub = 'u1') => w.table.get(`USER#${sub}`, `MCPCONN#${id}`);

describe('MCP connection approval', () => {
  it('an unknown connection becomes pending and tools explain how to approve it', async () => {
    const res = await callAs('jti-new', 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/approv/i);
    expect(res.text).toMatch(/Settings → Claude connections/);
    expect(res.text).toContain('Configurações → Conexões do Claude');
    expect(conn('jti-new')).toMatchObject({ status: 'pending', createdAt: T0.toISOString() });
  });

  it('a pending connection keeps being refused and is not duplicated', async () => {
    await callAs('jti-p', 'list_libraries', {});
    now = new Date(T0.getTime() + 10 * MIN);
    const res = await callAs('jti-p', 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/waiting for your approval/);
    expect(conns()).toHaveLength(1);
    expect(conn('jti-p')?.createdAt).toBe(T0.toISOString());
  });

  it('a refused call runs nothing (no note is created)', async () => {
    const res = await callAs('jti-w', 'create_note', { library: 'v1', path: 'x.md', body: 'hi' });
    expect(res.isError).toBe(true);
    expect(w.table.all().filter((i) => String(i.SK).startsWith('NOTE#'))).toHaveLength(0);
  });

  it('an approved connection works and records lastUsedAt at most every 5 minutes', async () => {
    await callAs('jti-a', 'list_libraries', {});
    await repo.approve('u1', 'jti-a', T0);
    const res = await callAs('jti-a', 'list_libraries', {});
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text).libraries[0].id).toBe('v1');
    expect(conn('jti-a')?.lastUsedAt).toBe(T0.toISOString());
    now = new Date(T0.getTime() + 2 * MIN);
    await callAs('jti-a', 'list_libraries', {});
    expect(conn('jti-a')?.lastUsedAt).toBe(T0.toISOString());
    now = new Date(T0.getTime() + 6 * MIN);
    await callAs('jti-a', 'list_libraries', {});
    expect(conn('jti-a')?.lastUsedAt).toBe(now.toISOString());
  });

  it('a lastUsedAt write failure does not fail the tool', async () => {
    await callAs('jti-f', 'list_libraries', {});
    await repo.approve('u1', 'jti-f', T0);
    w.table.failWhen = (cmd, input) =>
      cmd === 'Update' && String(input.UpdateExpression).includes('lastUsedAt')
        ? new Error('boom')
        : undefined;
    const res = await callAs('jti-f', 'list_libraries', {});
    expect(res.isError).toBe(false);
  });

  it('a revoked connection is refused with re-connect instructions', async () => {
    await callAs('jti-r', 'list_libraries', {});
    await repo.approve('u1', 'jti-r', T0);
    await repo.revoke('u1', 'jti-r', T0);
    const res = await callAs('jti-r', 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/revoked/);
    expect(res.text).toMatch(/re-add the connector/);
    expect(conn('jti-r')?.status).toBe('revoked');
  });

  it('a token without origin_jti cannot be verified; nothing is stored', async () => {
    const res = await callAs(null, 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/can't be verified/);
    expect(conns()).toHaveLength(0);
  });

  it('more than 10 pending connections are refused without storing another', async () => {
    for (let i = 0; i < 10; i++) await callAs(`jti-${i}`, 'list_libraries', {});
    const res = await callAs('jti-10', 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/too many connections are waiting for approval/);
    expect(res.text).toMatch(/revoke the ones you don't recognise/);
    expect(conn('jti-10')).toBeUndefined();
  });

  it('an expired pending connection is re-armed by its next call', async () => {
    await callAs('jti-e', 'list_libraries', {});
    now = new Date(T0.getTime() + 25 * 60 * MIN);
    const res = await callAs('jti-e', 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(conn('jti-e')?.createdAt).toBe(now.toISOString());
    await repo.approve('u1', 'jti-e', now);
    expect((await callAs('jti-e', 'list_libraries', {})).isError).toBe(false);
  });

  it('a deleted account gets the account_deleted text and no pending connection', async () => {
    w.table.put({ PK: 'USER#u1', SK: 'DELETED', at: 'x' });
    const res = await callAs('jti-d', 'list_libraries', {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/account has been deleted/);
    expect(conns()).toHaveLength(0);
  });

  it('connections are per user', async () => {
    await callAs('shared', 'list_libraries', {}, 'u1');
    await repo.approve('u1', 'shared', T0);
    const res = await callAs('shared', 'list_libraries', {}, 'u2');
    expect(res.isError).toBe(true);
    expect(conn('shared', 'u2')?.status).toBe('pending');
  });

  it('initialize and tools/list work before approval and store nothing', async () => {
    const bearer = token({ origin_jti: 'jti-l' });
    const init = await rpc(
      'initialize',
      {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
      { bearer },
    );
    expect(init.status).toBe(200);
    expect((init.json.result as { instructions: string }).instructions).toMatch(
      /Claude connections/,
    );
    const list = await rpc('tools/list', {}, { bearer });
    expect((list.json.result as { tools: unknown[] }).tools.length).toBeGreaterThan(5);
    expect(conns()).toHaveLength(0);
  });

  it("the harness's tool() runs as an approved connection", async () => {
    const res = await tool('list_libraries', {});
    expect(res.isError).toBe(false);
    expect(conn('conn-u1')?.status).toBe('approved');
  });
});
