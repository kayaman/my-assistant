/**
 * "This account no longer exists": raised after a successful DELETE /api/me in this tab, and
 * by the API client on any 401 { error: 'account_deleted' } (another tab or device deleted
 * the account). The app listens and ends the session locally.
 *
 * Its own module so the API client can raise it without importing the account UI logic.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onAccountDeleted(fn: Listener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function notifyAccountDeleted(): void {
  for (const fn of [...listeners]) fn();
}
