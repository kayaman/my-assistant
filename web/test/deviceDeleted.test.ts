/**
 * Multi-tab resurrection: once the account is deleted in one tab, no tab of this browser may
 * call the API with a stale token or bounce through sign-in (Google SSO would silently create
 * a fresh account) until the user explicitly clicks "Sign in".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const um = vi.hoisted(() => ({
  user: null as null | { expired: boolean; access_token: string },
  signinRedirect: vi.fn(async () => {}),
}));
vi.mock('oidc-client-ts', () => ({
  UserManager: class {
    getUser = async () => um.user;
    signinRedirect = um.signinRedirect;
    removeUser = async () => {};
  },
  WebStorageStateStore: class {},
}));

/** A Storage backed by a Map, with the key()/length that clearing needs. */
function memStorage() {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

let local: ReturnType<typeof memStorage>;
const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));

beforeEach(() => {
  local = memStorage();
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', memStorage());
  vi.stubGlobal('location', { origin: 'https://notes.example' });
  vi.stubGlobal('fetch', fetchSpy);
  um.user = null;
  um.signinRedirect.mockClear();
  fetchSpy.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// auth.ts reads the pool settings when it loads.
vi.stubEnv('VITE_POOL_ID', 'us-east-1_abc');
vi.stubEnv('VITE_CLIENT_ID', 'client123');
vi.stubEnv('VITE_AUTH_DOMAIN', 'auth.example');

const events = await import('../src/accountEvents');
const auth = await import('../src/auth');
const { AccountDeletedError, createApi } = await import('../src/api');
const { endDeletedSession } = await import('../src/account');

describe('device-wide "account deleted" marker', () => {
  it('is written on any account-deleted notification, under a key the notes. cleanup keeps', async () => {
    const before = Date.now();
    events.notifyAccountDeleted();
    const v = local.getItem('notesAccountDeleted');
    expect(Number(v)).toBeGreaterThanOrEqual(before);
    expect(events.deletedOnDevice()).toBe(true);

    local.setItem('notes.panes', '{}');
    await endDeletedSession({
      local,
      session: memStorage(),
      clearQueries: () => {},
      signOutLocally: async () => {},
    });
    expect(local.getItem('notes.panes')).toBeNull();
    expect(local.getItem('notesAccountDeleted')).toBe(v);
  });

  it('a 401 account_deleted from the API sets it', async () => {
    const api = createApi(
      async () =>
        new Response(JSON.stringify({ error: 'account_deleted' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await expect(api.me()).rejects.toBeInstanceOf(AccountDeletedError);
    expect(events.deletedOnDevice()).toBe(true);
  });

  it('other tabs learn it through the storage event', () => {
    const target = new EventTarget();
    const seen = vi.fn();
    const off = events.onDeletedOnOtherTab(seen, target);
    const fire = (key: string | null, newValue: string | null) => {
      const e = new Event('storage') as Event & { key: string | null; newValue: string | null };
      Object.assign(e, { key, newValue });
      target.dispatchEvent(e);
    };
    fire('notes.panes', '{}');
    fire('notesAccountDeleted', null); // cleared by a sign-in elsewhere
    expect(seen).not.toHaveBeenCalled();
    fire('notesAccountDeleted', '123');
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    fire('notesAccountDeleted', '456');
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('apiFetch on a device where the account was deleted', () => {
  it('signed out (the deleting tab dropped the shared tokens): no sign-in redirect, AccountDeletedError', async () => {
    local.setItem('notesAccountDeleted', '1');
    const api = createApi(auth.apiFetch);
    await expect(api.me()).rejects.toBeInstanceOf(AccountDeletedError);
    expect(um.signinRedirect).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still holding a token: the API is not called either', async () => {
    local.setItem('notesAccountDeleted', '1');
    um.user = { expired: false, access_token: 't' };
    const res = await auth.apiFetch('/api/me');
    expect(res.status).toBe(401);
    expect(await auth.isAccountDeletedResponse(res)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('without the marker a missing session still redirects to sign-in', async () => {
    await expect(auth.apiFetch('/api/me')).rejects.toThrow(/redirecting/);
    expect(um.signinRedirect).toHaveBeenCalledTimes(1);
  });

  it('an explicit "Sign in" click clears the marker', async () => {
    local.setItem('notesAccountDeleted', '1');
    await auth.signIn('Google');
    expect(events.deletedOnDevice()).toBe(false);
    expect(um.signinRedirect).toHaveBeenCalledTimes(1);
  });
});
