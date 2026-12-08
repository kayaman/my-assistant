/**
 * Unsaved note text kept in localStorage, so leaving a note in a conflict or offline, or
 * closing the tab, never loses what was typed. One draft per vault and note.
 *
 * A draft lives until `clearDraft`: `takeDraft` only reads, so a crash or a closed tab while
 * the user is still deciding what to do with a recovered draft leaves it in place.
 */

export type Draft = {
  body: string;
  /** The server version the text was based on (the last one the editor confirmed). */
  baseVersion: number;
  /** ISO timestamp of when the text was stashed. */
  savedAt: string;
};

export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFIX = 'notes.draft.';
const keyOf = (vaultId: string, noteId: string) =>
  `${PREFIX}${encodeURIComponent(vaultId)}/${encodeURIComponent(noteId)}`;

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined; // storage disabled (some private modes throw on access)
  }
}

/** Returns false when the draft could not be written (quota, storage disabled). */
export function stashDraft(
  vaultId: string,
  noteId: string,
  draft: Draft,
  storage: DraftStorage | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(keyOf(vaultId, noteId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function takeDraft(
  vaultId: string,
  noteId: string,
  storage: DraftStorage | undefined = defaultStorage(),
): Draft | undefined {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(keyOf(vaultId, noteId)) ?? null;
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  try {
    const d = JSON.parse(raw) as Partial<Draft>;
    if (
      typeof d.body === 'string' &&
      typeof d.baseVersion === 'number' &&
      typeof d.savedAt === 'string'
    ) {
      return { body: d.body, baseVersion: d.baseVersion, savedAt: d.savedAt };
    }
  } catch {
    // corrupt entry: treat as absent
  }
  return undefined;
}

export function clearDraft(
  vaultId: string,
  noteId: string,
  storage: DraftStorage | undefined = defaultStorage(),
): void {
  try {
    storage?.removeItem(keyOf(vaultId, noteId));
  } catch {
    // nothing to do
  }
}

export type KeyedStorage = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/** Removes every key starting with `prefix`. Best effort: storage errors are swallowed. */
export function removeKeysWithPrefix(storage: KeyedStorage | undefined, prefix: string): void {
  if (!storage) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(prefix)) doomed.push(k);
    }
    for (const k of doomed) storage.removeItem(k);
  } catch {
    // storage disabled or throwing: nothing more to do
  }
}

/** Removes every stored draft, e.g. when the account is deleted. */
export function clearAllDrafts(storage: KeyedStorage | undefined = defaultStorage()): void {
  removeKeysWithPrefix(storage, PREFIX);
}

export type DraftOnOpen = { kind: 'none' } | { kind: 'drop' } | { kind: 'offer'; draft: Draft };

/**
 * What to do with a stored draft when its note opens: nothing, drop it (the server already
 * holds that exact text), or offer it to the user. A differing draft is always offered, even
 * when the server is still at the draft's base version: neither side is overwritten silently.
 */
export function draftOnOpen(
  draft: Draft | undefined,
  server: { body: string; version: number },
): DraftOnOpen {
  if (!draft) return { kind: 'none' };
  if (draft.body === server.body) return { kind: 'drop' };
  return { kind: 'offer', draft };
}
