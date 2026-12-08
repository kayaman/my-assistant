import { describe, expect, it } from 'vitest';
import { manifest, navigateFallbackDenylist } from '../vite.config';

describe('PWA config', () => {
  it('declares a GET share target at /share with title, text and url', () => {
    expect(manifest.share_target).toEqual({
      action: '/share',
      method: 'GET',
      params: { title: 'title', text: 'text', url: 'url' },
    });
  });

  it('leaves /share and /p/<token> to the SPA fallback, but not the API or the callback', () => {
    const denied = (p: string) => navigateFallbackDenylist.some((re) => re.test(p));
    expect(denied('/share')).toBe(false);
    expect(denied('/share?text=x')).toBe(false);
    expect(denied('/p/abc')).toBe(false);
    expect(denied('/api/public/abc')).toBe(true);
    expect(denied('/callback')).toBe(true);
  });
});
