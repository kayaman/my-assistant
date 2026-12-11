import type { NoteMeta, Tree, TreeFile } from './api';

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

/**
 * Where an attachment goes when there is no folder to put it in (an upload from a note at the
 * top level or with nothing open, a top-level zip entry): files never sit at the top level.
 */
export const FILES_FOLDER = 'Files';

/** The folder an upload goes to: the open note's folder, else FILES_FOLDER. */
export function uploadFolder(noteFolder: string | undefined): string {
  return noteFolder || FILES_FOLDER;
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

/** True when `p` is `folder` or lies below it (case-insensitive). '' is the root. */
export function isUnderFolder(p: string, folder: string): boolean {
  if (folder === '') return true;
  const k = pathKey(p);
  const f = pathKey(folder);
  return k === f || k.startsWith(`${f}/`);
}

/**
 * Path `p` after moving folder `from` to `to` (M12): the `from` prefix is replaced by `to`,
 * the rest keeps its casing. Paths outside `from` come back unchanged.
 */
export function remapPath(p: string, from: string, to: string): string {
  if (!from || !isUnderFolder(p, from)) return p;
  return to + p.slice(from.length);
}

/**
 * Why a folder move is refused, before looking at the vault: 'invalid_path' when `to` is
 * `from` itself or lies inside it. A case-only rename ('a' -> 'A') is allowed.
 */
export function checkFolderMove(from: string, to: string): 'invalid_path' | undefined {
  if (from === to) return 'invalid_path';
  if (pathKey(from) === pathKey(to)) return undefined;
  return isUnderFolder(to, from) ? 'invalid_path' : undefined;
}

/**
 * Everything deleting `folder` takes with it: the notes and files at any depth, and the
 * folder with its subfolders (also those only implied by a path), deepest first so each is
 * empty by the time it is deleted. Case-insensitive, like the server.
 */
export function folderContents(
  tree: Tree,
  folder: string,
): { notes: NoteMeta[]; files: TreeFile[]; folders: string[] } {
  const notes = tree.notes.filter((n) => isUnderFolder(n.path, folder));
  const files = (tree.files ?? []).filter((f) => isUnderFolder(f.folder, folder));
  const seen = new Map<string, string>();
  const add = (p: string) => {
    if (p && isUnderFolder(p, folder) && !seen.has(pathKey(p))) seen.set(pathKey(p), p);
  };
  add(folder);
  for (const f of tree.folders) add(f);
  for (const n of notes) for (const a of ancestorFolders(n.path)) add(a);
  for (const f of files) for (const a of [...ancestorFolders(f.folder), f.folder]) add(a);
  const depth = (p: string) => p.split('/').length;
  const folders = [...seen.values()].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
  return { notes, files, folders };
}
