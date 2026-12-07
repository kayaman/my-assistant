/**
 * Dev-only, in-memory members API for the mock server (mock/server.ts), with several pretend
 * users so sharing can be exercised by hand: inviting a known address adds them at once,
 * any other address becomes a pending invite. Only imported by the mock, never in production.
 */
import {
  INVITE_KEY_PREFIX,
  inviteKey,
  type Member,
  normalizeEmail,
  type Role,
  sortMembers,
} from '@notes/core';

export type MockUser = { id: string; email: string; name: string };

/** People who "have an account" in the mock. */
export const MOCK_USERS: MockUser[] = [
  { id: 'u-ana', email: 'ana@example.test', name: 'Ana Lima' },
  { id: 'u-priya', email: 'priya@example.test', name: 'Priya Natarajan' },
  { id: 'u-leo', email: 'leo@example.test', name: 'Leo Martins' },
  { id: 'u-kim', email: 'kim@example.test', name: 'Kim Park' },
];

type Seed = { members?: [userId: string, role: Role][]; invites?: [email: string, role: Role][] };
/** Who else is in the seeded vaults (mock/seed.ts); the dev user's own role comes from there. */
const SEED: Record<string, Seed> = {
  personal: { members: [['u-ana', 'editor']], invites: [['sam@example.test', 'viewer']] },
  team: {
    members: [
      ['u-priya', 'owner'],
      ['u-leo', 'viewer'],
    ],
  },
  shared: {
    members: [
      ['u-ana', 'owner'],
      ['u-kim', 'editor'],
    ],
  },
};

type Sharing = { members: Map<string, Role>; invites: Map<string, Role> };
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const err = (status: number, error: string) => json(status, { error });

export function createMockSharing(me: MockUser, users: MockUser[] = MOCK_USERS) {
  const people = new Map([me, ...users].map((u) => [u.id, u]));
  const byEmail = (email: string) => [...people.values()].find((u) => u.email === email);
  const state = new Map<string, Sharing>();

  /** The vault's sharing state; created on first use with the dev user in `myRole`. */
  function of(vaultId: string, myRole: Role): Sharing {
    let s = state.get(vaultId);
    if (!s) {
      const seed = SEED[vaultId] ?? {};
      s = {
        members: new Map([...(seed.members ?? []), [me.id, myRole]]),
        invites: new Map(seed.invites ?? []),
      };
      state.set(vaultId, s);
    }
    return s;
  }

  function active(userId: string, role: Role): Member {
    const u = people.get(userId);
    return {
      memberKey: userId,
      userId,
      email: u?.email ?? '',
      ...(u?.name ? { name: u.name } : {}),
      role,
      status: 'active',
    };
  }
  const invited = (email: string, role: Role): Member => ({
    memberKey: inviteKey(email),
    email,
    role,
    status: 'invited',
  });

  function list(s: Sharing): Member[] {
    return sortMembers([
      ...[...s.members].map(([id, role]) => active(id, role)),
      ...[...s.invites].map(([email, role]) => invited(email, role)),
    ]);
  }

  /**
   * /api/vaults/{vaultId}/members[/{memberKey}]. `rest` is what follows 'members';
   * `onLeave` runs when the dev user removes themself.
   */
  function handle(
    vaultId: string,
    myRole: Role,
    rest: string[],
    method: string,
    body: Record<string, unknown>,
    onLeave: () => void,
  ): Response {
    const s = of(vaultId, myRole);
    const isOwner = myRole === 'owner';
    const grant = body.role === 'editor' || body.role === 'viewer' ? body.role : undefined;
    const key = rest[0];

    if (key === undefined) {
      if (method === 'GET') return json(200, { members: list(s) });
      if (method !== 'POST') return err(404, 'not_found');
      if (!isOwner) return err(403, 'forbidden');
      const email = normalizeEmail(String(body.email ?? ''));
      if (!EMAIL_SHAPE.test(email)) return err(400, 'invalid_email');
      if (!grant) return err(400, 'invalid_body');
      const u = byEmail(email);
      if (u ? s.members.has(u.id) : s.invites.has(email)) return err(409, 'already_member');
      if (u) {
        s.members.set(u.id, grant);
        return json(201, active(u.id, grant));
      }
      s.invites.set(email, grant);
      return json(201, invited(email, grant));
    }

    const inviteEmail = key.startsWith(INVITE_KEY_PREFIX)
      ? normalizeEmail(key.slice(INVITE_KEY_PREFIX.length))
      : undefined;
    const self = key === me.id;

    if (method === 'PATCH') {
      if (!isOwner) return err(403, 'forbidden');
      if (!grant) return err(400, 'invalid_body');
      if (inviteEmail !== undefined) {
        if (!s.invites.has(inviteEmail)) return err(404, 'member_not_found');
        s.invites.set(inviteEmail, grant);
        return json(200, invited(inviteEmail, grant));
      }
      const role = s.members.get(key);
      if (!role) return err(404, 'member_not_found');
      if (role === 'owner') return err(409, 'owner_immutable');
      s.members.set(key, grant);
      return json(200, active(key, grant));
    }

    if (method === 'DELETE') {
      if (!isOwner && !self) return err(403, 'forbidden');
      if (inviteEmail !== undefined) {
        if (!s.invites.delete(inviteEmail)) return err(404, 'member_not_found');
        return new Response(null, { status: 204 });
      }
      const role = s.members.get(key);
      if (!role) return err(404, 'member_not_found');
      if (role === 'owner') return err(409, 'owner_immutable');
      s.members.delete(key);
      if (self) {
        state.delete(vaultId);
        onLeave();
      }
      return new Response(null, { status: 204 });
    }
    return err(404, 'not_found');
  }

  /** Pretend `email` signed in with Google: their pending invites become memberships. */
  function signIn(email: string): string {
    const e = normalizeEmail(email);
    let u = byEmail(e);
    if (!u) {
      u = { id: `u-${e.split('@')[0]}`, email: e, name: e.split('@')[0] ?? e };
      people.set(u.id, u);
    }
    let n = 0;
    for (const s of state.values()) {
      const role = s.invites.get(e);
      if (!role) continue;
      s.invites.delete(e);
      s.members.set(u.id, role);
      n++;
    }
    return `${e} signed in and accepted ${n} invite${n === 1 ? '' : 's'}`;
  }

  return { handle, signIn };
}
