/**
 * Deleting a folder that isn't empty: the server removes only empty folders, so its notes
 * and attachments go to the trash first (each restorable from there), then the folders,
 * deepest first. A note that changed meanwhile, or has edits not yet sent, is kept: so are
 * the folders that still hold it.
 */
import type { folderContents, NoteMeta, TreeFile } from '@notes/core';
import { t, tn } from '../i18n';

type Contents = ReturnType<typeof folderContents>;

export function folderDeleteSummary(c: Contents): string {
  const top = c.folders[c.folders.length - 1] ?? '';
  const subfolders = c.folders.length - 1;
  if (!c.notes.length && !c.files.length && !subfolders)
    return t('workspace.folderDelete.empty', { name: top });
  const parts = [
    c.notes.length ? tn('workspace.folderDelete.notes', c.notes.length) : '',
    c.files.length ? tn('workspace.folderDelete.attachments', c.files.length) : '',
    subfolders ? tn('workspace.folderDelete.subfolders', subfolders) : '',
  ].filter(Boolean);
  const list =
    parts.length > 1
      ? t('workspace.folderDelete.and', {
          list: parts.slice(0, -1).join(', '),
          last: parts[parts.length - 1] ?? '',
        })
      : (parts[0] ?? '');
  return t('workspace.folderDelete.summary', { name: top, list });
}

export type FolderDeleteDeps = {
  /** 'kept': the note changed meanwhile or has edits not yet sent; it stays. */
  trashNote: (note: NoteMeta) => Promise<'ok' | 'kept'>;
  trashFile: (file: TreeFile) => Promise<void>;
  deleteFolder: (path: string) => Promise<void>;
};

export async function trashFolder(
  c: Contents,
  deps: FolderDeleteDeps,
): Promise<{ notes: NoteMeta[]; files: TreeFile[]; kept: NoteMeta[]; folderGone: boolean }> {
  const notes: NoteMeta[] = [];
  const kept: NoteMeta[] = [];
  for (const n of c.notes) ((await deps.trashNote(n)) === 'ok' ? notes : kept).push(n);
  const files: TreeFile[] = [];
  for (const f of c.files) {
    await deps.trashFile(f);
    files.push(f);
  }
  let folderGone = true;
  for (const p of c.folders) {
    try {
      await deps.deleteFolder(p);
    } catch (e) {
      // Still holds a kept note (or something added meanwhile): leave it.
      if ((e as { status?: number }).status !== 409) throw e;
      folderGone = false;
    }
  }
  return { notes, files, kept, folderGone };
}

/**
 * Undo: the server puts a restored note back with its folders, but a restored file whose
 * folder is gone lands in the root. So: notes, then the folders (outermost first; one that
 * exists already is fine), then the files.
 */
export async function restoreFolderContents(
  trashed: { notes: NoteMeta[]; files: TreeFile[] },
  folders: readonly string[],
  deps: {
    restoreNote: (note: NoteMeta) => Promise<void>;
    createFolder: (path: string) => Promise<void>;
    restoreFile: (file: TreeFile) => Promise<void>;
  },
): Promise<void> {
  await Promise.all(trashed.notes.map(deps.restoreNote));
  for (const p of [...folders].reverse()) {
    try {
      await deps.createFolder(p);
    } catch (e) {
      if ((e as { status?: number }).status !== 409) throw e;
    }
  }
  await Promise.all(trashed.files.map(deps.restoreFile));
}
