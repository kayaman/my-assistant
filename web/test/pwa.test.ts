// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPwa, installState } from '../src/pwa';

const env = (o: Partial<Parameters<typeof installState>[0]> = {}) => ({
  standalone: false,
  canPrompt: false,
  installed: false,
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0',
  ...o,
});

describe('installState', () => {
  it('is installed when running as the installed app or right after installing', () => {
    expect(installState(env({ standalone: true, canPrompt: true }))).toBe('installed');
    expect(installState(env({ installed: true }))).toBe('installed');
  });

  it('offers the browser prompt when the browser has one', () => {
    expect(installState(env({ canPrompt: true }))).toBe('available');
  });

  it('explains Add to Home Screen on an iPhone or iPad, where there is no prompt', () => {
    const iphone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
    expect(installState(env({ userAgent: iphone }))).toBe('ios');
    const ipad = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
    expect(installState(env({ userAgent: ipad }))).toBe('ios');
  });

  it('offers nothing where it can not help', () => {
    expect(installState(env())).toBe('unavailable');
  });
});

type PromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

function promptEvent(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as PromptEvent;
  e.prompt = vi.fn(async () => {});
  e.userChoice = Promise.resolve({ outcome });
  return e;
}

describe('createPwa', () => {
  let changes: number;
  beforeEach(() => {
    changes = 0;
  });

  it('keeps the browser prompt for later and shows it on install', async () => {
    const pwa = createPwa(window, { standalone: () => false });
    pwa.subscribe(() => changes++);
    expect(pwa.get().install).toBe('unavailable');
    const e = promptEvent('accepted');
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true); // no mini-infobar: the app offers it itself
    expect(pwa.get().install).toBe('available');
    expect(await pwa.install()).toBe(true);
    expect(e.prompt).toHaveBeenCalledOnce();
    expect(pwa.get().install).toBe('installed');
    expect(changes).toBeGreaterThanOrEqual(2);
    pwa.dispose();
  });

  it('a dismissed prompt can not be shown again', async () => {
    const pwa = createPwa(window, { standalone: () => false });
    window.dispatchEvent(promptEvent('dismissed'));
    expect(await pwa.install()).toBe(false);
    expect(pwa.get().install).toBe('unavailable');
    pwa.dispose();
  });

  it('knows when the app was installed from the browser menu', () => {
    const pwa = createPwa(window, { standalone: () => false });
    window.dispatchEvent(new Event('appinstalled'));
    expect(pwa.get().install).toBe('installed');
    pwa.dispose();
  });

  it('reports a waiting new version and applies it on request', async () => {
    const pwa = createPwa(window, { standalone: () => false });
    pwa.subscribe(() => changes++);
    const apply = vi.fn(async () => {});
    expect(pwa.get().updateReady).toBe(false);
    pwa.updateFound(apply);
    expect(pwa.get().updateReady).toBe(true);
    expect(changes).toBe(1);
    await pwa.applyUpdate();
    expect(apply).toHaveBeenCalledOnce();
    pwa.dispose();
  });
});
