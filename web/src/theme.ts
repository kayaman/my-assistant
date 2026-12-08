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

/** Shared with the Flutter app (same ids and colours). `light` is used on paper, `dark` at night. */
export const ACCENTS: readonly Accent[] = [
  { id: 'petrol', label: 'Petrol', light: '#1f5d77', dark: '#86bfd1' },
  { id: 'forest', label: 'Forest', light: '#2f6b47', dark: '#8fcca5' },
  { id: 'indigo', label: 'Indigo', light: '#3b4fa0', dark: '#a3b1ec' },
  { id: 'plum', label: 'Plum', light: '#6d3f74', dark: '#cfa2d6' },
  { id: 'rust', label: 'Rust', light: '#9a4a1f', dark: '#e5a27a' },
  { id: 'graphite', label: 'Graphite', light: '#44555b', dark: '#b0bcbb' },
];

export const FONT_SIZES: Record<FontSize, { label: string; rem: string }> = {
  S: { label: 'Small', rem: '1.0625rem' },
  M: { label: 'Medium', rem: '1.1875rem' },
  L: { label: 'Large', rem: '1.375rem' },
};

/** Paper colours; the browser chrome (theme-color) matches the page. */
const PAPER = { light: '#f5f6f2', dark: '#1a2023' } as const;

export const THEME_KEY = 'notes.theme';
export const DEFAULT_THEME: ThemePrefs = { mode: 'system', accent: 'petrol', fontSize: 'M' };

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
