import type { Member } from './api';

/** memberKey of a pending invite (see the M7 section of api.ts). */
export const INVITE_KEY_PREFIX = 'invite:';
export const inviteKey = (email: string) => `${INVITE_KEY_PREFIX}${email}`;

const rank = (m: Member) => (m.role === 'owner' ? 0 : m.status === 'active' ? 1 : 2);
const label = (m: Member) => (m.status === 'active' ? (m.name ?? m.email) : m.email);

/** Member list order: the owner, then active members by name, then pending invites by email. */
export function sortMembers(members: readonly Member[]): Member[] {
  return [...members].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      label(a).localeCompare(label(b), undefined, { sensitivity: 'base' }) ||
      a.email.localeCompare(b.email),
  );
}
