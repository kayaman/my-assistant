import type { Role, VaultSummary } from '@notes/core';
import { ApiError } from '../api';
import { t } from '../i18n';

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
        return t('dialogs.sharing.err.alreadyMember');
      case 'owner_immutable':
        return t('dialogs.sharing.err.ownerImmutable');
      case 'invalid_email':
        return t('dialogs.sharing.err.invalidEmail');
      case 'member_not_found':
        return t('dialogs.sharing.err.memberNotFound');
      case 'busy':
        return t('dialogs.sharing.err.busy');
    }
    if (e.status === 403) return t('dialogs.sharing.err.forbidden');
    return t('dialogs.sharing.err.other', { code: e.code });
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

/** "Owner", "Editor", "Viewer" in the current language (read at use time). */
export const ROLE_LABEL: Readonly<Record<Role, string>> = {
  get owner() {
    return t('dialogs.sharing.role.owner');
  },
  get editor() {
    return t('dialogs.sharing.role.editor');
  },
  get viewer() {
    return t('dialogs.sharing.role.viewer');
  },
};

/** The role as a lowercase word ("owner"), in the current language. */
export const roleWord = (role: Role): string => t(`dialogs.sharing.roleWord.${role}`);
