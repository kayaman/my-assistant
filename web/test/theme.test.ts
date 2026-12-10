import { describe, expect, it } from 'vitest';
import {
  ACCENTS,
  applyTheme,
  DEFAULT_THEME,
  loadTheme,
  resolvedScheme,
  saveTheme,
  THEME_KEY,
  type ThemeTarget,
} from '../src/theme';

function memory(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

function target(): ThemeTarget & {
  attrs: Map<string, string>;
  props: Map<string, string>;
  metas: { media: string | null; content: string }[];
} {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  const metas = [
    { media: '(prefers-color-scheme: light)', content: '' },
    { media: '(prefers-color-scheme: dark)', content: '' },
  ];
  return {
    attrs,
    props,
    metas,
    setAttr: (k, v) => (v === undefined ? attrs.delete(k) : attrs.set(k, v)),
    setProp: (k, v) => props.set(k, v),
    themeColorMetas: () =>
      metas.map((m) => ({
        media: m.media,
        set: (c: string) => {
          m.content = c;
        },
      })),
  };
}

describe('theme preferences', () => {
  it('defaults to system, Cobalt (#2545D3) and medium text', () => {
    expect(DEFAULT_THEME).toEqual({ mode: 'system', accent: 'cobalt', fontSize: 'M' });
    // Shared with the Flutter app: same names, order and colours. M13: Cobalt first.
    expect(ACCENTS.map((a) => [a.label, a.light])).toEqual([
      ['Cobalt', '#2545D3'],
      ['Teal', '#1F5D77'],
      ['Blue', '#2563EB'],
      ['Green', '#2F7D4F'],
      ['Purple', '#7C3AED'],
      ['Rose', '#BE185D'],
      ['Amber', '#B45309'],
    ]);
    expect(loadTheme(memory())).toEqual(DEFAULT_THEME);
    expect(ACCENTS[0]?.dark).toBe('#8FA5FF');
  });

  it('keeps an accent chosen before M13 (teal stays a preset)', () => {
    const s = memory();
    saveTheme(s, { mode: 'light', accent: 'teal', fontSize: 'M' });
    expect(loadTheme(s).accent).toBe('teal');
  });

  it('round-trips through notes.theme and ignores junk', () => {
    const s = memory();
    saveTheme(s, { mode: 'dark', accent: 'purple', fontSize: 'L' });
    expect(THEME_KEY).toBe('notes.theme');
    expect(loadTheme(s)).toEqual({ mode: 'dark', accent: 'purple', fontSize: 'L' });
    expect(loadTheme(memory({ [THEME_KEY]: '{"mode":"neon","accent":"x","fontSize":9}' }))).toEqual(
      DEFAULT_THEME,
    );
    expect(loadTheme(memory({ [THEME_KEY]: 'not json' }))).toEqual(DEFAULT_THEME);
  });

  it('resolves system against the OS preference', () => {
    expect(resolvedScheme('system', true)).toBe('dark');
    expect(resolvedScheme('system', false)).toBe('light');
    expect(resolvedScheme('light', true)).toBe('light');
  });
});

describe('applyTheme', () => {
  it('system: no data-theme, both theme-color metas follow their media', () => {
    const t = target();
    applyTheme(t, DEFAULT_THEME);
    expect(t.attrs.has('data-theme')).toBe(false);
    expect(t.props.get('--accent-l')).toBe('#2545D3');
    expect(t.props.get('--editor-font-size')).toBe('1.0625rem');
    expect(t.metas.map((m) => m.content)).toEqual(['#E9ECEF', '#0D0F12']);
  });

  it('dark: data-theme=dark, both metas dark, accent and size applied', () => {
    const t = target();
    const green = ACCENTS.find((a) => a.id === 'green');
    applyTheme(t, { mode: 'dark', accent: 'green', fontSize: 'S' });
    expect(t.attrs.get('data-theme')).toBe('dark');
    expect(t.props.get('--accent-d')).toBe(green?.dark);
    expect(t.props.get('--editor-font-size')).toBe('0.9375rem');
    expect(t.metas.map((m) => m.content)).toEqual(['#0D0F12', '#0D0F12']);
  });

  it('light: both metas light', () => {
    const t = target();
    applyTheme(t, { mode: 'light', accent: 'teal', fontSize: 'L' });
    expect(t.attrs.get('data-theme')).toBe('light');
    expect(t.metas.map((m) => m.content)).toEqual(['#E9ECEF', '#E9ECEF']);
  });
});
