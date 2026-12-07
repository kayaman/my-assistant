import type { NoteMeta } from '@notes/core';

/**
 * Score `query` as a case-insensitive subsequence of `text`. Higher is better; -1 = no match.
 * Rewards consecutive runs, matches at word starts, and a match at the very start.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  let score = 0;
  let ti = 0;
  let run = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    const prev = t[found - 1];
    const wordStart = found === 0 || prev === ' ' || prev === '/' || prev === '-' || prev === '_';
    run = found === ti ? run + 1 : 0;
    score += 1 + run * 2 + (wordStart ? 3 : 0) + (found === 0 ? 4 : 0);
    ti = found + 1;
  }
  // Prefer shorter texts among equal matches.
  return score - t.length * 0.01;
}

/** Notes whose title or path fuzzy-match `query`, best first. Title matches weigh more. */
export function fuzzyFilter(query: string, notes: readonly NoteMeta[]): NoteMeta[] {
  if (!query.trim()) return [...notes].sort((a, b) => a.path.localeCompare(b.path));
  const scored: { n: NoteMeta; s: number }[] = [];
  for (const n of notes) {
    const title = fuzzyScore(query, n.title);
    const path = fuzzyScore(query, n.path);
    const s = Math.max(title >= 0 ? title + 2 : -1, path);
    if (s >= 0) scored.push({ n, s });
  }
  return scored.sort((a, b) => b.s - a.s || a.n.path.localeCompare(b.n.path)).map((x) => x.n);
}
