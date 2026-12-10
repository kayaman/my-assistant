/**
 * M9 appearance: light/dark/system, an accent preset and the editor text size. Stored per
 * device in localStorage under `notes.theme` (wiped with the rest of `notes.*` when the account
 * is deleted). The stylesheet keys its colour variables on `:root[data-theme]`, falling back to
 * prefers-color-scheme when the attribute is absent (system); the accent arrives as the
 * `--accent-l` / `--accent-d` custom properties and its tints are derived with color-mix().
 */
export type ThemeMode = 'system' | 'light' | 'dark';
export type FontSize = 'S' | 'M' | 'L';
export type Accent = { id: string; label: string; light: string; dark: string };
export type ThemePrefs = { mode: ThemeMode; accent: string; fontSize: FontSize };

/**
 * Shared with the Flutter app: same names, order and colours (`light`). `dark` is a lighter
 * tint of the same hue for use on the dark paper (web only).
 */
export const ACCENTS: readonly Accent[] = [
  // M13: Cobalt is the default; the earlier six stay so a stored choice is kept.
  { id: 'cobalt', label: 'Cobalt', light: '#2545D3', dark: '#8FA5FF' },
  { id: 'teal', label: 'Teal', light: '#1F5D77', dark: '#86BFD1' },
  { id: 'blue', label: 'Blue', light: '#2563EB', dark: '#93B4F5' },
  { id: 'green', label: 'Green', light: '#2F7D4F', dark: '#8FCCA5' },
  { id: 'purple', label: 'Purple', light: '#7C3AED', dark: '#C4A5F7' },
  { id: 'rose', label: 'Rose', light: '#BE185D', dark: '#F19BC4' },
  { id: 'amber', label: 'Amber', light: '#B45309', dark: '#E8B27A' },
];

/** M13: Medium is the spec's 17 px body. */
export const FONT_SIZES: Record<FontSize, { label: string; rem: string }> = {
  S: { label: 'Small', rem: '0.9375rem' },
  M: { label: 'Medium', rem: '1.0625rem' },
  L: { label: 'Large', rem: '1.25rem' },
};

/** The colour behind the columns (M13 `--bg`); the browser chrome (theme-color) matches it. */
const PAPER = { light: '#E9ECEF', dark: '#0D0F12' } as const;

export const THEME_KEY = 'notes.theme';
export const DEFAULT_THEME: ThemePrefs = { mode: 'system', accent: 'cobalt', fontSize: 'M' };

type KV = Pick<Storage, 'getItem' | 'setItem'>;

export function loadTheme(storage: KV | undefined): ThemePrefs {
  try {
    const raw = JSON.parse(storage?.getItem(THEME_KEY) ?? '{}') as Partial<
      Record<keyof ThemePrefs, unknown>
    >;
    return {
      mode: raw.mode === 'light' || raw.mode === 'dark' ? raw.mode : DEFAULT_THEME.mode,
      accent: ACCENTS.some((a) => a.id === raw.accent)
        ? (raw.accent as string)
        : DEFAULT_THEME.accent,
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

/** What applyTheme touches; the DOM in the app, a fake in tests. */
export type ThemeTarget = {
  setAttr: (name: string, value: string | undefined) => void;
  setProp: (name: string, value: string) => void;
  themeColorMetas: () => { media: string | null; set: (content: string) => void }[];
};

export function applyTheme(target: ThemeTarget, prefs: ThemePrefs): void {
  const accent = ACCENTS.find((a) => a.id === prefs.accent) ?? (ACCENTS[0] as Accent);
  target.setAttr('data-theme', prefs.mode === 'system' ? undefined : prefs.mode);
  target.setProp('--accent-l', accent.light);
  target.setProp('--accent-d', accent.dark);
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
