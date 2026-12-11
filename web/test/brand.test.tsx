/** The product's name and mark are the same everywhere they appear on the web. */
import { readFileSync } from 'node:fs';
import { BRAND } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BLANK, BRACE_PATHS, BrandMark } from '../src/ui/BrandMark';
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

  const blank = `<rect x="${BLANK.x}" y="${BLANK.y}" width="${BLANK.width}" height="${BLANK.height}" rx="${BLANK.rx}"`;

  it('draws the same mark (a highlighted blank between two braces) in the icons as in the app', () => {
    for (const svg of ['public/icon.svg', 'public/favicon.svg', 'public/maskable.svg']) {
      const text = file(svg);
      expect(text).toContain(`<title>${BRAND}</title>`);
      expect(text).toContain('fill="#1A2DB8"');
      expect(text).toContain(`${blank} fill="#FF9A2E"`);
      for (const d of BRACE_PATHS) expect(text).toContain(`d="${d}"`);
    }
    for (const svg of ['legacy', 'foreground', 'monochrome', 'ios']) {
      const text = file(`../app/assets/icon/${svg}.svg`);
      expect(text).toContain(blank);
      for (const d of BRACE_PATHS) expect(text).toContain(`d="${d}"`);
    }
    // Themed (monochrome) icons draw braces and blank in one colour.
    expect(file('../app/assets/icon/monochrome.svg')).not.toContain('#FF9A2E');
  });

  it('draws the mark in the app without the tile: braces in the ink, the blank in the pen', () => {
    const html = renderToStaticMarkup(<BrandMark size={44} />);
    expect(html).toContain('viewBox="98 120 316 272"');
    expect(html).toContain('fill="var(--hl)"');
    expect(html).toContain('stroke="currentColor"');
    expect(html).not.toContain('#1A2DB8');
  });
});
