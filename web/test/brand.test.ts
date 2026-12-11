/** The product's name and mark are the same everywhere they appear on the web. */
import { readFileSync } from 'node:fs';
import { BRAND } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { BRACE_PATHS } from '../src/ui/BrandMark';
import { manifest } from '../vite.config';

const file = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('brand', () => {
  it('names the installed app and the page', () => {
    expect(manifest.name).toBe(BRAND);
    expect(manifest.short_name).toBe(BRAND);
    expect(manifest.description).toMatch(/prompts/i);
    expect(file('index.html')).toContain(`<title>${BRAND}</title>`);
    expect(file('index.html')).toMatch(/<meta\s+name="description"\s+content="[^"]*prompts/);
  });

  it('draws the same {{ }} mark in the icons as in the app', () => {
    for (const svg of ['public/icon.svg', 'public/favicon.svg', 'public/maskable.svg']) {
      const text = file(svg);
      expect(text).toContain(`<title>${BRAND}</title>`);
      for (const d of BRACE_PATHS) expect(text).toContain(`d="${d}"`);
    }
    for (const svg of ['legacy', 'foreground', 'monochrome', 'ios']) {
      const text = file(`../app/assets/icon/${svg}.svg`);
      for (const d of BRACE_PATHS) expect(text).toContain(`d="${d}"`);
    }
  });
});
