/**
 * The interface strings. Every area keeps its own catalog in `messages/<area>.ts`, an `en` object
 * and a `ptBR` one typed to the same keys, so a missing translation fails the typecheck. `t()`
 * reads the current locale from a module store, so plain modules (commands.ts) can use it too;
 * components call `useT()` to re-render when the language changes.
 *
 * Placeholders are `{name}`. A key with `.one` / `.other` variants is a plural: `tn(key, n)`.
 */
import { Fragment, type ReactNode, useSyncExternalStore } from 'react';
import {
  type Locale,
  type LocalePref,
  loadLocalePref,
  resolveLocale,
  saveLocalePref,
} from './locale';
import { ALL_EN, ALL_PT, type MessageKey } from './messages';

export type { Locale, LocalePref } from './locale';
export type { MessageKey } from './messages';

function local(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function browserLanguages(): readonly string[] {
  const nav = globalThis.navigator;
  if (!nav) return [];
  return nav.languages?.length ? nav.languages : nav.language ? [nav.language] : [];
}

let pref: LocalePref = loadLocalePref(local());
let current: Locale = resolveLocale(pref, browserLanguages());
const listeners = new Set<() => void>();

function applyLang() {
  if (typeof document !== 'undefined') document.documentElement.lang = current;
}

/** main.tsx: set `<html lang>` before the first paint. */
export function applyStoredLocale(): Locale {
  pref = loadLocalePref(local());
  current = resolveLocale(pref, browserLanguages());
  applyLang();
  return current;
}

export function getLocale(): Locale {
  return current;
}

export function getLocalePref(): LocalePref {
  return pref;
}

/** Save, apply and re-render everything that reads strings. */
export function setLocalePref(next: LocalePref): void {
  pref = next;
  saveLocalePref(local(), next);
  current = resolveLocale(next, browserLanguages());
  applyLang();
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The current locale; re-renders the component when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

/** The stored preference (system / en / pt-BR); for Settings. */
export function useLocalePref(): LocalePref {
  return useSyncExternalStore(subscribe, getLocalePref, getLocalePref);
}

export type Vars = Record<string, string | number>;

/** `{name}`, but not the `{{argument}}` of a prompt shown as text. */
const HOLE = /(?<!\{)\{(\w+)\}(?!\})/g;

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(HOLE, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

function lookup(key: MessageKey, locale: Locale): string {
  return (locale === 'pt-BR' ? ALL_PT[key] : undefined) ?? ALL_EN[key];
}

/** The string for `key` in the current locale, placeholders filled. */
export function t(key: MessageKey, vars?: Vars): string {
  return fill(lookup(key, current), vars);
}

type PluralBase<K> = K extends `${infer B}.one` ? B : never;
export type PluralKey = PluralBase<MessageKey>;

/** `{n}` items: picks `key.one` or `key.other` by the locale's plural rules; `{n}` is filled. */
export function tn(key: PluralKey, n: number, vars?: Vars): string {
  // CLDR puts 0 with 1 in Portuguese ("0 nota"); Brazilian usage says "0 notas".
  const form = n !== 0 && new Intl.PluralRules(current).select(n) === 'one' ? 'one' : 'other';
  return t(`${key}.${form}` as MessageKey, { n, ...vars });
}

/**
 * A string with React nodes in it: `{name}` placeholders whose value is a node (a link, a
 * <strong>) are spliced in; string and number values are filled as text.
 */
export function tx(key: MessageKey, vars: Record<string, ReactNode>): ReactNode {
  const parts = lookup(key, current).split(/((?<!\{)\{\w+\}(?!\}))/);
  return parts.map((p, i) => {
    const m = /^\{(\w+)\}$/.exec(p);
    const name = m?.[1];
    const value = name && name in vars ? vars[name] : p;
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string never reorder
    return <Fragment key={i}>{value}</Fragment>;
  });
}

/** For components: `const { t, tn, tx, locale } = useT();` re-renders on a language change. */
export function useT() {
  const locale = useLocale();
  return { t, tn, tx, locale };
}

/** For tests: switch without touching storage. */
export function setLocaleForTest(next: Locale): void {
  current = next;
  for (const l of listeners) l();
}
