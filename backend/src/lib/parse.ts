// replaced by @notes/core on merge
//
// Minimal stand-ins for packages/core/src/paths.ts and markdown.ts, which are being written
// on another branch. Same signatures; the backend imports these only through this file so the
// swap is a one-line re-export.

const BAD_CHARS = /[\\:*?"<>|]/;
const hasControlChar = (s: string) => [...s].some((c) => (c.codePointAt(0) ?? 0) < 0x20);

/** Vault-relative, '/'-separated, no leading/trailing slash. Throws on '..', empty or bad chars. */
export function normalizePath(input: string): string {
  if (typeof input !== 'string') throw new Error('path must be a string');
  const p = input.trim().replace(/^\/+|\/+$/g, '');
  if (!p) throw new Error('empty path');
  const segments = p.split('/');
  for (const s of segments) {
    if (!s.trim()) throw new Error('empty path segment');
    if (s === '.' || s === '..') throw new Error('relative path segment');
    if (BAD_CHARS.test(s) || hasControlChar(s)) throw new Error('bad character in path');
  }
  return segments.map((s) => s.trim()).join('/');
}

export function isNotePath(p: string): boolean {
  const base = p.split('/').pop() ?? '';
  return /\.md$/i.test(base) && base.length > 3;
}

export function titleFromPath(p: string): string {
  return (p.split('/').pop() ?? p).replace(/\.md$/i, '');
}

/** ancestorFolders('a/b/c.md') -> ['a', 'a/b'] */
export function ancestorFolders(p: string): string[] {
  const parts = p.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

export function pathKey(p: string): string {
  return p.toLowerCase();
}

export type ParsedLink = { target: string; alias?: string; heading?: string };

/** [[target#heading|alias]] links (embeds included) and #tags (lowercase, no '#'). */
export function parseNote(md: string): { links: ParsedLink[]; tags: string[] } {
  const text = md.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const links: ParsedLink[] = [];
  for (const m of text.matchAll(/\[\[([^\]\n]+?)\]\]/g)) {
    const [left = '', alias] = (m[1] ?? '').split('|', 2);
    const [target = '', heading] = left.split('#', 2);
    const link: ParsedLink = { target: target.trim() };
    if (alias?.trim()) link.alias = alias.trim();
    if (heading?.trim()) link.heading = heading.trim();
    links.push(link);
  }
  const tags = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_\-/]+)/gu)) {
    const tag = (m[1] ?? '').toLowerCase();
    if (/[^\d]/.test(tag)) tags.add(tag);
  }
  return { links, tags: [...tags] };
}
