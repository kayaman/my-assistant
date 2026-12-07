import type { NoteMeta } from '@notes/core';

export type Wikilink = { target: string; alias?: string; heading?: string };

/** Split the inside of `[[target#heading|alias]]`. */
export function parseWikilink(raw: string): Wikilink {
  const [left = '', alias] = splitOnce(raw, '|');
  const [target = '', heading] = splitOnce(left, '#');
  const out: Wikilink = { target: target.trim() };
  if (heading?.trim()) out.heading = heading.trim();
  if (alias?.trim()) out.alias = alias.trim();
  return out;
}

function splitOnce(s: string, sep: string): [string, string | undefined] {
  const i = s.indexOf(sep);
  return i < 0 ? [s, undefined] : [s.slice(0, i), s.slice(i + 1)];
}

const stripMd = (s: string) => s.replace(/\.md$/i, '');

/**
 * Find the note a wikilink points at. A target with '/' is a vault path (the '.md' is
 * optional); otherwise it matches note titles. Both compare case-insensitively. When several
 * notes share a title the shortest path wins, then alphabetical, so the pick is stable.
 * (The server-side rule in packages/core is the owner's call; keep these in step once it lands.)
 */
export function resolveWikilink(raw: string, notes: readonly NoteMeta[]): NoteMeta | undefined {
  const { target } = parseWikilink(raw);
  if (!target) return undefined;
  const want = stripMd(target).toLowerCase();
  if (target.includes('/')) {
    return notes.find((n) => stripMd(n.path).toLowerCase() === want);
  }
  let best: NoteMeta | undefined;
  for (const n of notes) {
    if (n.title.toLowerCase() !== want) continue;
    if (
      !best ||
      n.path.length < best.path.length ||
      (n.path.length === best.path.length && n.path < best.path)
    ) {
      best = n;
    }
  }
  return best;
}

/** Where clicking a dangling `[[target]]` creates the note: the vault root, or its own path. */
export function newNotePathFor(raw: string): string {
  const { target } = parseWikilink(raw);
  return `${stripMd(target)}.md`;
}
