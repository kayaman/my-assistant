import { titleFromPath } from './paths';

export type LinkCandidate = { id: string; path: string };

function byPath(a: LinkCandidate, b: LinkCandidate): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * Resolve the note id that `[[target]]` points at, or undefined.
 *
 * - Target with '/': exact full-path match, case-insensitive, '.md' optional.
 * - Otherwise: match by title (basename without '.md'), case-insensitive.
 */
export function resolveWikilink(
  target: string,
  fromPath: string,
  candidates: LinkCandidate[],
): string | undefined {
  const t = target.trim().replaceAll('\\', '/').replace(/^\/+/, '');

  if (t.includes('/')) {
    const key = t.replace(/\.md$/i, '').toLowerCase();
    const hits = candidates
      .filter((c) => {
        const p = c.path.toLowerCase();
        return p === key || p.replace(/\.md$/, '') === key;
      })
      .sort(byPath);
    return hits[0]?.id;
  }

  const wanted = t.replace(/\.md$/i, '').toLowerCase();
  const hits = candidates
    .filter((c) => titleFromPath(c.path).toLowerCase() === wanted)
    .sort(byPath);

  // TODO(user): choose the tie-break when several notes share this title.
  // Options (pick one, then un-skip the matching test in test/links.test.ts):
  //   1. first match   - what happens now: lowest path in sort order. Stable, but arbitrary.
  //   2. same folder   - prefer a hit whose parentFolder equals parentFolder(fromPath),
  //                      then fall back to the first match. Like a relative link.
  //   3. shortest path - prefer the hit with the fewest segments (closest to the vault
  //                      root), as Obsidian does; ties fall back to the first match.
  // `fromPath` is only used by option 2.
  void fromPath;
  return hits[0]?.id;
}

/** A file as resolveEmbed needs it; `folder` missing = vault root (pre-M11b items). */
export type EmbedCandidate = { id: string; name: string; folder?: string };

function filePath(c: EmbedCandidate): string {
  return c.folder ? `${c.folder}/${c.name}` : c.name;
}

/**
 * M11b: the file `![[target]]` in a note inside `noteFolder` ('' = root) points at.
 *
 * 1. Target with '/': exact vault path (case-insensitive), nothing else.
 * 2. Same folder as the note, then each ancestor folder up to the root. Every pre-M11b
 *    file lives at the root, so its embeds keep resolving.
 * 3. Anywhere else: the shortest path (fewest segments), then alphabetical.
 * `|alias` and `#fragment` are ignored.
 */
export function resolveEmbed<T extends EmbedCandidate>(
  target: string,
  noteFolder: string,
  files: readonly T[],
): T | undefined {
  const t = (target.split(/[|#]/)[0] ?? '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .toLowerCase();
  if (!t) return undefined;

  if (t.includes('/')) return files.find((c) => filePath(c).toLowerCase() === t);

  const named = files.filter((c) => c.name.toLowerCase() === t);
  if (named.length === 0) return undefined;
  const inFolder = (folder: string) => named.find((c) => (c.folder ?? '').toLowerCase() === folder);

  const segs = noteFolder.toLowerCase().split('/').filter(Boolean);
  for (let n = segs.length; n >= 0; n--) {
    const hit = inFolder(segs.slice(0, n).join('/'));
    if (hit) return hit;
  }

  const depth = (c: T) => filePath(c).split('/').length;
  return [...named].sort((a, b) => {
    const d = depth(a) - depth(b);
    if (d !== 0) return d;
    const pa = filePath(a).toLowerCase();
    const pb = filePath(b).toLowerCase();
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  })[0];
}
