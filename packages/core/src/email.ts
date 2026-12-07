/**
 * Canonical form of an email address, used to match a vault invite
 * (typed by the inviter) against the verified email of a Google login.
 *
 * Both sides go through this function, so a looser rule matches more
 * invites, and a too-loose rule lets one mailbox claim another's invite.
 */
export function normalizeEmail(email: string): string {
  const e = email.trim().toLowerCase();
  // TODO(user): Gmail ignores dots and anything after '+' in the local part,
  // so 'a.b+notes@gmail.com' and 'ab@gmail.com' are the same inbox.
  // Decide whether invites should honor that (gmail.com / googlemail.com only),
  // then un-skip the two tests in test/email.test.ts.
  return e;
}
