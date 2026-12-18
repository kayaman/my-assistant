/**
 * Every text and background pair of the look meets WCAG AA (4.5:1), in light and dark, for every
 * highlighter pen. Reads the colour tokens from the :root block of src/styles/app.css, so a
 * retuned value is checked as written (spec "Verification").
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PENS } from '../src/theme';

const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');

/** `--name: value` pairs of the first :root block. */
function tokens(): Map<string, string> {
  const start = css.indexOf(':root {');
  const body = css.slice(start, css.indexOf('\n}', start));
  const out = new Map<string, string>();
  for (const m of body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm))
    out.set(m[1] as string, m[2] as string);
  return out;
}

type RGB = [number, number, number];
type Scheme = 'light' | 'dark';

/** Split on commas outside parentheses. */
function args(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  parts.push(cur.trim());
  return parts;
}

function inner(v: string, fn: string): string | undefined {
  return v.startsWith(`${fn}(`) && v.endsWith(')') ? v.slice(fn.length + 1, -1) : undefined;
}

/** Resolve a token value to sRGB: hex, var(), light-dark() and color-mix(in srgb, …). */
function resolve(value: string, scheme: Scheme, t: Map<string, string>): RGB {
  const v = value.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const n = Number.parseInt(hex[1] as string, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const ref = inner(v, 'var');
  if (ref) {
    const [name, fallback] = args(ref);
    const next = t.get(name as string) ?? fallback;
    if (!next) throw new Error(`unknown ${name}`);
    return resolve(next, scheme, t);
  }
  const ld = inner(v, 'light-dark');
  if (ld) {
    const [l, d] = args(ld);
    return resolve((scheme === 'light' ? l : d) as string, scheme, t);
  }
  const mix = inner(v, 'color-mix');
  if (mix) {
    const [space, a, b] = args(mix);
    expect(space).toBe('in srgb');
    const pm = /^(.*)\s+([\d.]+)%$/.exec(a as string);
    if (!pm) throw new Error(`color-mix needs a percentage on its first colour: ${v}`);
    const p = Number(pm[2]) / 100;
    const ca = resolve(pm[1] as string, scheme, t);
    const cb = resolve(b as string, scheme, t);
    return ca.map((x, i) => Math.round(x * p + (cb[i] as number) * (1 - p))) as RGB;
  }
  throw new Error(`can't resolve ${v}`);
}

function luminance([r, g, b]: RGB): number {
  const c = (x: number) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

function ratio(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS: [fg: string, bgs: string[]][] = [
  ['--ink', ['--pane', '--pane-2', '--accent-soft', '--accent-softer', '--selection']],
  ['--ink-2', ['--pane', '--pane-2', '--accent-soft', '--accent-softer']],
  ['--muted', ['--pane', '--pane-2', '--accent-soft', '--accent-softer']],
  ['--hl-ink', ['--hl']],
  ['--pane', ['--ink', '--danger']],
  ['--danger', ['--pane']],
  ['--busy', ['--pane', '--pane-2']],
  ['--code-keyword', ['--pane', '--pane-2']],
  ['--code-string', ['--pane', '--pane-2']],
  ['--code-number', ['--pane', '--pane-2']],
  // The redesign's pairs (2026-12-18): text on the page, the second background and cards.
  ['--ink', ['--bg', '--bg-2', '--surface', '--surface-2', '--code-bg']],
  ['--muted', ['--bg', '--bg-2', '--surface', '--surface-2']],
  ['--faint', ['--bg', '--bg-2', '--surface', '--surface-2']],
  ['--accent', ['--bg', '--bg-2', '--surface']],
  ['--accent-2', ['--bg', '--bg-2', '--surface']],
  ['--ok', ['--bg', '--surface']],
  ['--on-cta', ['--cta']],
  ['--accent-ink', ['--accent']],
  ['--blank-ink', ['--blank-bg']],
  ['--ink', ['--notice']],
  ['--on-band', ['--band']],
  ['--band-muted', ['--band']],
  ['--on-band-cta', ['--band-cta']],
];

describe('contrast (WCAG AA, 4.5:1)', () => {
  const base = tokens();

  it('reads the token block', () => {
    for (const name of ['--hl', '--hl-ink', '--ink', '--pane', '--line', '--accent-soft']) {
      expect(base.has(name), name).toBe(true);
    }
  });

  for (const pen of PENS) {
    for (const scheme of ['light', 'dark'] as const) {
      it(`${pen.label} pen, ${scheme}`, () => {
        const t = new Map(base).set('--hl', pen.color);
        const failures: string[] = [];
        for (const [fg, bgs] of PAIRS) {
          for (const bg of bgs) {
            const r = ratio(resolve(`var(${fg})`, scheme, t), resolve(`var(${bg})`, scheme, t));
            if (r < 4.5) failures.push(`${fg} on ${bg}: ${r.toFixed(2)}`);
          }
        }
        expect(failures).toEqual([]);
      });
    }
  }
});
