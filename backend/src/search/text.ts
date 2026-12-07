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
  let out = '';
  for (const ch of text) {
    const lower = ch.toLowerCase();
    const bare = lower.normalize('NFD').replace(MARKS, '');
    out += bare.length === ch.length ? bare : lower.length === ch.length ? lower : ch;
  }
  return out;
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

/** [start, end) of every whole-word occurrence of `terms` (already folded) in `text`. */
export function findTerms(text: string, terms: readonly string[]): [number, number][] {
  const folded = fold(text);
  const out: [number, number][] = [];
  for (const term of new Set(terms.map(fold).filter(Boolean))) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'gu');
    for (const m of folded.matchAll(re)) out.push([m.index, m.index + term.length]);
  }
  out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  // Drop ranges nested in, or overlapping, an earlier one.
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged.at(-1);
    if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

const ELLIPSIS = '…';

/**
 * About `size` characters of `text` around the first occurrence of any of `terms` (the
 * document terms MiniSearch matched), with the [start, end) offsets of every occurrence that
 * falls inside the snippet. Without an occurrence, the start of the text.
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
