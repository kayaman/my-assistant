/**
 * Vault path rules. Paths are vault-relative, '/'-separated, with no leading
 * or trailing slash. Case is preserved; uniqueness is decided by `pathKey`.
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control chars is the point
const BAD_SEGMENT_CHARS = /[:*?"<>|\u0000-\u001f\u007f]/;

/** Canonicalize user input into a vault path, or throw `Error('invalid path')`. */
export function normalizePath(input: string): string {
  const segments: string[] = [];
  for (const raw of input.trim().replaceAll('\\', '/').split('/')) {
    const seg = raw.trim();
    if (raw === '') continue; // repeated or leading/trailing '/'
    if (seg === '.') continue;
    if (seg === '' || seg.startsWith('.') || BAD_SEGMENT_CHARS.test(seg)) {
      throw new Error('invalid path');
    }
    segments.push(seg);
  }
  if (segments.length === 0) throw new Error('invalid path');
  return segments.join('/');
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

/** True when the path ends in '.md' (any case) with a non-empty basename. */
export function isNotePath(p: string): boolean {
  const name = basename(p);
  return /\.md$/i.test(name) && name.slice(0, -3).trim() !== '';
}

/** Basename without a trailing '.md'. */
export function titleFromPath(p: string): string {
  return basename(p).replace(/\.md$/i, '');
}

/** Containing folder; '' for a root-level path. */
export function parentFolder(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** All folders above the path, outermost first: 'a/b/c.md' -> ['a', 'a/b']. */
export function ancestorFolders(p: string): string[] {
  const parts = p.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Lowercase form used for case-insensitive uniqueness checks. */
export function pathKey(p: string): string {
  return p.toLowerCase();
}
