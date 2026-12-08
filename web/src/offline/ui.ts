/** M10 UI rules: the status chip, online-only actions, and live updates to the open note. */
import type { Note, Tree } from '@notes/core';
import { isNetworkError } from './net';
import type { SyncStatus } from './sync';

export const OFFLINE_HINT = 'Not available offline';

export type SyncTone = 'offline' | 'busy' | 'ok';

/** "Offline · 3 changes waiting" / "Syncing…" / "Synced". */
export function syncLabel(s: SyncStatus): { text: string; tone: SyncTone } {
  if (!s.online) {
    const waiting =
      s.pending === 0 ? '' : ` · ${s.pending} ${s.pending === 1 ? 'change' : 'changes'} waiting`;
    return { text: `Offline${waiting}`, tone: 'offline' };
  }
  // A routine poll (nothing to send, synced before) doesn't flash "Syncing…".
  if (s.pending > 0 || (s.syncing && s.lastSyncedAt === undefined)) {
    return { text: 'Syncing…', tone: 'busy' };
  }
  return { text: 'Synced', tone: 'ok' };
}

/** Menu items that need the server: disabled offline, with a tooltip saying why. */
export function onlineOnly<T extends object>(
  item: T,
  offline: boolean,
): T | (T & { disabled: true; hint: string }) {
  return offline ? { ...item, disabled: true, hint: OFFLINE_HINT } : item;
}

/**
 * A newer version of the open note arrived from elsewhere. Without local changes the editor
 * takes it in place ('replace', or just its version when the text is the same: 'adopt');
 * with local changes it's left alone, and the next save meets it as a 409 (conflict flow).
 */
export function remoteUpdate(
  editor: { hasLocalChanges: boolean; version: number; text: string },
  note: Note,
): 'replace' | 'adopt' | 'ignore' {
  if (editor.hasLocalChanges || note.version <= editor.version) return 'ignore';
  return note.body === editor.text ? 'adopt' : 'replace';
}

type TreeSource = {
  online: boolean;
  sync: () => Promise<void>;
  readTree: (vaultId: string) => Promise<Tree | undefined>;
};

/**
 * The vault tree query: online, a sync first (joins the running one); then the local copy.
 * Nothing held locally: `fetchTree` (the plain GET), whose error explains what's wrong.
 */
export function treeQueryFn(
  engine: TreeSource,
  vaultId: string,
  fetchTree: (vaultId: string) => Promise<Tree>,
): () => Promise<Tree> {
  return async () => {
    if (engine.online) {
      try {
        await engine.sync();
      } catch (e) {
        if (!isNetworkError(e)) throw e;
      }
    }
    return (await engine.readTree(vaultId)) ?? fetchTree(vaultId);
  };
}
