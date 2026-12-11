/**
 * M12: moving notes, attachments and folders between folders. The rules here are shared by
 * the "Move to folder…" picker, "Rename folder…" and drag-and-drop in the sidebar.
 * A folder move is a server job (packages/core/src/api.ts "Folder move / rename (M12)").
 */
import {
  checkFolderMove,
  FILES_FOLDER,
  isUnderFolder,
  type Job,
  parentFolder,
  pathKey,
} from '@notes/core';
import { type Api, ApiError, NotFoundError, PathTakenError } from './api';
import { pollJob } from './transfer';

export { folderExists, prunePins, remapPins } from './offline/attachments';

/** What can be moved into a folder. */
export type MoveItem =
  | { kind: 'note'; id: string; path: string; title: string }
  | { kind: 'file'; id: string; name: string; folder: string }
  | { kind: 'folder'; path: string };

/** The folder an item sits in ('' = the vault root). */
export const folderOfItem = (item: MoveItem): string =>
  item.kind === 'file' ? item.folder : parentFolder(item.path);

/** The item's name as the user sees it. */
export const nameOfItem = (item: MoveItem): string =>
  item.kind === 'file'
    ? item.name
    : item.kind === 'note'
      ? item.title
      : item.path.slice(item.path.lastIndexOf('/') + 1);

/**
 * Dropping (or picking) `target` for `item`: 'ok'; 'same' when it already sits there (a
 * no-op); 'invalid' for a folder dropped on itself or anywhere inside it, and for an
 * attachment dropped on the vault root (files live in folders).
 */
export function dropRule(item: MoveItem, target: string): 'ok' | 'same' | 'invalid' {
  if (item.kind === 'folder' && isUnderFolder(target, item.path) && target !== '') {
    return 'invalid';
  }
  if (item.kind === 'file' && target === '') return 'invalid';
  return pathKey(folderOfItem(item)) === pathKey(target) ? 'same' : 'ok';
}

const sortFolders = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * The picker's choices: the root first, then every folder (also those only implied by note
 * paths) alphabetically. With `moving`, that folder and its subtree are left out.
 */
export function pickerFolders(
  folders: readonly string[],
  moving?: string,
  notePaths: readonly string[] = [],
): string[] {
  const seen = new Map<string, string>();
  const add = (f: string) => {
    if (f && !seen.has(pathKey(f))) seen.set(pathKey(f), f);
  };
  for (const f of folders) add(f);
  for (const p of notePaths) {
    const parts = p.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) add(parts.slice(0, i).join('/'));
  }
  const list = [...seen.values()]
    .filter((f) => moving === undefined || !isUnderFolder(f, moving))
    .sort(sortFolders);
  return ['', ...list];
}

/**
 * The picker's choices for an attachment: every folder but the vault root; with no folder at
 * all, FILES_FOLDER (the move creates it).
 */
export function fileTargets(options: readonly string[]): string[] {
  const folders = options.filter((f) => f !== '');
  return folders.length ? folders : [FILES_FOLDER];
}

/** A note's path after moving it into `folder` (its file name is kept). */
export function movedNotePath(path: string, folder: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return folder ? `${folder}/${name}` : name;
}

/** A folder's path after moving it into `folder`. */
export const movedFolderPath = (path: string, folder: string): string =>
  movedNotePath(path, folder);

/** "Rename folder…": the same parent with a new last segment. */
export function renameTarget(path: string, name: string): string {
  const n = name.trim();
  if (n.includes('/') || n.includes('\\')) {
    throw new Error(
      'Folder names can’t contain a slash. To put it elsewhere, use Move to folder….',
    );
  }
  const parent = parentFolder(path);
  return parent ? `${parent}/${n}` : n;
}

/** What a refused or failed folder move means for the user. */
export function folderMoveErrorText(e: unknown, to: string): string {
  if (e && typeof e === 'object' && 'status' in e && 'kind' in e) {
    const job = e as Job;
    if (job.error === 'path_taken')
      return folderMoveErrorText(new PathTakenError(409, 'path_taken'), to);
    return `The folder couldn’t be moved${job.error ? ` (${job.error})` : ''}. Try again later.`;
  }
  if (e instanceof PathTakenError) return `There’s already a folder or note at “${to}”.`;
  if (e instanceof NotFoundError && e.code === 'folder_not_found') {
    return 'This folder no longer exists. It may have been moved or deleted on another device.';
  }
  if (e instanceof ApiError && e.code === 'invalid_path') {
    return 'A folder can’t be moved into itself, and folder names can’t use : * ? " < > | or start with a dot.';
  }
  if (e instanceof ApiError && e.code === 'job_running') {
    return 'Another folder is being moved in this library. Try again when it’s done.';
  }
  return `Couldn’t move the folder. ${e instanceof Error ? e.message : String(e)}`;
}

/** M12: items whose name was taken at the target stay where they were (stats.skipped). */
export const skippedText = (n: number, from: string): string =>
  `${n} ${n === 1 ? 'item' : 'items'} stayed in “${from}” because the name was taken.`;

export const NOT_FLUSHED = 'Some changes haven’t synced yet. Try again once they have.';

type MoveClient = Pick<Api, 'moveFolder' | 'job'>;

/**
 * Sends what's waiting first (`flush` says whether the vault's outbox is now empty), then
 * starts the move. Throws what the server refused, before anything moved.
 */
export async function startFolderMove(
  client: MoveClient,
  vaultId: string,
  from: string,
  to: string,
  flush: () => Promise<boolean>,
): Promise<Job> {
  if (checkFolderMove(from, to)) throw new ApiError(400, 'invalid_path');
  if (!(await flush())) throw new Error(NOT_FLUSHED);
  return (await client.moveFolder(vaultId, from, to)).job;
}

/** Polls a started move (the export/import polling) until it is done or failed. */
export const followFolderMove = (
  client: MoveClient,
  vaultId: string,
  job: Job,
  opts: { signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Job> => pollJob(async () => (await client.job(vaultId, job.id)).job, opts);

/** startFolderMove, then followFolderMove. */
export async function runFolderMove(
  client: MoveClient,
  vaultId: string,
  from: string,
  to: string,
  opts: {
    flush: () => Promise<boolean>;
    onStarted?: (job: Job) => void;
    signal?: AbortSignal;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<Job> {
  const job = await startFolderMove(client, vaultId, from, to, opts.flush);
  opts.onStarted?.(job);
  return followFolderMove(client, vaultId, job, { signal: opts.signal, sleep: opts.sleep });
}
