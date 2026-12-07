import { UserManager, type UserManagerSettings, WebStorageStateStore } from 'oidc-client-ts';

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
    // Skip the Cognito provider chooser: Google is the only way in.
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

export async function signOut(): Promise<void> {
  await userManager().removeUser();
  globalThis.location.assign(logoutUrl(globalThis.location.origin, authEnv));
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const user = await userManager().getUser();
  if (!user || user.expired) {
    await userManager().signinRedirect();
    throw new Error('redirecting to sign-in');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${user.access_token}`);
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) {
    await userManager().signinRedirect();
    throw new Error('redirecting to sign-in');
  }
  return res;
}
