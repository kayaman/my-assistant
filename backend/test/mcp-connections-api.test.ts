import { beforeEach, describe, expect, it } from 'vitest';
import { call, type World, world } from './harness';

const repo = await import('../src/repo/mcpConnections');

const H = 3600_000;
let w: World;
beforeEach(() => {
  w = world();
});

const ago = (ms: number) => new Date(Date.now() - ms);
const list = (sub = 'u1') => call('GET /api/mcp/connections', { sub });
const approve = (id: string, sub = 'u1') =>
  call('POST /api/mcp/connections/{connectionId}/approve', { params: { connectionId: id }, sub });
const revoke = (id: string, sub = 'u1') =>
  call('POST /api/mcp/connections/{connectionId}/revoke', { params: { connectionId: id }, sub });

describe('MCP connections API', () => {
  it('GET lists only the caller’s connections, pending first then newest first', async () => {
    await repo.ensurePending('u1', 'a-old', ago(5 * H));
    await repo.approve('u1', 'a-old', ago(5 * H));
    await repo.ensurePending('u1', 'a-new', ago(2 * H));
    await repo.approve('u1', 'a-new', ago(2 * H));
    const tp = ago(3 * H);
    await repo.ensurePending('u1', 'p', tp);
    await repo.ensurePending('u1', 'expired', ago(30 * H));
    await repo.ensurePending('u2', 'theirs', ago(H));
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.json.connections.map((c: { id: string }) => c.id)).toEqual(['p', 'a-new', 'a-old']);
    expect(res.json.connections[0]).toEqual({
      id: 'p',
      status: 'pending',
      createdAt: tp.toISOString(),
    });
  });

  it('GET with no connections is an empty list', async () => {
    expect((await list()).json).toEqual({ connections: [] });
  });

  it('approve -> 200 { connection } approved', async () => {
    await repo.ensurePending('u1', 'c1', ago(H));
    const res = await approve('c1');
    expect(res.status).toBe(200);
    expect(res.json.connection).toMatchObject({ id: 'c1', status: 'approved' });
    expect(res.json.connection.approvedAt).toEqual(expect.any(String));
    expect(w.table.get('USER#u1', 'MCPCONN#c1')?.status).toBe('approved');
  });

  it('revoke -> 200 { connection } revoked (pending or approved)', async () => {
    await repo.ensurePending('u1', 'c1', ago(H));
    await repo.ensurePending('u1', 'c2', ago(H));
    await approve('c2');
    expect((await revoke('c1')).json.connection).toMatchObject({ status: 'revoked' });
    const res = await revoke('c2');
    expect(res.status).toBe(200);
    expect(res.json.connection).toMatchObject({ id: 'c2', status: 'revoked' });
  });

  it('another user’s, unknown or malformed ids are 404 connection_not_found', async () => {
    await repo.ensurePending('u2', 'theirs', ago(H));
    for (const res of [
      await approve('theirs'),
      await revoke('theirs'),
      await approve('nope'),
      await approve('a#b'),
    ]) {
      expect(res.status).toBe(404);
      expect(res.json).toEqual({ error: 'connection_not_found' });
    }
    expect(w.table.get('USER#u2', 'MCPCONN#theirs')?.status).toBe('pending');
  });

  it('approving an expired pending connection is 409 connection_expired', async () => {
    await repo.ensurePending('u1', 'old', ago(25 * H));
    const res = await approve('old');
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'connection_expired' });
  });

  it('bad transitions are 409 connection_state', async () => {
    await repo.ensurePending('u1', 'c1', ago(H));
    await approve('c1');
    expect((await approve('c1')).json).toEqual({ error: 'connection_state' });
    await revoke('c1');
    const again = await revoke('c1');
    expect(again.status).toBe(409);
    expect(again.json).toEqual({ error: 'connection_state' });
    expect((await approve('c1')).status).toBe(409);
  });
});
