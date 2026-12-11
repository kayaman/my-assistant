import type { Role, VaultSummary } from '@notes/core';
import { ApiError } from '../api';

/** Two letters for the avatar: first and last word of the name, else the email's first letter. */
export function initials(p: { name?: string; email: string }): string {
  const words = (p.name ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (first) {
    const last = words.length > 1 ? words.at(-1) : undefined;
    return `${first[0] ?? ''}${last?.[0] ?? ''}`.toUpperCase();
  }
  return (p.email.trim()[0] ?? '?').toUpperCase();
}

/**
 * Show the shared indicator when someone else can open the vault: it has more than one
 * member, or it belongs to someone else. `memberCount` is undefined until the list loads.
 */
export function isSharedVault(role: Role, memberCount: number | undefined): boolean {
  return role !== 'owner' || (memberCount ?? 0) > 1;
}

/** Friendly copy for errors from the members endpoints. */
export function sharingError(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'already_member':
        return 'That person already has access to this library or has a pending invite.';
      case 'owner_immutable':
        return 'The library owner’s access can’t be changed or removed.';
      case 'invalid_email':
        return 'That doesn’t look like an email address.';
      case 'member_not_found':
        return 'That person no longer has access. The list has been refreshed.';
      case 'busy':
        return 'The library is busy right now. Please try again.';
    }
    if (e.status === 403) return 'Only the library owner can manage who has access.';
    return `Something went wrong (${e.code}). Please try again.`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** The vault list once `leftId` is gone, and the vault to switch to. */
export function nextVaultAfterLeaving(
  vaults: VaultSummary[],
  leftId: string,
): { vaults: VaultSummary[]; next: string | undefined } {
  const rest = vaults.filter((v) => v.id !== leftId);
  return { vaults: rest, next: rest[0]?.id };
}

/** TanStack Query key of a vault's member list (Share dialog and shared badge). */
export const membersKey = (vaultId: string) => ['members', vaultId] as const;

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
};
