/** Pure rules for the offline outbox: replay order and entry identity. */
import type { OutboxEntry, OutboxItem } from './store';

export type Phase = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Replay phase of an entry: folders first, then text, deletes, renames, creates, and removed
 * folders last. 0 means the entry is never sent (a create deleted before it left).
 */
export function phaseOf(e: OutboxEntry): Phase {
  switch (e.kind) {
    case 'mkdir':
      return 1;
    case 'rmdir':
      return 6;
    case 'create':
      return e.deleted ? 0 : 5;
    case 'save':
      if (e.deleted) return 3;
      return e.body !== undefined ? 2 : 4;
  }
}

/** The next item to send: lowest (phase, seq), skipping failed items and phase 0. */
export function nextToReplay(items: OutboxItem[]): OutboxItem | undefined {
  let best: { item: OutboxItem; phase: Phase } | undefined;
  for (const item of items) {
    if (item.failed) continue;
    const phase = phaseOf(item.entry);
    if (phase === 0) continue;
    if (!best || phase < best.phase || (phase === best.phase && item.seq < best.item.seq)) {
      best = { item, phase };
    }
  }
  return best?.item;
}

/** The note an entry is about (the temp id for a create); folder entries have none. */
export function noteIdOf(e: OutboxEntry): string | undefined {
  if (e.kind === 'save') return e.noteId;
  if (e.kind === 'create') return e.tempId;
  return undefined;
}

/** How long a create deleted before it was sent stays undoable (ms): sync ticks keep it. */
export const UNDO_GRACE_MS = 10_000;
