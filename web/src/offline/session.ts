/** M10: the local copy's place in the session lifecycle (start offline, wipe on sign-out). */
import type { Me } from '@notes/core';
import { isNetworkError } from './net';
import { loadCachedMe, saveCachedMe, wipeLocalData } from './store';

/** Deletes the local copy and outbox; best effort, so it never blocks ending a session. */
export async function wipeOffline(wipe: () => Promise<void> = wipeLocalData): Promise<void> {
  try {
    await wipe();
  } catch (e) {
    console.error('wiping the offline copy failed', e);
  }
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
