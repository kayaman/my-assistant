/**
 * M9 appearance: light/dark/system, a highlighter pen and the editor text size. Stored per
 * device in localStorage under `notes.theme` (wiped with the rest of `notes.*` when the account
 * is deleted). The stylesheet keys its colour variables on `:root[data-theme]`, falling back to
 * prefers-color-scheme when the attribute is absent (system). The ink is fixed; the pen arrives
 * as the `--hl` custom property and the light scheme's swipes are mixed from it with color-mix().
 */
export type ThemeMode = 'system' | 'light' | 'dark';
export type FontSize = 'S' | 'M' | 'L';
export type PenId = 'orange' | 'yellow' | 'pink' | 'green';
export type Pen = { id: PenId; label: string; color: string };
export type ThemePrefs = { mode: ThemeMode; pen: PenId; fontSize: FontSize };

/**
 * The highlighter: the fill behind the blanks you fill in and the row you are on, with `hl-ink`
 * (#0B1446) on it. Shared with the Flutter app (`pens` in app_settings.dart): same names, order
 * and colours. The first is the default.
 */
export const PENS: readonly Pen[] = [
  { id: 'orange', label: 'Orange', color: '#FF9A2E' },
  { id: 'yellow', label: 'Yellow', color: '#FFEE33' },
  { id: 'pink', label: 'Pink', color: '#FF9EC4' },
  { id: 'green', label: 'Green', color: '#86E29B' },
];

/** The old "Accent" presets' ids (before the highlighter); a stored `accent` is one of them. */
export const LEGACY_ACCENTS = [
  'cobalt',
  'teal',
  'blue',
  'green',
  'purple',
  'rose',
  'amber',
] as const;

/**
 * The first pen for someone whose stored settings predate the highlighter: their `notes.theme`
 * has an `accent` (one of {@link LEGACY_ACCENTS}, or junk) and no `pen`. loadTheme calls this
 * only when `pen` is missing or unknown, so a pen chosen later always wins. Must return one of
 * {@link PENS}' ids for any input, junk included.
 */
export function penFromLegacyAccent(_id: string): PenId {
  // Everyone starts on orange, whatever accent they had: the new look as it is meant to be seen,
  // and another pen is one tap away in Settings. The Dart port in app_settings.dart matches.
  return 'orange';
}

/** M13: Medium is the spec's 17 px body. */
export const FONT_SIZES: Record<FontSize, { label: string; rem: string }> = {
  S: { label: 'Small', rem: '0.9375rem' },
  M: { label: 'Medium', rem: '1.0625rem' },
  L: { label: 'Large', rem: '1.25rem' },
};

/** The page (`--bg`); the browser chrome (theme-color) matches it. */
export const PAPER = { light: '#F7F8FC', dark: '#060A22' } as const;

export const THEME_KEY = 'notes.theme';
export const DEFAULT_THEME: ThemePrefs = { mode: 'system', pen: 'orange', fontSize: 'M' };

const isPen = (v: unknown): v is PenId => PENS.some((p) => p.id === v);

type KV = Pick<Storage, 'getItem' | 'setItem'>;

export function loadTheme(storage: KV | undefined): ThemePrefs {
  try {
    const raw = JSON.parse(storage?.getItem(THEME_KEY) ?? '{}') as Partial<
      Record<keyof ThemePrefs | 'accent', unknown>
    >;
    return {
      mode: raw.mode === 'light' || raw.mode === 'dark' ? raw.mode : DEFAULT_THEME.mode,
      pen: isPen(raw.pen)
        ? raw.pen
        : typeof raw.accent === 'string'
          ? penFromLegacyAccent(raw.accent)
          : DEFAULT_THEME.pen,
      fontSize:
        raw.fontSize === 'S' || raw.fontSize === 'L' ? raw.fontSize : DEFAULT_THEME.fontSize,
    };
  } catch {
    return { ...DEFAULT_THEME };
  }
}

export function saveTheme(storage: KV | undefined, prefs: ThemePrefs): void {
  try {
    storage?.setItem(THEME_KEY, JSON.stringify(prefs));
  } catch {
    // private mode or full storage: the theme still applies for this visit
  }
}

export function resolvedScheme(mode: ThemeMode, systemDark: boolean): 'light' | 'dark' {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}

/**
 * The sun/moon button: flip the scheme the user sees now and pin it. From System that means the
 * opposite of what the OS asks for, so the click always changes the screen; Settings → Appearance
 * offers System again.
 */
export function toggleMode(mode: ThemeMode, systemDark: boolean): 'light' | 'dark' {
  return resolvedScheme(mode, systemDark) === 'dark' ? 'light' : 'dark';
}

/** What applyTheme touches; the DOM in the app, a fake in tests. */
export type ThemeTarget = {
  setAttr: (name: string, value: string | undefined) => void;
  setProp: (name: string, value: string) => void;
  themeColorMetas: () => { media: string | null; set: (content: string) => void }[];
};

export function applyTheme(target: ThemeTarget, prefs: ThemePrefs): void {
  const pen = PENS.find((p) => p.id === prefs.pen) ?? (PENS[0] as Pen);
  target.setAttr('data-theme', prefs.mode === 'system' ? undefined : prefs.mode);
  target.setProp('--hl', pen.color);
  target.setProp('--editor-font-size', FONT_SIZES[prefs.fontSize].rem);
  for (const meta of target.themeColorMetas()) {
    const media = meta.media ?? '';
    const scheme =
      prefs.mode === 'system' ? (media.includes('dark') ? 'dark' : 'light') : prefs.mode;
    meta.set(PAPER[scheme]);
  }
}

export function domThemeTarget(doc: Document = document): ThemeTarget {
  const root = doc.documentElement;
  return {
    setAttr: (name, value) =>
      value === undefined ? root.removeAttribute(name) : root.setAttribute(name, value),
    setProp: (name, value) => root.style.setProperty(name, value),
    themeColorMetas: () =>
      [...doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((m) => ({
        media: m.getAttribute('media'),
        set: (c: string) => m.setAttribute('content', c),
      })),
  };
}

function local(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Apply the stored theme as early as possible (main.tsx), before the first paint. */
export function applyStoredTheme(): ThemePrefs {
  const prefs = loadTheme(local());
  applyTheme(domThemeTarget(), prefs);
  return prefs;
}

/** Save and apply; Settings calls this on every change. */
export function setTheme(prefs: ThemePrefs): void {
  saveTheme(local(), prefs);
  applyTheme(domThemeTarget(), prefs);
}
