import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocaleForTest, t, tn, tx } from '../src/i18n';
import {
  detectLocale,
  LOCALE_KEY,
  loadLocalePref,
  resolveLocale,
  saveLocalePref,
  toggleLocale,
} from '../src/i18n/locale';
import { ALL_EN, ALL_PT } from '../src/i18n/messages';
import { Landing } from '../src/Landing';
import { DEFAULT_THEME } from '../src/theme';
import { AppearanceSection } from '../src/workspace/SettingsDialog';

const memory = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => m.set(k, v),
  };
};

afterEach(() => setLocaleForTest('en'));

describe('locale', () => {
  it('detects Portuguese from the browser and falls back to English', () => {
    expect(detectLocale(['pt-BR', 'en'])).toBe('pt-BR');
    expect(detectLocale(['pt'])).toBe('pt-BR');
    expect(detectLocale(['en-US'])).toBe('en');
    expect(detectLocale(['fr-FR'])).toBe('en');
    expect(detectLocale([])).toBe('en');
  });

  it('stores the choice under notes.* and ignores junk', () => {
    const s = memory();
    expect(loadLocalePref(s)).toBe('system');
    saveLocalePref(s, 'pt-BR');
    expect(s.getItem(LOCALE_KEY)).toBe('pt-BR');
    expect(LOCALE_KEY.startsWith('notes.')).toBe(true);
    expect(loadLocalePref(s)).toBe('pt-BR');
    s.setItem(LOCALE_KEY, 'klingon');
    expect(loadLocalePref(s)).toBe('system');
  });

  it('a pinned language wins over the browser; the button flips it', () => {
    expect(resolveLocale('en', ['pt-BR'])).toBe('en');
    expect(resolveLocale('system', ['pt-BR'])).toBe('pt-BR');
    expect(toggleLocale('en')).toBe('pt-BR');
    expect(toggleLocale('pt-BR')).toBe('en');
  });
});

describe('t', () => {
  it('reads the current language and fills placeholders', () => {
    expect(t('common.cancel')).toBe('Cancel');
    setLocaleForTest('pt-BR');
    expect(t('common.cancel')).toBe('Cancelar');
  });

  it("tx splices nodes into the sentence; a prompt's {{argument}} stays text", () => {
    expect(renderToStaticMarkup(<>{tx('common.save', {})}</>)).toBe('Save');
    expect(t('landing.hero.blankWord', { blank: 'x' })).toBe('{{blank}}');
  });

  it('every plural key has both forms', () => {
    const keys = Object.keys(ALL_EN);
    for (const k of keys.filter((k) => k.endsWith('.one'))) {
      expect(keys).toContain(k.replace(/\.one$/, '.other'));
    }
    const key = keys.find((k) => k.endsWith('.one'))?.replace(/\.one$/, '');
    if (key) {
      setLocaleForTest('pt-BR');
      const plural = (n: number) => tn(key as Parameters<typeof tn>[0], n);
      expect(plural(1)).toBe(t(`${key}.one` as keyof typeof ALL_EN, { n: 1 }));
      expect(plural(0)).toBe(t(`${key}.other` as keyof typeof ALL_EN, { n: 0 }));
    }
  });
});

describe('catalogs', () => {
  it('pt-BR has every key, and each has the same placeholders as English', () => {
    for (const [k, en] of Object.entries(ALL_EN)) {
      const pt = ALL_PT[k as keyof typeof ALL_PT];
      expect(pt, k).toBeTypeOf('string');
      const holes = (s: string) =>
        [...s.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)].map((m) => m[1]).sort();
      expect(holes(pt), k).toEqual(holes(en));
    }
  });

  it('pt-BR is actually translated (words Portuguese borrows as they are are allowed)', () => {
    const borrowed = new Set(
      'ok english português brasil prompt prompts skill skills tags editor markdown md pdf northwind'.split(
        ' ',
      ),
    );
    const words = (v: string) =>
      v
        .replace(/\{\w+\}/g, ' ')
        .toLowerCase()
        .split(/[^\p{L}]+/u)
        .filter(Boolean);
    const same = Object.entries(ALL_EN)
      .filter(([k, en]) => ALL_PT[k as keyof typeof ALL_PT] === en)
      .filter(([, en]) => words(en).some((w) => !borrowed.has(w)))
      .map(([k]) => k);
    expect(same).toEqual([]);
  });

  it('the MCP server names the same Settings path the pt-BR app shows', () => {
    const src = readFileSync(
      new URL('../../backend/src/mcp/connections.ts', import.meta.url),
      'utf8',
    );
    const path = /SETTINGS_PATH_PT = '([^']+)'/.exec(src)?.[1] ?? '';
    const [settings, connections] = path.split(' → ');
    const pt = Object.values(ALL_PT);
    expect(pt).toContain(settings);
    expect(pt).toContain(connections);
  });
});

describe('pages in pt-BR', () => {
  const noop = () => {};
  it('the landing page and Settings → Appearance switch language', () => {
    const landingEn = renderToStaticMarkup(<Landing apple={false} onSignIn={noop} />);
    setLocaleForTest('pt-BR');
    const landingPt = renderToStaticMarkup(<Landing apple={false} onSignIn={noop} />);
    expect(landingPt).not.toBe(landingEn);
    expect(landingPt).toContain(t('landing.signIn.google'));
    const settings = renderToStaticMarkup(
      <AppearanceSection prefs={DEFAULT_THEME} onChange={noop} />,
    );
    for (const word of ['Aparência', 'Idioma', 'Tema', 'Marca-texto', 'Português (Brasil)']) {
      expect(settings).toContain(word);
    }
  });
});
