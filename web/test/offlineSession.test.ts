/**
 * M10: the local copy goes with the session (sign-out, account deletion by either path), and
 * a signed-in user can start the app offline from the cached /api/me.
 */
import 'fake-indexeddb/auto';
import type { Me } from '@notes/core';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const um = vi.hoisted(() => ({
  user: null as null | { expired: boolean; access_token: string; profile?: { sub: string } },
  signinRedirect: vi.fn(async () => {}),
  removeUser: vi.fn(async () => {}),
}));
vi.mock('oidc-client-ts', () => ({
  UserManager: class {
    getUser = async () => um.user;
    signinRedirect = um.signinRedirect;
    removeUser = um.removeUser;
  },
  WebStorageStateStore: class {},
}));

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

vi.stubEnv('VITE_POOL_ID', 'us-east-1_abc');
vi.stubEnv('VITE_CLIENT_ID', 'client123');
vi.stubEnv('VITE_AUTH_DOMAIN', 'auth.example');

const auth = await import('../src/auth');
const { endDeletedSession } = await import('../src/account');
const { ApiError } = await import('../src/api');
const { openLocalStore, saveCachedMe, loadCachedMe } = await import('../src/offline/store');
const { loadMe, wipeOffline } = await import('../src/offline/session');

const me: Me = { user: { id: 'u1', email: 'a@b.c', name: 'A' }, vaults: [] };
const assign = vi.fn();

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('localStorage', memStorage());
  vi.stubGlobal('sessionStorage', memStorage());
  vi.stubGlobal('location', { origin: 'https://notes.example', assign });
  vi.stubGlobal('navigator', { onLine: true });
  um.user = null;
  um.signinRedirect.mockClear();
  assign.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const me2: Me = { user: { id: 'u2', email: 'b@b.c', name: 'B' }, vaults: [] };

async function seedLocal(userId = 'u1', account = 'sub-1', who = me) {
  const s = openLocalStore(userId);
  await s.putTree('v', { folders: [], notes: [] });
  await s.putNotes('v', [
    {
      id: 'n',
      path: 'n.md',
      title: 'n',
      tags: [],
      version: 1,
      updatedAt: '',
      updatedBy: userId,
      body: 'x',
    },
  ]);
  await s.markWritten('v', ['n'], 1);
  await s.queueSave('v', 'n', 1, 'offline text');
  s.close();
  await saveCachedMe(account, who);
}
async function localIsEmpty(userId = 'u1', account = 'sub-1') {
  const s = openLocalStore(userId);
  const empty =
    (await s.getTree('v')) === undefined &&
    (await s.getNote('v', 'n')) === undefined &&
    (await s.recentWrites('v', 0)).size === 0 &&
    (await s.outbox()).length === 0;
  s.close();
  return empty && (await loadCachedMe(account)) === undefined;
}

describe('wiping the local copy', () => {
  it('sign-out wipes it before redirecting to the hosted logout', async () => {
    await seedLocal();
    um.user = { expired: false, access_token: 't', profile: { sub: 'sub-1' } };
    await auth.signOut({ userId: 'u1' });
    expect(await localIsEmpty()).toBe(true);
    expect(um.removeUser).toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith(expect.stringContaining('https://auth.example/logout'));
  });

  it('sign-out wipes only the signed-out user’s copy, not other accounts on the device', async () => {
    await seedLocal('u1', 'sub-1', me);
    await seedLocal('u2', 'sub-2', me2);
    um.user = { expired: false, access_token: 't', profile: { sub: 'sub-1' } };
    await auth.signOut({ userId: 'u1' });
    expect(await localIsEmpty('u1', 'sub-1')).toBe(true);
    const other = openLocalStore('u2');
    expect(await other.getTree('v')).toBeDefined();
    expect(await other.getNote('v', 'n')).toBeDefined();
    expect(await other.outbox()).toHaveLength(1);
    other.close();
    expect(await loadCachedMe('sub-2')).toEqual(me2);
  });

  it('without the user id, sign-out finds it from the account’s cached /api/me', async () => {
    await seedLocal('u1', 'sub-1', me);
    await seedLocal('u2', 'sub-2', me2);
    um.user = { expired: false, access_token: 't', profile: { sub: 'sub-1' } };
    await auth.signOut();
    expect(await localIsEmpty('u1', 'sub-1')).toBe(true);
    expect(await loadCachedMe('sub-2')).toEqual(me2);
  });

  it('a wipe that hangs is cut off, so signing out still finishes', async () => {
    await expect(wipeOffline(() => new Promise<void>(() => {}), 20)).resolves.toBeUndefined();
  });

  it('ending a deleted account’s session wipes it', async () => {
    await seedLocal();
    await endDeletedSession({
      local: memStorage(),
      session: memStorage(),
      clearQueries: () => {},
      signOutLocally: async () => {},
    });
    expect(await localIsEmpty()).toBe(true);
  });

  it('a failing wipe never blocks signing out', async () => {
    await expect(
      wipeOffline(async () => {
        throw new Error('blocked');
      }),
    ).resolves.toBeUndefined();
  });
});

describe('starting offline', () => {
  it('online: /api/me is used and cached for this account', async () => {
    const r = await loadMe({ account: 'sub-1', fetchMe: async () => me });
    expect(r).toEqual({ me, offline: false });
    expect(await loadCachedMe('sub-1')).toEqual(me);
  });

  it('a dropped connection falls back to the cached /api/me', async () => {
    await saveCachedMe('sub-1', me);
    const r = await loadMe({
      account: 'sub-1',
      fetchMe: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(r).toEqual({ me, offline: true });
  });

  it('without a cached copy the network error stands', async () => {
    await expect(
      loadMe({
        account: 'sub-2',
        fetchMe: async () => {
          throw new TypeError('Failed to fetch');
        },
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('server answers (like account_deleted) are never papered over by the cache', async () => {
    await saveCachedMe('sub-1', me);
    await expect(
      loadMe({
        account: 'sub-1',
        fetchMe: async () => {
          throw new ApiError(401, 'account_deleted');
        },
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('an expired session while offline fails like the network instead of redirecting', async () => {
    um.user = { expired: true, access_token: 'old' };
    vi.stubGlobal('navigator', { onLine: false });
    await expect(auth.apiFetch('/api/me')).rejects.toBeInstanceOf(TypeError);
    expect(um.signinRedirect).not.toHaveBeenCalled();
  });
});
