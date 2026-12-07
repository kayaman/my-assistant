import { type NoteMeta, resolveWikilink as resolveCore } from '@notes/core';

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
 * Find the note a wikilink points at. Delegates to @notes/core so the web app and the server
 * agree; the tie-break between notes that share a title is the rule in core's resolveWikilink.
 */
export function resolveWikilink(
  raw: string,
  notes: readonly NoteMeta[],
  fromPath = '',
): NoteMeta | undefined {
  const { target } = parseWikilink(raw);
  if (!target) return undefined;
  const id = resolveCore(target, fromPath, notes as NoteMeta[]);
  return id === undefined ? undefined : notes.find((n) => n.id === id);
}

/** Where clicking a dangling `[[target]]` creates the note: the vault root, or its own path. */
export function newNotePathFor(raw: string): string {
  const { target } = parseWikilink(raw);
  return `${stripMd(target)}.md`;
}
