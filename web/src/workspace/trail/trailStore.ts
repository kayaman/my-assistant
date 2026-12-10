/**
 * M13 web shell state around the trail rules in @notes/core: where the trail of each vault
 * is kept (sessionStorage), where an opened note goes, read mode per note (session) and the
 * folder panel (remembered per device).
 */
import {
  emptyTrail,
  type Trail,
  trailAppend,
  trailFollow,
  trailFresh,
  trailParse,
  trailReplace,
} from '@notes/core';

type KV = Pick<Storage, 'getItem' | 'setItem'>;

export const trailKey = (vaultId: string) => `notes.trail.${vaultId}`;
export const READ_KEY = 'notes.read';
export const FOLDERS_KEY = 'notes.folders';

function read(storage: KV | undefined, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

function write(storage: KV | undefined, key: string, value: unknown) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // private mode or full storage: it only lasts for this page then
  }
}

export function loadTrail(storage: KV | undefined, vaultId: string): Trail {
  const raw = read(storage, trailKey(vaultId));
  return raw === undefined ? { ...emptyTrail } : trailParse(raw);
}

export function saveTrail(storage: KV | undefined, vaultId: string, trail: Trail): void {
  write(storage, trailKey(vaultId), trail);
}

/**
 * How a note is being opened. Nothing: from outside a column (tree, palette, search, tasks,
 * daily note, new note). `from`: a link in that column (`shift`: replace that column).
 * `beside`: as a new last column, keeping every column.
 */
export type Placement = { from?: number; shift?: boolean; beside?: boolean };

export function placeNote(t: Trail, id: string, how: Placement): Trail {
  if (how.beside) return trailAppend(t, id);
  if (how.from === undefined) return trailFresh(id);
  if (how.shift) return trailReplace(t, how.from, id);
  return trailFollow(t, how.from, id);
}

export function loadReadSet(storage: KV | undefined): Set<string> {
  const raw = read(storage, READ_KEY);
  return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
}

export function toggleReadSet(storage: KV | undefined, set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  write(storage, READ_KEY, [...next]);
  return next;
}

export function loadFolders(storage: KV | undefined): boolean {
  return read(storage, FOLDERS_KEY) !== false;
}

export function saveFolders(storage: KV | undefined, open: boolean): void {
  write(storage, FOLDERS_KEY, open);
}

/** Storage that may be missing or throw (private mode, sandboxed frames). */
export function sessionStore(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}
export function localStore(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
