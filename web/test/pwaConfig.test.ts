import { describe, expect, it } from 'vitest';
import {
  manifest,
  navigateFallbackDenylist,
  runtimeCaching,
  workboxImportScripts,
} from '../vite.config';

describe('PWA config', () => {
  it('declares a POST share target at /share taking title, text, url and files', () => {
    expect(manifest.share_target).toEqual({
      action: '/share',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [
          { name: 'files', accept: ['image/*', 'video/*', 'audio/*', 'text/*', 'application/*'] },
        ],
      },
    });
  });

  it('the service worker takes in shared files (POST /share) before anything else', () => {
    expect(workboxImportScripts).toEqual(['share-target-sw.js']);
  });

  it('leaves /share and /p/<token> to the SPA fallback, but not the API or the callback', () => {
    const denied = (p: string) => navigateFallbackDenylist.some((re) => re.test(p));
    expect(denied('/share')).toBe(false);
    expect(denied('/share?text=x')).toBe(false);
    expect(denied('/p/abc')).toBe(false);
    expect(denied('/api/public/abc')).toBe(true);
    expect(denied('/callback')).toBe(true);
  });

  it('MCP: the server and its OAuth metadata are never answered with the app shell', () => {
    const denied = (p: string) => navigateFallbackDenylist.some((re) => re.test(p));
    expect(denied('/mcp')).toBe(true);
    expect(denied('/.well-known/oauth-protected-resource')).toBe(true);
    expect(denied('/.well-known/oauth-protected-resource/mcp')).toBe(true);
    expect(denied('/mcp?x=1')).toBe(true);
    expect(denied('/mcpnotes')).toBe(false);
  });

  it('M10: deep links into the app (/v/<vault>/n/<note>) open the cached shell offline', () => {
    const denied = (p: string) => navigateFallbackDenylist.some((re) => re.test(p));
    expect(denied('/v/abc')).toBe(false);
    expect(denied('/v/abc/n/def')).toBe(false);
    expect(denied('/v/abc/tasks')).toBe(false);
  });

  it('M10: the API is never cached; lazily loaded chunks are, once fetched', () => {
    const handlerFor = (path: string) =>
      runtimeCaching.find((r) =>
        typeof r.urlPattern === 'function'
          ? r.urlPattern({ url: new URL(path, 'https://notes.example') } as never)
          : false,
      )?.handler;
    expect(handlerFor('/api/vaults/v/tree')).toBe('NetworkOnly');
    expect(handlerFor('/assets/c/python-abc123.js')).toBe('CacheFirst');
  });

  it("M13: the installed app opens on the redesign's background, with a stable id", () => {
    // The splash screen and the title bar of the installed app; the page then sets
    // theme-color per light/dark scheme itself (src/theme.ts).
    expect(manifest.background_color).toBe('#E9ECEF');
    expect(manifest.theme_color).toBe('#E9ECEF');
    expect(manifest.id).toBe('/');
  });
});
