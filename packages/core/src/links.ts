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
