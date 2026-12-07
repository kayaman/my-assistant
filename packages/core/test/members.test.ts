import { describe, expect, it } from 'vitest';
import type { Member } from '../src/api';
import { inviteKey, sortMembers } from '../src/members';

const m = (over: Partial<Member> & Pick<Member, 'memberKey' | 'email'>): Member => ({
  role: 'viewer',
  status: 'active',
  ...over,
});

describe('sortMembers', () => {
  it('owner first, then active members by name, then invites by email', () => {
    const sorted = sortMembers([
      m({ memberKey: 'invite:zed@x.com', email: 'zed@x.com', status: 'invited' }),
      m({ memberKey: 'u3', email: 'c@x.com', name: 'carol' }),
      m({ memberKey: 'invite:amy@x.com', email: 'amy@x.com', status: 'invited', role: 'editor' }),
      m({ memberKey: 'u2', email: 'b@x.com', name: 'Bob', role: 'editor' }),
      m({ memberKey: 'u1', email: 'z@x.com', name: 'Zoe', role: 'owner' }),
    ]);
    expect(sorted.map((x) => x.memberKey)).toEqual([
      'u1',
      'u2',
      'u3',
      'invite:amy@x.com',
      'invite:zed@x.com',
    ]);
  });

  it('falls back to the email when a member has no name, and does not mutate its input', () => {
    const input = [
      m({ memberKey: 'u2', email: 'zz@x.com', name: 'Al' }),
      m({ memberKey: 'u3', email: 'bea@x.com' }),
    ];
    expect(sortMembers(input).map((x) => x.memberKey)).toEqual(['u2', 'u3']);
    expect(input[0]?.memberKey).toBe('u2');
    expect(sortMembers([...input].reverse()).map((x) => x.memberKey)).toEqual(['u2', 'u3']);
  });

  it('builds invite member keys', () => {
    expect(inviteKey('a@x.com')).toBe('invite:a@x.com');
  });
});
