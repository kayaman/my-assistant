import {
  type User,
  UserManager,
  type UserManagerSettings,
  WebStorageStateStore,
} from 'oidc-client-ts';
import { clearDeletedOnDevice, deletedOnDevice } from './accountEvents';
import { browserOffline } from './offline/net';
import { wipeUserOffline } from './offline/session';

export type AuthEnv = { poolId: string; clientId: string; authDomain: string };

export const authEnv: AuthEnv = {
  poolId: import.meta.env.VITE_POOL_ID,
  clientId: import.meta.env.VITE_CLIENT_ID,
  authDomain: import.meta.env.VITE_AUTH_DOMAIN,
};

export function oidcSettings(origin: string, env: AuthEnv): UserManagerSettings {
  const region = env.poolId.split('_')[0];
  return {
    authority: `https://cognito-idp.${region}.amazonaws.com/${env.poolId}`,
    client_id: env.clientId,
    redirect_uri: `${origin}/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    // Skip the Cognito provider chooser: Google by default; signIn() overrides it per button.
    extraQueryParams: { identity_provider: 'Google' },
    automaticSilentRenew: true,
  };
}

/** Cognito's /logout wants client_id + logout_uri, not the OIDC end-session parameters. */
export function logoutUrl(origin: string, env: AuthEnv): string {
  const u = new URL(`https://${env.authDomain}/logout`);
  u.searchParams.set('client_id', env.clientId);
  u.searchParams.set('logout_uri', `${origin}/`);
  return u.toString();
}

let manager: UserManager | undefined;
export function userManager(): UserManager {
  manager ??= new UserManager({
    ...oidcSettings(globalThis.location.origin, authEnv),
    // Survive tab closes; tokens are short-lived (1h) and refresh via the 30-day refresh token.
    userStore: new WebStorageStateStore({ store: globalThis.localStorage }),
  });
  return manager;
}

let renewing: Promise<User | null> | undefined;

/**
 * Trades the refresh token for new tokens (one exchange at a time, however many callers ask).
 * Null when there is nothing to trade or Cognito refuses it (refresh token expired or revoked).
 */
export function renewSession(): Promise<User | null> {
  renewing ??= (async () => {
    try {
      const user = await userManager().getUser();
      if (!user?.refresh_token || browserOffline()) return null;
      return await userManager().signinSilent();
    } catch {
      return null;
    } finally {
      renewing = undefined;
    }
  })();
  return renewing;
}

/**
 * The stored user, renewed first if its access token has expired. automaticSilentRenew only
 * fires on a timer, which a sleeping laptop or a background tab misses: without this, the
 * first request after that sent the user through sign-in although the 30-day refresh token
 * was still good. Offline, an expired user comes back as it is (the local copy still opens).
 */
export async function currentUser(): Promise<User | null> {
  const user = await userManager().getUser();
  if (!user?.expired) return user;
  return (await renewSession()) ?? user;
}

/** Cognito federated identity providers the sign-in screen can start at. */
export type IdentityProvider = 'Google' | 'SignInWithApple';

/** Per-call args replace the settings' extraQueryParams, so each button picks its provider. */
export function signinArgs(provider: IdentityProvider) {
  return { extraQueryParams: { identity_provider: provider } };
}

const PROVIDER_KEY = 'notes.identityProvider';

/** The provider this device last signed in with, so a re-sign-in after a 401 goes back to it. */
function lastProvider(): IdentityProvider {
  try {
    return globalThis.localStorage.getItem(PROVIDER_KEY) === 'SignInWithApple'
      ? 'SignInWithApple'
      : 'Google';
  } catch {
    return 'Google';
  }
}

/** An explicit sign-in by the user: the only thing that lifts the "account deleted" lock. */
export function signIn(provider: IdentityProvider = 'Google'): Promise<void> {
  clearDeletedOnDevice();
  try {
    globalThis.localStorage.setItem(PROVIDER_KEY, provider);
  } catch {
    // storage disabled: a later re-sign-in falls back to Google
  }
  return userManager().signinRedirect(signinArgs(provider));
}

/** Sign in with Apple is opt-in per build: VITE_APPLE_ENABLED=1. */
export function appleSignInEnabled(
  env: { VITE_APPLE_ENABLED?: string } = import.meta.env,
): boolean {
  return env.VITE_APPLE_ENABLED === '1';
}

/** Drops the tokens on this device only, without the Cognito hosted-UI logout redirect. */
export async function signOutLocally(): Promise<void> {
  await userManager().removeUser();
  resetRedirect(globalThis.sessionStorage);
}

export async function signOut(who: { userId?: string } = {}): Promise<void> {
  // M10: this user's copy of the notes and unsent changes go with the session (other
  // accounts on this device keep theirs). The account is the OIDC subject.
  const account = await userManager()
    .getUser()
    .then((u) => u?.profile.sub)
    .catch(() => undefined);
  await wipeUserOffline({ userId: who.userId, account });
  await signOutLocally();
  globalThis.location.assign(logoutUrl(globalThis.location.origin, authEnv));
}

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const REDIRECT_KEY = 'notes.signinRedirected';

/**
 * Google SSO is silent, so a 401 that survives a fresh sign-in (bad authorizer config,
 * clock skew) would bounce through Cognito forever. Allow one redirect per session.
 */
export function takeRedirect(store: KV): boolean {
  if (store.getItem(REDIRECT_KEY)) return false;
  store.setItem(REDIRECT_KEY, '1');
  return true;
}

export function resetRedirect(store: KV): void {
  store.removeItem(REDIRECT_KEY);
}

/** What the API answers for a deleted account; apiFetch answers it locally too. */
function accountDeletedResponse(): Response {
  return new Response(JSON.stringify({ error: 'account_deleted' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });
}

async function redirectToSignIn(): Promise<Response> {
  // The account was deleted in some tab of this browser: an automatic redirect would let
  // Google SSO silently create a fresh account. Only the user's "Sign in" click may.
  if (deletedOnDevice()) return accountDeletedResponse();
  // M10: offline, a redirect can only fail; act like the request did, so the app stays usable.
  if (browserOffline()) throw new TypeError('Failed to fetch (offline, session expired)');
  if (!takeRedirect(globalThis.sessionStorage)) {
    throw new Error(
      'Signed in, but the API still rejects the session (401). Sign out and try again.',
    );
  }
  await userManager().signinRedirect(signinArgs(lastProvider()));
  throw new Error('redirecting to sign-in');
}

/** 401 { error: 'account_deleted' }; reads a clone, so the body stays readable. */
export async function isAccountDeletedResponse(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  try {
    const body = (await res.clone().json()) as { error?: unknown } | null;
    return body?.error === 'account_deleted';
  } catch {
    return false;
  }
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  // No stale token goes out either; the API client turns this into AccountDeletedError.
  if (deletedOnDevice()) return accountDeletedResponse();
  const user = await currentUser();
  if (!user || user.expired) return redirectToSignIn();
  const send = (token: string) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(path, { ...init, headers });
  };
  let res = await send(user.access_token);
  // A deleted account must not bounce through sign-in (Google SSO would silently create a
  // fresh account): hand the 401 to the API client, which ends the session locally.
  if (await isAccountDeletedResponse(res)) return res;
  // A token the API rejects before its stated expiry (clock skew, revoked elsewhere): renew
  // once and send again, unless the body was a stream that cannot be sent twice.
  if (res.status === 401 && !(init.body instanceof ReadableStream)) {
    const renewed = await renewSession();
    if (renewed && !renewed.expired) {
      res = await send(renewed.access_token);
      if (await isAccountDeletedResponse(res)) return res;
    }
  }
  if (res.status === 401) return redirectToSignIn();
  resetRedirect(globalThis.sessionStorage);
  return res;
}
