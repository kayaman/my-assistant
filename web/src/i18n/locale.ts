/**
 * The interface language: English or Brazilian Portuguese. Stored per device in localStorage
 * under `notes.locale` (wiped with the rest of `notes.*` when the account is deleted), like the
 * theme. "system" follows the browser's languages; the EN/PT button and Settings → Appearance pin
 * one.
 */
export type Locale = 'en' | 'pt-BR';
export type LocalePref = Locale | 'system';

export const LOCALES: readonly Locale[] = ['en', 'pt-BR'];
export const LOCALE_KEY = 'notes.locale';

type KV = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * The language to show someone who hasn't picked one, from `navigator.languages` (most preferred
 * first, e.g. ['pt-BR', 'pt', 'en-US']). Must return one of {@link LOCALES} for any input, the
 * empty list included.
 */
export function detectLocale(languages: readonly string[]): Locale {
  // TODO(you): how should mixed lists map? This version only looks at the first language, so
  // ['en-US', 'pt-BR'] gets English, and any Portuguese (pt-PT, pt-AO, plain pt) gets pt-BR.
  const first = languages[0]?.toLowerCase() ?? '';
  return first === 'pt' || first.startsWith('pt-') ? 'pt-BR' : 'en';
}

export function loadLocalePref(storage: KV | undefined): LocalePref {
  try {
    const raw = storage?.getItem(LOCALE_KEY);
    return raw === 'en' || raw === 'pt-BR' ? raw : 'system';
  } catch {
    return 'system';
  }
}

export function saveLocalePref(storage: KV | undefined, pref: LocalePref): void {
  try {
    storage?.setItem(LOCALE_KEY, pref);
  } catch {
    // private mode or full storage: the language still applies for this visit
  }
}

export function resolveLocale(pref: LocalePref, languages: readonly string[]): Locale {
  return pref === 'system' ? detectLocale(languages) : pref;
}

/** The EN/PT button: flip the language on screen now and pin it. */
export function toggleLocale(current: Locale): Locale {
  return current === 'en' ? 'pt-BR' : 'en';
}
