import { describe, expect, it } from 'vitest';
import {
  applyTheme,
  DEFAULT_THEME,
  LEGACY_ACCENTS,
  loadTheme,
  PENS,
  penFromLegacyAccent,
  resolvedScheme,
  saveTheme,
  THEME_KEY,
  type ThemeTarget,
  toggleMode,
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
  it('defaults to system, the Orange pen (#FF9A2E) and medium text', () => {
    expect(DEFAULT_THEME).toEqual({ mode: 'system', pen: 'orange', fontSize: 'M' });
    // Shared with the Flutter app: same names, order and colours. Orange first.
    expect(PENS.map((p) => [p.label, p.color])).toEqual([
      ['Orange', '#FF9A2E'],
      ['Yellow', '#FFEE33'],
      ['Pink', '#FF9EC4'],
      ['Green', '#86E29B'],
    ]);
    expect(loadTheme(memory())).toEqual(DEFAULT_THEME);
  });

  it('round-trips through notes.theme and ignores junk', () => {
    const s = memory();
    saveTheme(s, { mode: 'dark', pen: 'pink', fontSize: 'L' });
    expect(THEME_KEY).toBe('notes.theme');
    expect(loadTheme(s)).toEqual({ mode: 'dark', pen: 'pink', fontSize: 'L' });
    expect(JSON.parse(s.m.get(THEME_KEY) ?? '{}')).not.toHaveProperty('accent');
    expect(loadTheme(memory({ [THEME_KEY]: '{"mode":"neon","pen":"x","fontSize":9}' }))).toEqual(
      DEFAULT_THEME,
    );
    expect(loadTheme(memory({ [THEME_KEY]: 'not json' }))).toEqual(DEFAULT_THEME);
  });

  it('a stored pen wins over an old accent, which is not consulted', () => {
    const s = memory({ [THEME_KEY]: '{"mode":"light","pen":"green","accent":"rose"}' });
    expect(loadTheme(s)).toEqual({ mode: 'light', pen: 'green', fontSize: 'M' });
  });

  it('resolves system against the OS preference', () => {
    expect(resolvedScheme('system', true)).toBe('dark');
    expect(resolvedScheme('system', false)).toBe('light');
    expect(resolvedScheme('light', true)).toBe('light');
  });
});

describe('settings from before the highlighter (penFromLegacyAccent)', () => {
  it('gives a pen for every old accent and for junk', () => {
    for (const id of [...LEGACY_ACCENTS, 'mauve', '']) {
      expect(PENS.map((p) => p.id)).toContain(penFromLegacyAccent(id));
    }
  });

  it('is what loadTheme uses when only an accent is stored, keeping mode and size', () => {
    const s = memory({ [THEME_KEY]: '{"mode":"dark","accent":"amber","fontSize":"L"}' });
    expect(loadTheme(s)).toEqual({
      mode: 'dark',
      pen: penFromLegacyAccent('amber'),
      fontSize: 'L',
    });
  });

  it('starts everyone on orange, whatever accent they had', () => {
    for (const id of [...LEGACY_ACCENTS, 'mauve', '']) {
      expect(penFromLegacyAccent(id)).toBe('orange');
    }
  });
});

describe('applyTheme', () => {
  it('system: no data-theme, both theme-color metas follow their media', () => {
    const t = target();
    applyTheme(t, DEFAULT_THEME);
    expect(t.attrs.has('data-theme')).toBe(false);
    expect(t.props.get('--hl')).toBe('#FF9A2E');
    expect(t.props.get('--editor-font-size')).toBe('1.0625rem');
    expect(t.metas.map((m) => m.content)).toEqual(['#F7F8FC', '#060A22']);
  });

  it('dark: data-theme=dark, both metas dark, pen and size applied', () => {
    const t = target();
    applyTheme(t, { mode: 'dark', pen: 'green', fontSize: 'S' });
    expect(t.attrs.get('data-theme')).toBe('dark');
    expect(t.props.get('--hl')).toBe('#86E29B');
    expect(t.props.get('--editor-font-size')).toBe('0.9375rem');
    expect(t.metas.map((m) => m.content)).toEqual(['#060A22', '#060A22']);
  });

  it('light: both metas light', () => {
    const t = target();
    applyTheme(t, { mode: 'light', pen: 'yellow', fontSize: 'L' });
    expect(t.attrs.get('data-theme')).toBe('light');
    expect(t.metas.map((m) => m.content)).toEqual(['#F7F8FC', '#F7F8FC']);
  });
});

describe('toggleMode (the sun/moon button)', () => {
  it('flips the scheme on screen and pins it', () => {
    expect(toggleMode('system', true)).toBe('light');
    expect(toggleMode('system', false)).toBe('dark');
    expect(toggleMode('dark', false)).toBe('light');
    expect(toggleMode('light', true)).toBe('dark');
  });
});
