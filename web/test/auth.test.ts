import { describe, expect, it } from 'vitest';
import {
  appleSignInEnabled,
  isAccountDeletedResponse,
  logoutUrl,
  oidcSettings,
  resetRedirect,
  signinArgs,
  takeRedirect,
} from '../src/auth';

const env = {
  poolId: 'us-east-1_abc',
  clientId: 'client123',
  authDomain: 'auth.assistant-mcp.com',
};

describe('oidcSettings', () => {
  const s = oidcSettings('https://assistant-mcp.com', env);

  it('points at the Cognito pool issuer', () => {
    expect(s.authority).toBe('https://cognito-idp.us-east-1.amazonaws.com/us-east-1_abc');
  });
  it('uses code flow with the app callback and openid/email/profile', () => {
    expect(s.client_id).toBe('client123');
    expect(s.redirect_uri).toBe('https://assistant-mcp.com/callback');
    expect(s.response_type).toBe('code');
    expect(s.scope).toBe('openid email profile');
  });
  it('skips the Cognito chooser and goes straight to Google', () => {
    expect(s.extraQueryParams).toEqual({ identity_provider: 'Google' });
  });
});

describe('logoutUrl', () => {
  it('uses Cognito /logout with client_id and logout_uri (Cognito ignores OIDC end-session params)', () => {
    const u = new URL(logoutUrl('https://assistant-mcp.com', env));
    expect(u.origin + u.pathname).toBe('https://auth.assistant-mcp.com/logout');
    expect(u.searchParams.get('client_id')).toBe('client123');
    expect(u.searchParams.get('logout_uri')).toBe('https://assistant-mcp.com/');
  });
});

describe('sign-in redirect guard', () => {
  const memStore = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };

  it('allows one redirect, then blocks so a persistent 401 cannot loop through Google forever', () => {
    const s = memStore();
    expect(takeRedirect(s)).toBe(true);
    expect(takeRedirect(s)).toBe(false);
    expect(takeRedirect(s)).toBe(false);
  });

  it('re-arms after a successful authenticated call', () => {
    const s = memStore();
    takeRedirect(s);
    resetRedirect(s);
    expect(takeRedirect(s)).toBe(true);
  });
});

describe('sign-in providers', () => {
  it('starts the PKCE flow straight at Google by default', () => {
    expect(signinArgs('Google')).toEqual({ extraQueryParams: { identity_provider: 'Google' } });
  });
  it('sends identity_provider SignInWithApple for the Apple button', () => {
    expect(signinArgs('SignInWithApple')).toEqual({
      extraQueryParams: { identity_provider: 'SignInWithApple' },
    });
  });
  it('offers Apple only when VITE_APPLE_ENABLED is exactly "1"', () => {
    expect(appleSignInEnabled({})).toBe(false);
    expect(appleSignInEnabled({ VITE_APPLE_ENABLED: '' })).toBe(false);
    expect(appleSignInEnabled({ VITE_APPLE_ENABLED: '0' })).toBe(false);
    expect(appleSignInEnabled({ VITE_APPLE_ENABLED: 'true' })).toBe(false);
    expect(appleSignInEnabled({ VITE_APPLE_ENABLED: '1' })).toBe(true);
  });
});

describe('isAccountDeletedResponse', () => {
  const res = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('recognises 401 account_deleted without consuming the body', async () => {
    const r = res(401, { error: 'account_deleted' });
    expect(await isAccountDeletedResponse(r)).toBe(true);
    expect(await r.json()).toEqual({ error: 'account_deleted' });
  });
  it('treats other 401s (expired or bad token) as a normal sign-in redirect', async () => {
    expect(await isAccountDeletedResponse(res(401, { message: 'Unauthorized' }))).toBe(false);
    expect(await isAccountDeletedResponse(new Response('nope', { status: 401 }))).toBe(false);
    expect(await isAccountDeletedResponse(res(403, { error: 'account_deleted' }))).toBe(false);
  });
});
