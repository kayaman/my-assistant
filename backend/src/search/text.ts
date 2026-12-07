/**
 * Text helpers shared by the indexer (what gets indexed) and the search route (snippets).
 * Everything here is plain text: snippets are never HTML, and offsets are UTF-16 indices.
 */

const MARKS = /\p{M}/gu;

/**
 * Lowercase and strip diacritics one character at a time, so `fold(s)` has exactly the same
 * length as `s` and offsets found in the folded text are valid in the original.
 */
export function fold(text: string): string {
  // ASCII in bulk; every other code point on its own (most text is mostly ASCII).
  return text.replace(/[A-Z]+/g, (s) => s.toLowerCase()).replace(NON_ASCII, foldChar);
}

const NON_ASCII = /[^\0-\x7f]/gu;

function foldChar(ch: string): string {
  const lower = ch.toLowerCase();
  const bare = lower.normalize('NFD').replace(MARKS, '');
  return bare.length === ch.length ? bare : lower.length === ch.length ? lower : ch;
}

/** Markdown to searchable plain text on a single line: syntax dropped, words kept. */
export function plainText(md: string): string {
  return md
    .replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '') // front matter
    .replace(/^[ \t]*(?:```|~~~).*$/gm, '') // code fence lines (content kept)
    .replace(/!?\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2') // [[target|alias]]
    .replace(/!?\[\[([^\]\n]+)\]\]/g, '$1') // [[target]], ![[embed]]
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1') // [text](url), ![alt](src)
    .replace(/<[^>\n]+>/g, ' ') // inline HTML tags
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '') // headings
    .replace(/^[ \t]*>[ \t]?/gm, '') // quotes
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '') // list items, tasks
    .replace(/(\*\*|__|~~|==)(?=\S)([^\n]*?\S)\1/g, '$2') // strong, strike, highlight
    .replace(/(^|[^\p{L}\p{N}*_])([*_])(?=\S)([^\n*_]*?\S)\2(?![\p{L}\p{N}])/gu, '$1$3') // em
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export type Snippet = { snippet: string; highlights: [number, number][] };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Only this much of the (folded) text is scanned for matches; snippets come from its start. */
export const MAX_SCAN_CHARS = 64 * 1024;
/** At most this many distinct terms are highlighted. */
export const MAX_TERMS = 16;

/**
 * [start, end) of every word in `text` that starts with one of the first MAX_TERMS distinct
 * `terms` (folded here too), within the first MAX_SCAN_CHARS characters. One combined regex, one pass: the
 * cost does not grow with the number of document terms a prefix or fuzzy query expanded to.
 */
export function findTerms(text: string, terms: readonly string[]): [number, number][] {
  const uniq = new Set<string>();
  for (const t of terms) {
    if (uniq.size >= MAX_TERMS) break;
    const f = fold(t);
    if (f) uniq.add(f);
  }
  if (!uniq.size) return [];
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${[...uniq].map(escapeRe).join('|')})[\\p{L}\\p{N}]*`,
    'giu',
  );
  const folded = fold(text.slice(0, MAX_SCAN_CHARS));
  const out: [number, number][] = [];
  // Matches never overlap and come in order; each extends to the end of its word.
  for (const m of folded.matchAll(re)) out.push([m.index, m.index + m[0].length]);
  return out;
}

const ELLIPSIS = '…';

/**
 * About `size` characters of `text` around the first word starting with any of `terms` (the
 * query's own terms, not the document terms they expanded to), with the [start, end) offsets
 * of every such word inside the snippet. Without an occurrence, the start of the text.
 */
export function makeSnippet(text: string, terms: readonly string[], size = 160): Snippet {
  if (!text) return { snippet: '', highlights: [] };
  const ranges = findTerms(text, terms);
  const first = ranges[0]?.[0] ?? 0;

  let start = Math.max(0, first - Math.floor(size / 4));
  let end = Math.min(text.length, start + size);
  start = Math.max(0, Math.min(start, end - size));
  // Snap to word boundaries, but never past the match.
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space >= 0 && space < first && space - start < 20) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    const lastHit = ranges.find((r) => r[0] >= first && r[1] <= end)?.[1] ?? first;
    if (space > lastHit && end - space < 20) end = space;
  }

  const pre = start > 0 ? ELLIPSIS : '';
  const post = end < text.length ? ELLIPSIS : '';
  const shift = pre.length - start;
  const highlights = ranges
    .filter(([a, b]) => a >= start && b <= end)
    .map(([a, b]) => [a + shift, b + shift] as [number, number]);
  return { snippet: `${pre}${text.slice(start, end).trimEnd()}${post}`, highlights };
}
