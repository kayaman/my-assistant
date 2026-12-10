/**
 * M11b "Keep attachments offline": which files a device keeps, per vault. A pinned folder
 * keeps every ready file in it and in its subfolders; '' (the vault root) keeps them all.
 * Folders compare case-insensitively, like the server's paths.
 */
import { isUnderFolder, remapPath, type TreeFile } from '@notes/core';
import { formatBytes } from '../files/upload';

const key = (folder: string) => folder.toLowerCase();

/** Whether a file in `folder` sits in `pinned` or below it. */
const inside = (folder: string, pinned: string) =>
  pinned === '' || key(folder) === key(pinned) || key(folder).startsWith(`${key(pinned)}/`);

/** The files in `folder` and its subfolders ('' = all). */
export function filesUnder<T extends { folder: string }>(files: readonly T[], folder: string): T[] {
  return files.filter((f) => inside(f.folder, folder));
}

/** The files a device keeps for these pinned folders. */
export function wantedFiles<T extends { folder: string }>(
  files: readonly T[],
  pinned: readonly string[],
): T[] {
  return files.filter((f) => pinned.some((p) => inside(f.folder, p)));
}

/** A folder is kept itself, or `via` a pinned ancestor (whose toggle governs it). */
export type PinState = { pinned: false } | { pinned: true; via?: string };

export function pinState(pinned: readonly string[], folder: string): PinState {
  if (pinned.some((p) => key(p) === key(folder))) return { pinned: true };
  const via = pinned.find((p) => p !== folder && inside(folder, p));
  return via === undefined ? { pinned: false } : { pinned: true, via };
}

/** The pinned list with `folder` added, or removed when it is pinned itself. */
export function togglePin(pinned: readonly string[], folder: string): string[] {
  return pinned.some((p) => key(p) === key(folder))
    ? pinned.filter((p) => key(p) !== key(folder))
    : [...pinned, folder];
}

export type SpaceCheck = { ok: true; needed: number } | { ok: false; message: string };

/**
 * Whether pinning `folder` fits in this browser's storage: the bytes of its files not held
 * yet against quota minus usage (navigator.storage.estimate()). No estimate: allowed.
 */
export function checkPinSpace(
  files: readonly TreeFile[],
  held: ReadonlySet<string>,
  folder: string,
  estimate: { quota?: number; usage?: number } | undefined,
): SpaceCheck {
  const needed = filesUnder(files, folder)
    .filter((f) => !held.has(f.id))
    .reduce((n, f) => n + f.size, 0);
  if (estimate?.quota === undefined) return { ok: true, needed };
  const free = Math.max(0, estimate.quota - (estimate.usage ?? 0));
  if (needed <= free) return { ok: true, needed };
  return {
    ok: false,
    message: `Not enough space on this device: these attachments need ${formatBytes(needed)}, and ${formatBytes(free)} is free.`,
  };
}

/** M12: pins at or under `from` follow the folder to `to` (on the device that moved it). */
export const remapPins = (pins: readonly string[], from: string, to: string): string[] =>
  pins.map((p) => (p === '' ? p : remapPath(p, from, to)));

type TreeLike = {
  folders: readonly string[];
  notes: readonly { path: string }[];
  files?: readonly { folder: string }[];
};

/** The folder is in the tree: listed, or holding a note or attachment somewhere below it. */
export function folderExists(tree: TreeLike, folder: string): boolean {
  if (folder === '') return true;
  return (
    tree.folders.some((f) => isUnderFolder(f, folder)) ||
    tree.notes.some((n) => isUnderFolder(n.path, folder)) ||
    (tree.files ?? []).some((f) => f.folder !== '' && isUnderFolder(f.folder, folder))
  );
}

/** Pins whose folder disappeared (moved or deleted elsewhere) are dropped. */
export const prunePins = (pins: readonly string[], tree: TreeLike): string[] =>
  pins.filter((p) => folderExists(tree, p));
