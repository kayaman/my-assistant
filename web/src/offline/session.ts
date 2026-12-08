/** M10: the local copy's place in the session lifecycle (start offline, wipe on sign-out). */
import type { Me } from '@notes/core';
import { isNetworkError } from './net';
import { loadCachedMe, saveCachedMe, wipeLocalData, wipeUser } from './store';

/** How long ending a session waits for the wipe (a blocked IndexedDB can hang it). */
export const WIPE_TIMEOUT_MS = 3000;

/**
 * Deletes the local copy and outbox (by default every user's: account deletion); best
 * effort and bounded by `timeoutMs`, so it never blocks ending a session.
 */
export async function wipeOffline(
  wipe: () => Promise<void> = wipeLocalData,
  timeoutMs = WIPE_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  try {
    const done = wipe().then(() => 'done' as const);
    if ((await Promise.race([done, timeout])) === 'timeout') {
      console.error('wiping the offline copy timed out');
      done.catch((e: unknown) => console.error('wiping the offline copy failed', e));
    }
  } catch (e) {
    console.error('wiping the offline copy failed', e);
  } finally {
    clearTimeout(timer);
  }
}

/** Sign-out: deletes only this user's local copy and the account's cached /api/me. */
export function wipeUserOffline(who: { userId?: string; account?: string }): Promise<void> {
  return wipeOffline(() => wipeUser(who.userId, who.account));
}

/**
 * /api/me, cached per account (OIDC subject) so the app can start without a connection.
 * Only a dropped connection falls back to the cache: server answers (401, 403…) stand.
 */
export async function loadMe(deps: {
  account: string;
  fetchMe: () => Promise<Me>;
}): Promise<{ me: Me; offline: boolean }> {
  try {
    const me = await deps.fetchMe();
    await saveCachedMe(deps.account, me).catch(() => {});
    return { me, offline: false };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const cached = await loadCachedMe(deps.account).catch(() => undefined);
    if (!cached) throw e;
    return { me: cached, offline: true };
  }
}
