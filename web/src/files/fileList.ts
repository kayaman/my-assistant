/**
 * M11b: the vault's attachments as the UI sees them. The tree's `files` (ready files, kept in
 * the offline copy and refreshed by every sync) is the source; GET /files adds what only it
 * knows (uploads not finished, full metadata). Without `tree.files` (a pre-M11b server or
 * cached tree) the list alone is used.
 */
import type { FileMeta, TreeFile } from '@notes/core';
import { NotFoundError, PathTakenError } from '../api';
import { t } from '../i18n';

export function mergeFiles(
  treeFiles: readonly TreeFile[] | undefined,
  listed: readonly FileMeta[] | undefined,
): FileMeta[] | undefined {
  const norm = (f: FileMeta): FileMeta => ({ ...f, folder: f.folder ?? '' });
  if (!treeFiles) return listed?.map(norm);
  const known = new Map((listed ?? []).map((f) => [f.id, f]));
  const ready = treeFiles.map(
    (t): FileMeta => ({
      createdAt: '',
      createdBy: '',
      ...known.get(t.id),
      ...t,
      status: 'ready',
    }),
  );
  const pending = (listed ?? []).filter((f) => f.status !== 'ready').map(norm);
  return [...ready, ...pending];
}

/** The folders that hold files: the root first, then alphabetically. */
export function fileFolders(files: readonly { folder: string }[]): string[] {
  const seen = new Map<string, string>();
  for (const f of files)
    if (!seen.has(f.folder.toLowerCase())) seen.set(f.folder.toLowerCase(), f.folder);
  return [...seen.values()].sort((a, b) =>
    a === '' ? -1 : b === '' ? 1 : a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

export const folderLabel = (folder: string) => folder || t('note.file.libraryRoot');

/** The folder of a note path ('' at the root). */
export const noteFolderOf = (path: string | undefined) =>
  path?.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

/** What a refused move (PATCH files/{id}) means for the user. */
export function moveErrorText(e: unknown, name: string, folder: string): string {
  if (e instanceof PathTakenError) {
    const where = folder ? `“${folder}”` : t('note.file.libraryRootWhere');
    return t('note.file.taken', { where, name });
  }
  if (e instanceof NotFoundError && e.code === 'folder_not_found') {
    return t('note.file.folderGone', { folder });
  }
  return e instanceof Error ? e.message : String(e);
}

/** Types a browser may show inline from a same-origin blob: URL without running script. */
const INLINE =
  /^(image\/(png|jpe?g|gif|webp|avif|bmp)|application\/pdf|text\/plain|audio\/.+|video\/.+)$/;

/**
 * The type to give a local copy's object URL. A blob: URL has the app's origin, so anything
 * that could run script (HTML, SVG, XML…) becomes a download instead.
 */
export function inlineType(contentType: string): string {
  const t = contentType.toLowerCase();
  return INLINE.test(t) ? t : 'application/octet-stream';
}
