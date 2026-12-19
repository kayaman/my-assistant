/**
 * Account deletion (DELETE /api/me, packages/core/src/api.ts "Account deletion"): the rules
 * the dialog applies, and how a session ends once the account is gone.
 */
import type { Me, VaultSummary } from '@notes/core';
import { notifyAccountDeleted } from './accountEvents';
import { type Api, ConfirmMismatchError } from './api';
import { clearAllDrafts, type KeyedStorage, removeKeysWithPrefix } from './drafts';
import { t } from './i18n';
import { wipeOffline } from './offline/session';

export { notifyAccountDeleted, onAccountDeleted } from './accountEvents';

/** The server compares case-insensitively; spaces around a pasted address don't count. */
export function confirmMatches(typed: string, email: string): boolean {
  const t = typed.trim().toLowerCase();
  return t !== '' && t === email.trim().toLowerCase();
}

/** Owned vaults are deleted for every member; vaults shared with the user are just left. */
export function vaultsAffectedByDeletion(me: Me): { owned: VaultSummary[]; left: VaultSummary[] } {
  return {
    owned: me.vaults.filter((v) => v.role === 'owner'),
    left: me.vaults.filter((v) => v.role !== 'owner'),
  };
}

export type DeletionOutcome =
  | { kind: 'deleted' }
  | { kind: 'mismatch' }
  | { kind: 'error'; message: string };

/** Sends the deletion; on success every listener learns the account is gone. */
export async function submitDeletion(
  client: Pick<Api, 'deleteAccount'>,
  typed: string,
): Promise<DeletionOutcome> {
  try {
    await client.deleteAccount(typed.trim());
  } catch (e) {
    if (e instanceof ConfirmMismatchError) return { kind: 'mismatch' };
    const detail = e instanceof Error ? e.message : String(e);
    return { kind: 'error', message: t('landing.account.deleteFailed', { detail }) };
  }
  notifyAccountDeleted();
  return { kind: 'deleted' };
}

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const DELETED_KEY = 'notes.accountDeleted';
/** Every key this app writes to localStorage starts with this (drafts, pane and tree state). */
const APP_PREFIX = 'notes.';

/** The signed-out screen shows "Your account was deleted" while this is set (this tab only). */
export function wasDeleted(session: KV): boolean {
  try {
    return session.getItem(DELETED_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearDeletedNotice(session: KV): void {
  try {
    session.removeItem(DELETED_KEY);
  } catch {
    // nothing to do
  }
}

/**
 * Ends the session of a deleted account on this device: unsaved drafts, the offline copy (M10)
 * and the app's other local state go, the query cache is emptied and the tokens are dropped
 * locally. No hosted-UI logout: the Cognito user no longer exists, and the redirect would
 * lose the notice.
 */
export async function endDeletedSession(deps: {
  local: KeyedStorage | undefined;
  session: KV;
  clearQueries: () => void;
  signOutLocally: () => Promise<void>;
  /** Defaults to deleting the IndexedDB copy (offline/store.ts). */
  wipeOffline?: () => Promise<void>;
}): Promise<void> {
  clearAllDrafts(deps.local);
  removeKeysWithPrefix(deps.local, APP_PREFIX);
  await (deps.wipeOffline ?? wipeOffline)();
  deps.clearQueries();
  try {
    deps.session.setItem(DELETED_KEY, '1');
  } catch {
    // the in-memory notice still shows; only a reload would lose it
  }
  await deps.signOutLocally();
}
