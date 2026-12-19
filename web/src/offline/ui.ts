/** M10 UI rules: the status chip, online-only actions, and live updates to the open note. */
import type { Note, Tree } from '@notes/core';
import { t, tn } from '../i18n';
import { isNetworkError } from './net';
import type { SyncStatus } from './sync';

/**
 * The English hint, kept for tests and for callers not yet switched; show people
 * `offlineHint()`, which follows the language.
 */
export const OFFLINE_HINT = 'Not available offline';
export const offlineHint = (): string => t('note.offline.hint');

export type SyncTone = 'offline' | 'busy' | 'ok' | 'error';

/**
 * "Offline · 3 changes waiting" / "Moving folder…" (M12) / "Syncing…" / "Downloading 3
 * attachments…" (M11b) / "2 couldn't sync" / "Synced".
 */
export function syncLabel(
  s: SyncStatus,
  extra: { movingFolder?: boolean } = {},
): { text: string; tone: SyncTone } {
  const failed = s.failed ?? 0;
  const refused = tn('note.sync.refused', failed);
  if (!s.online) {
    const waiting =
      s.pending > 0
        ? ` · ${tn('note.sync.waiting', s.pending)}`
        : failed > 0
          ? ` · ${refused}`
          : '';
    return { text: `${t('note.sync.offline')}${waiting}`, tone: 'offline' };
  }
  // M12: a folder move job runs on the server; the chip says so until it is done.
  if (extra.movingFolder) return { text: t('note.sync.movingFolder'), tone: 'busy' };
  if (s.pending > 0) return { text: t('note.sync.syncing'), tone: 'busy' };
  const n = s.downloading ?? 0;
  if (n > 0) return { text: tn('note.sync.downloading', n), tone: 'busy' };
  // Refused writes are never resent: they wait for the user, not for a sync.
  if (failed > 0) return { text: refused, tone: 'error' };
  // A routine poll (nothing to send, synced before) doesn't flash "Syncing…".
  if (s.syncing && s.lastSyncedAt === undefined)
    return { text: t('note.sync.syncing'), tone: 'busy' };
  return { text: t('note.sync.synced'), tone: 'ok' };
}

/** Menu items that need the server: disabled offline, with a tooltip saying why. */
export function onlineOnly<T extends object>(
  item: T,
  offline: boolean,
): T | (T & { disabled: true; hint: string }) {
  return offline ? { ...item, disabled: true, hint: offlineHint() } : item;
}

/**
 * Online-only actions on a note (publish, pins, attach, history, share) need the server:
 * offline, and for a note not created there yet (temp id). M11a: rename, move and trash
 * don't; they go through the sync engine.
 */
export const needsServerFor = (offline: boolean, noteId: string | undefined): boolean =>
  offline || !!noteId?.startsWith('tmp-');

/** "Share…" (public link or Markdown): disabled where the note can't be read from the server. */
export function shareAction(onSelect: () => void, localOnly: boolean) {
  return onlineOnly({ label: t('note.share'), onSelect }, localOnly);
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
