import type { Member } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { ApiError, createApi, ForbiddenError, NotFoundError } from '../src/api';
import { mockFetch } from '../src/mock/server';
import { initials, isSharedVault, nextVaultAfterLeaving, sharingError } from '../src/sharing/model';

type Call = { path: string; init: RequestInit };

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetcher = async (path: string, init: RequestInit = {}) => {
    const call = { path, init };
    calls.push(call);
    return respond(call);
  };
  return { calls, fetcher };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const bob: Member = {
  memberKey: 'u2',
  userId: 'u2',
  email: 'bob@x.com',
  name: 'Bob',
  role: 'editor',
  status: 'active',
};

describe('sharing API client', () => {
  it('members GETs /members', async () => {
    const { calls, fetcher } = fakeFetch(() => json(200, { members: [bob] }));
    const res = await createApi(fetcher).members('v 1');
    expect(res).toEqual({ members: [bob] });
    expect(calls[0]!.path).toBe('/api/vaults/v%201/members');
    expect(calls[0]!.init.method ?? 'GET').toBe('GET');
  });

  it('invite POSTs the email and role as JSON', async () => {
    const { calls, fetcher } = fakeFetch(() => json(201, bob));
    const res = await createApi(fetcher).invite('v1', { email: 'bob@x.com', role: 'editor' });
    expect(res).toEqual(bob);
    expect(calls[0]!.path).toBe('/api/vaults/v1/members');
    expect(calls[0]!.init.method).toBe('POST');
    expect(new Headers(calls[0]!.init.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ email: 'bob@x.com', role: 'editor' });
  });

  it('changeRole PATCHes the URL-encoded member key', async () => {
    const { calls, fetcher } = fakeFetch(() =>
      json(200, {
        memberKey: 'invite:a@x.com',
        email: 'a@x.com',
        role: 'viewer',
        status: 'invited',
      }),
    );
    await createApi(fetcher).changeRole('v1', 'invite:a@x.com', { role: 'viewer' });
    expect(calls[0]!.path).toBe('/api/vaults/v1/members/invite%3Aa%40x.com');
    expect(calls[0]!.init.method).toBe('PATCH');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ role: 'viewer' });
  });

  it('removeMember DELETEs and resolves on 204', async () => {
    const { calls, fetcher } = fakeFetch(() => new Response(null, { status: 204 }));
    await expect(createApi(fetcher).removeMember('v1', 'u2')).resolves.toBeUndefined();
    expect(calls[0]!.path).toBe('/api/vaults/v1/members/u2');
    expect(calls[0]!.init.method).toBe('DELETE');
  });

  it('surfaces the 409 code so the dialog can explain it', async () => {
    const { fetcher } = fakeFetch(() => json(409, { error: 'already_member' }));
    await expect(
      createApi(fetcher).invite('v1', { email: 'bob@x.com', role: 'viewer' }),
    ).rejects.toMatchObject({ status: 409, code: 'already_member' });
  });
});

describe('sharing model', () => {
  it('initials from a name, else from the email', () => {
    expect(initials({ name: 'Ana Maria Souza', email: 'a@x.com' })).toBe('AS');
    expect(initials({ name: 'bob', email: 'b@x.com' })).toBe('B');
    expect(initials({ email: 'carol.d@x.com' })).toBe('C');
    expect(initials({ name: '  ', email: '' })).toBe('?');
  });

  it('a vault is shared when it has other members or my role is not owner', () => {
    expect(isSharedVault('owner', undefined)).toBe(false);
    expect(isSharedVault('owner', 1)).toBe(false);
    expect(isSharedVault('owner', 2)).toBe(true);
    expect(isSharedVault('viewer', undefined)).toBe(true);
    expect(isSharedVault('editor', 1)).toBe(true);
  });

  it('friendly copy for the sharing error codes', () => {
    expect(sharingError(new ApiError(409, 'already_member'))).toMatch(/already/i);
    expect(sharingError(new ApiError(409, 'owner_immutable'))).toMatch(/owner/i);
    expect(sharingError(new ApiError(400, 'invalid_email'))).toMatch(/email/i);
    expect(sharingError(new NotFoundError(404, 'member_not_found'))).toMatch(/no longer/i);
    expect(sharingError(new ForbiddenError(403, 'forbidden'))).toMatch(/owner/i);
    expect(sharingError(new ApiError(503, 'busy'))).toMatch(/try again/i);
    expect(sharingError(new Error('boom'))).toMatch(/boom/);
  });

  it('after leaving, picks another vault and drops the one left', () => {
    const vaults = [
      { id: 'a', name: 'A', role: 'owner' as const },
      { id: 'b', name: 'B', role: 'viewer' as const },
    ];
    expect(nextVaultAfterLeaving(vaults, 'b')).toEqual({ vaults: [vaults[0]], next: 'a' });
    expect(nextVaultAfterLeaving([vaults[1]!], 'b')).toEqual({ vaults: [], next: undefined });
  });
});

describe('mock sharing (multi-user)', () => {
  const api = createApi(mockFetch);

  it('lists the owner first, then members, then invites', async () => {
    const { members } = await api.members('personal');
    expect(members[0]).toMatchObject({
      role: 'owner',
      status: 'active',
      email: 'dev@example.test',
    });
    const statuses = members.map((m) => m.status);
    expect(statuses.lastIndexOf('active')).toBeLessThan(statuses.indexOf('invited'));
  });

  it('inviting someone with an account makes them active; a stranger is invited', async () => {
    const known = await api.invite('empty', { email: 'Ana@Example.test', role: 'editor' });
    expect(known).toMatchObject({ status: 'active', email: 'ana@example.test', role: 'editor' });
    const stranger = await api.invite('empty', { email: 'new@person.test', role: 'viewer' });
    expect(stranger).toEqual({
      memberKey: 'invite:new@person.test',
      email: 'new@person.test',
      role: 'viewer',
      status: 'invited',
    });
    await expect(
      api.invite('empty', { email: 'new@person.test', role: 'editor' }),
    ).rejects.toMatchObject({ status: 409, code: 'already_member' });
    await expect(
      api.invite('empty', { email: 'dev@example.test', role: 'editor' }),
    ).rejects.toMatchObject({ status: 409, code: 'already_member' });
    await expect(api.invite('empty', { email: 'nope', role: 'editor' })).rejects.toMatchObject({
      status: 400,
      code: 'invalid_email',
    });
  });

  it('changes roles and removes members and invites; the owner is immutable', async () => {
    const changed = await api.changeRole('empty', 'invite:new@person.test', { role: 'editor' });
    expect(changed.role).toBe('editor');
    const owner = (await api.members('empty')).members[0]!;
    await expect(
      api.changeRole('empty', owner.memberKey, { role: 'viewer' }),
    ).rejects.toMatchObject({ status: 409, code: 'owner_immutable' });
    await expect(api.removeMember('empty', owner.memberKey)).rejects.toMatchObject({
      status: 409,
      code: 'owner_immutable',
    });
    await api.removeMember('empty', 'invite:new@person.test');
    const keys = (await api.members('empty')).members.map((m) => m.memberKey);
    expect(keys).not.toContain('invite:new@person.test');
  });

  it('a viewer sees the list but cannot manage it, and can leave', async () => {
    const { members } = await api.members('shared');
    const others = members.filter((m) => m.email !== 'dev@example.test');
    await expect(
      api.invite('shared', { email: 'x@y.test', role: 'viewer' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(api.removeMember('shared', others[0]!.memberKey)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const mine = members.find((m) => m.email === 'dev@example.test')!;
    await api.removeMember('shared', mine.memberKey);
    expect((await api.me()).vaults.map((v) => v.id)).not.toContain('shared');
  });
});
