import { beforeEach, describe, expect, it } from 'vitest';
import { type World, world } from './harness';

const repo = await import('../src/repo/mcpConnections');
const { HttpError } = await import('../src/http');

const T0 = new Date('2026-12-01T10:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const H = 3600_000;
const D = 24 * H;
const sec = (d: Date) => Math.floor(d.getTime() / 1000);

let w: World;
beforeEach(() => {
  w = world();
});

async function refusal(p: Promise<unknown>): Promise<{ status: number; error: string }> {
  try {
    await p;
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, error: err.error };
    throw err;
  }
  throw new Error('expected a refusal');
}

describe('mcp connections repo', () => {
  it('ensurePending creates a pending connection with a 24 h TTL', async () => {
    const r = await repo.ensurePending('u1', 'jti-1', T0);
    expect(r).toEqual({ ok: true, item: expect.objectContaining({ status: 'pending' }) });
    const item = w.table.get('USER#u1', 'MCPCONN#jti-1');
    expect(item).toMatchObject({
      id: 'jti-1',
      userId: 'u1',
      status: 'pending',
      createdAt: T0.toISOString(),
      expiresAt: sec(T0) + 24 * 3600,
    });
  });

  it('ensurePending keeps an existing live pending connection unchanged', async () => {
    await repo.ensurePending('u1', 'jti-1', T0);
    await repo.ensurePending('u1', 'jti-1', at(H));
    expect(w.table.get('USER#u1', 'MCPCONN#jti-1')?.createdAt).toBe(T0.toISOString());
  });

  it('ensurePending re-arms an expired pending connection', async () => {
    await repo.ensurePending('u1', 'jti-1', T0);
    const later = at(D + H);
    const r = await repo.ensurePending('u1', 'jti-1', later);
    expect(r.ok).toBe(true);
    expect(w.table.get('USER#u1', 'MCPCONN#jti-1')).toMatchObject({
      status: 'pending',
      createdAt: later.toISOString(),
      expiresAt: sec(later) + 24 * 3600,
    });
  });

  it('caps live pending connections at 10 per user; expired ones do not count', async () => {
    for (let i = 0; i < 10; i++) await repo.ensurePending('u1', `j${i}`, T0);
    expect(await repo.ensurePending('u1', 'j10', at(H))).toEqual({ ok: false, reason: 'too_many' });
    expect(w.table.get('USER#u1', 'MCPCONN#j10')).toBeUndefined();
    // Another user is unaffected.
    expect((await repo.ensurePending('u2', 'k0', at(H))).ok).toBe(true);
    // Once they expired (TTL not yet run), they no longer count.
    expect((await repo.ensurePending('u1', 'j10', at(D + H))).ok).toBe(true);
  });

  it('approve: pending -> approved with a 31 d TTL from createdAt', async () => {
    await repo.ensurePending('u1', 'jti-1', T0);
    const c = await repo.approve('u1', 'jti-1', at(H));
    expect(c).toMatchObject({ id: 'jti-1', status: 'approved', approvedAt: at(H).toISOString() });
    expect(w.table.get('USER#u1', 'MCPCONN#jti-1')?.expiresAt).toBe(sec(T0) + 31 * 24 * 3600);
  });

  it('approve refuses unknown, other users, expired pending and bad transitions', async () => {
    await repo.ensurePending('u1', 'jti-1', T0);
    expect(await refusal(repo.approve('u1', 'nope', T0))).toEqual({
      status: 404,
      error: 'connection_not_found',
    });
    expect(await refusal(repo.approve('u2', 'jti-1', T0))).toEqual({
      status: 404,
      error: 'connection_not_found',
    });
    expect(await refusal(repo.approve('u1', 'bad/id#x', T0))).toEqual({
      status: 404,
      error: 'connection_not_found',
    });
    expect(await refusal(repo.approve('u1', 'jti-1', at(D + 1)))).toEqual({
      status: 409,
      error: 'connection_expired',
    });
    await repo.approve('u1', 'jti-1', at(H));
    expect(await refusal(repo.approve('u1', 'jti-1', at(H)))).toEqual({
      status: 409,
      error: 'connection_state',
    });
  });

  it('revoke: pending or approved -> revoked with a 31 d TTL; twice is connection_state', async () => {
    await repo.ensurePending('u1', 'a', T0);
    await repo.ensurePending('u1', 'b', T0);
    await repo.approve('u1', 'b', at(H));
    const later = at(2 * H);
    expect(await repo.revoke('u1', 'a', later)).toMatchObject({
      status: 'revoked',
      revokedAt: later.toISOString(),
    });
    expect(await repo.revoke('u1', 'b', later)).toMatchObject({ status: 'revoked' });
    expect(w.table.get('USER#u1', 'MCPCONN#b')?.expiresAt).toBe(sec(later) + 31 * 24 * 3600);
    expect(await refusal(repo.revoke('u1', 'b', later))).toEqual({
      status: 409,
      error: 'connection_state',
    });
    expect(await refusal(repo.revoke('u1', 'zzz', later))).toEqual({
      status: 404,
      error: 'connection_not_found',
    });
  });

  it('touch sets lastUsedAt only on approved connections', async () => {
    await repo.ensurePending('u1', 'a', T0);
    await repo.touch('u1', 'a', at(H));
    expect(w.table.get('USER#u1', 'MCPCONN#a')?.lastUsedAt).toBeUndefined();
    await repo.approve('u1', 'a', at(H));
    await repo.touch('u1', 'a', at(2 * H));
    expect(w.table.get('USER#u1', 'MCPCONN#a')?.lastUsedAt).toBe(at(2 * H).toISOString());
    // Never creates an item.
    await repo.touch('u1', 'missing', at(2 * H));
    expect(w.table.get('USER#u1', 'MCPCONN#missing')).toBeUndefined();
  });

  it('list: pending first, then newest first; expired pending hidden', async () => {
    await repo.ensurePending('u1', 'old-pending', T0);
    await repo.ensurePending('u1', 'approved-1', at(2 * D));
    await repo.approve('u1', 'approved-1', at(2 * D));
    await repo.ensurePending('u1', 'approved-2', at(2 * D + H));
    await repo.approve('u1', 'approved-2', at(2 * D + H));
    await repo.ensurePending('u1', 'pending', at(2 * D + 2 * H));
    const list = await repo.listConnections('u1', at(2 * D + 3 * H));
    expect(list.map((c) => c.id)).toEqual(['pending', 'approved-2', 'approved-1']);
    expect(list[0]).not.toHaveProperty('userId');
    expect(list[0]).not.toHaveProperty('expiresAt');
  });

  it('deleteAll removes every connection of the user only', async () => {
    await repo.ensurePending('u1', 'a', T0);
    await repo.ensurePending('u1', 'b', T0);
    await repo.ensurePending('u2', 'c', T0);
    await repo.deleteAllConnections('u1');
    expect(w.table.all().filter((i) => String(i.SK).startsWith('MCPCONN#'))).toHaveLength(1);
    expect(w.table.get('USER#u2', 'MCPCONN#c')).toBeDefined();
  });
});
