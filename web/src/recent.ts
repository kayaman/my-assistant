/**
 * M9 pinned and recent notes. Pins live on the server (per user per vault, VaultSummary.pins);
 * recent notes are per device: the last RECENT_MAX opened note ids in
 * localStorage `notes.recent.<vaultId>`, newest first.
 */
export const RECENT_MAX = 15;
export const recentKey = (vaultId: string) => `notes.recent.${vaultId}`;

type KV = Pick<Storage, 'getItem' | 'setItem'>;

export function loadRecent(storage: KV | undefined, vaultId: string): string[] {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(recentKey(vaultId)) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Records that `noteId` was opened; returns the new list. */
export function pushRecent(storage: KV | undefined, vaultId: string, noteId: string): string[] {
  const next = [noteId, ...loadRecent(storage, vaultId).filter((x) => x !== noteId)].slice(
    0,
    RECENT_MAX,
  );
  try {
    storage?.setItem(recentKey(vaultId), JSON.stringify(next));
  } catch {
    // storage full or blocked: recent notes are a convenience
  }
  return next;
}

/** The notes for `ids` that still exist, in `ids` order. */
export function liveNotes<T extends { id: string }>(
  ids: readonly string[],
  notes: readonly T[],
): T[] {
  const byId = new Map(notes.map((n) => [n.id, n]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** `notes` with the recent ones first (recent order), the rest after in their own order. */
export function withRecentFirst<T extends { id: string }>(
  notes: readonly T[],
  recent: readonly string[],
): T[] {
  const first = liveNotes(recent, notes);
  const seen = new Set(first.map((n) => n.id));
  return [...first, ...notes.filter((n) => !seen.has(n.id))];
}

export function togglePin(pins: readonly string[], noteId: string): string[] {
  return pins.includes(noteId) ? pins.filter((x) => x !== noteId) : [...pins, noteId];
}
