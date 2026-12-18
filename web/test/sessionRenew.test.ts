/**
 * An expired access token is renewed with the refresh token instead of sending the user
 * through sign-in (the timer behind automaticSilentRenew misses a sleeping laptop).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type U = { expired: boolean; access_token: string; refresh_token?: string };
const um = vi.hoisted(() => ({
  user: null as null | U,
  signinRedirect: vi.fn(async () => {}),
  signinSilent: vi.fn(async (): Promise<U | null> => null),
}));
vi.mock('oidc-client-ts', () => ({
  UserManager: class {
    getUser = async () => um.user;
    signinRedirect = um.signinRedirect;
    signinSilent = um.signinSilent;
    removeUser = async () => {};
  },
  WebStorageStateStore: class {},
}));

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

vi.stubEnv('VITE_POOL_ID', 'us-east-1_abc');
vi.stubEnv('VITE_CLIENT_ID', 'client123');
vi.stubEnv('VITE_AUTH_DOMAIN', 'auth.example');
const auth = await import('../src/auth');

const fresh: U = { expired: false, access_token: 'new', refresh_token: 'r' };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('localStorage', memStorage());
  vi.stubGlobal('sessionStorage', memStorage());
  vi.stubGlobal('location', { origin: 'https://notes.example', assign: vi.fn() });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', fetchMock);
  um.user = null;
  um.signinRedirect.mockClear();
  um.signinSilent.mockReset();
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const auth401 = () => new Response('{}', { status: 401 });
const tokenOf = (call: unknown[] | undefined) =>
  new Headers((call?.[1] as RequestInit).headers).get('Authorization');

describe('session renewal', () => {
  it('renews an expired token with the refresh token and sends the request', async () => {
    um.user = { expired: true, access_token: 'old', refresh_token: 'r' };
    um.signinSilent.mockResolvedValue(fresh);
    fetchMock.mockResolvedValue(new Response('ok'));
    const res = await auth.apiFetch('/api/me');
    expect(res.status).toBe(200);
    expect(tokenOf(fetchMock.mock.calls[0])).toBe('Bearer new');
    expect(um.signinRedirect).not.toHaveBeenCalled();
  });

  it('renews only once for requests made together', async () => {
    um.user = { expired: true, access_token: 'old', refresh_token: 'r' };
    um.signinSilent.mockResolvedValue(fresh);
    fetchMock.mockImplementation(async () => new Response('ok'));
    await Promise.all([auth.apiFetch('/a'), auth.apiFetch('/b'), auth.apiFetch('/c')]);
    expect(um.signinSilent).toHaveBeenCalledTimes(1);
  });

  it('goes to sign-in when the refresh token is refused', async () => {
    um.user = { expired: true, access_token: 'old', refresh_token: 'r' };
    um.signinSilent.mockRejectedValue(new Error('invalid_grant'));
    await expect(auth.apiFetch('/api/me')).rejects.toThrow('redirecting to sign-in');
    expect(um.signinRedirect).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not try to renew without a refresh token', async () => {
    um.user = { expired: true, access_token: 'old' };
    await expect(auth.apiFetch('/api/me')).rejects.toThrow('redirecting to sign-in');
    expect(um.signinSilent).not.toHaveBeenCalled();
  });

  it('offline, keeps the expired user without trying to renew', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    um.user = { expired: true, access_token: 'old', refresh_token: 'r' };
    expect(await auth.currentUser()).toBe(um.user);
    expect(um.signinSilent).not.toHaveBeenCalled();
  });

  it('a 401 on a valid-looking token renews and retries once', async () => {
    um.user = { expired: false, access_token: 'old', refresh_token: 'r' };
    um.signinSilent.mockResolvedValue(fresh);
    fetchMock.mockResolvedValueOnce(auth401()).mockResolvedValueOnce(new Response('ok'));
    const res = await auth.apiFetch('/api/me');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokenOf(fetchMock.mock.calls[1])).toBe('Bearer new');
    expect(um.signinRedirect).not.toHaveBeenCalled();
  });

  it('a 401 that survives renewal goes to sign-in', async () => {
    um.user = { expired: false, access_token: 'old', refresh_token: 'r' };
    um.signinSilent.mockResolvedValue(fresh);
    fetchMock.mockImplementation(async () => auth401());
    await expect(auth.apiFetch('/api/me')).rejects.toThrow('redirecting to sign-in');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
