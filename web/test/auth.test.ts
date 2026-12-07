import { describe, expect, it } from 'vitest';
import { logoutUrl, oidcSettings, resetRedirect, takeRedirect } from '../src/auth';

const env = { poolId: 'us-east-1_abc', clientId: 'client123', authDomain: 'auth.notes.magj.dev' };

describe('oidcSettings', () => {
  const s = oidcSettings('https://notes.magj.dev', env);

  it('points at the Cognito pool issuer', () => {
    expect(s.authority).toBe('https://cognito-idp.us-east-1.amazonaws.com/us-east-1_abc');
  });
  it('uses code flow with the app callback and openid/email/profile', () => {
    expect(s.client_id).toBe('client123');
    expect(s.redirect_uri).toBe('https://notes.magj.dev/callback');
    expect(s.response_type).toBe('code');
    expect(s.scope).toBe('openid email profile');
  });
  it('skips the Cognito chooser and goes straight to Google', () => {
    expect(s.extraQueryParams).toEqual({ identity_provider: 'Google' });
  });
});

describe('logoutUrl', () => {
  it('uses Cognito /logout with client_id and logout_uri (Cognito ignores OIDC end-session params)', () => {
    const u = new URL(logoutUrl('https://notes.magj.dev', env));
    expect(u.origin + u.pathname).toBe('https://auth.notes.magj.dev/logout');
    expect(u.searchParams.get('client_id')).toBe('client123');
    expect(u.searchParams.get('logout_uri')).toBe('https://notes.magj.dev/');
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
