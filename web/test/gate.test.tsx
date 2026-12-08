import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Gate } from '../src/Gate';

const noop = () => {};
const render = (props: Partial<Parameters<typeof Gate>[0]> = {}) =>
  renderToStaticMarkup(<Gate view="signedOut" onSignIn={noop} onSignOut={noop} {...props} />);

afterEach(() => vi.unstubAllEnvs());

describe('sign-in screen', () => {
  it('shows only the Google button by default', () => {
    vi.stubEnv('VITE_APPLE_ENABLED', '');
    const html = render();
    expect(html).toContain('Sign in with Google');
    expect(html).not.toContain('Apple');
  });

  it('adds "Sign in with Apple" when VITE_APPLE_ENABLED=1', () => {
    vi.stubEnv('VITE_APPLE_ENABLED', '1');
    const html = render();
    expect(html).toContain('Sign in with Google');
    expect(html).toContain('Sign in with Apple');
  });

  it('follows an explicit apple prop over the environment', () => {
    vi.stubEnv('VITE_APPLE_ENABLED', '1');
    expect(render({ apple: false })).not.toContain('Apple');
  });

  it('says the account was deleted, and still offers sign-in', () => {
    const html = render({ view: 'deleted', apple: false });
    expect(html).toMatch(/role="status"[^>]*>Your account was deleted/);
    expect(html).toContain('Sign in with Google');
  });

  it('shows errors with a sign-out button', () => {
    const html = render({ view: { error: 'GET /api/me → 500' } });
    expect(html).toContain('GET /api/me → 500');
    expect(html).toContain('Sign out');
    expect(html).not.toContain('Sign in with');
  });
});
