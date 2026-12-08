/**
 * "This account no longer exists": raised after a successful DELETE /api/me in this tab, and
 * by the API client on any 401 { error: 'account_deleted' } (another tab or device deleted
 * the account). The app listens and ends the session locally.
 *
 * Every notification also leaves a device-wide marker in localStorage (DEVICE_DELETED_KEY,
 * deliberately outside the `notes.` prefix the session cleanup wipes). While it is set no tab
 * calls the API or redirects to sign-in (Google SSO would silently create a fresh account):
 * apiFetch answers 401 account_deleted itself, and other tabs switch to the "Your account was
 * deleted" gate through the `storage` event. Only an explicit "Sign in" click clears it.
 *
 * Its own module so the API client can raise it without importing the account UI logic.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export const DEVICE_DELETED_KEY = 'notesAccountDeleted';

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
function deviceStore(): KV | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Remembers, for every tab of this browser, that the account was deleted (a timestamp). */
export function markDeletedOnDevice(store: KV | undefined = deviceStore()): void {
  try {
    store?.setItem(DEVICE_DELETED_KEY, String(Date.now()));
  } catch {
    // storage disabled: this tab still shows the deleted gate
  }
}

export function deletedOnDevice(store: KV | undefined = deviceStore()): boolean {
  try {
    return !!store?.getItem(DEVICE_DELETED_KEY);
  } catch {
    return false;
  }
}

/** Only for an explicit sign-in by the user. */
export function clearDeletedOnDevice(store: KV | undefined = deviceStore()): void {
  try {
    store?.removeItem(DEVICE_DELETED_KEY);
  } catch {
    // nothing to do
  }
}

type Target = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/** Calls `fn` when another tab sets the marker (`storage` never fires in the writing tab). */
export function onDeletedOnOtherTab(
  fn: Listener,
  target: Target | undefined = globalThis as unknown as Target,
): () => void {
  const handler = (e: Event) => {
    const { key, newValue } = e as StorageEvent;
    if (key === DEVICE_DELETED_KEY && newValue) fn();
  };
  target?.addEventListener?.('storage', handler);
  return () => target?.removeEventListener?.('storage', handler);
}

export function onAccountDeleted(fn: Listener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function notifyAccountDeleted(): void {
  markDeletedOnDevice();
  for (const fn of [...listeners]) fn();
}
