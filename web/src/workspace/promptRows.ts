import {
  isPromptPath,
  MAX_BATCH_NOTES,
  type NoteMeta,
  type NotesBatchRes,
  type PromptRow,
  promptRow,
} from '@notes/core';

export type PromptBodies = {
  /** The body kept on this device (with unsent edits applied), if there is one. */
  local: (noteId: string) => Promise<string | undefined>;
  /** Current notes from the server; left out offline. */
  fetch?: (ids: string[]) => Promise<NotesBatchRes>;
};

/**
 * The bodies of `notes` by id. They come from this device first (the sync engine keeps every
 * note); only the missing ones are fetched, MAX_BATCH_NOTES at a time. A body that can't be
 * had is left out. Shared by the prompt library and the Skills view (skillRows.ts).
 */
export async function loadBodies(
  notes: readonly NoteMeta[],
  src: PromptBodies,
): Promise<Map<string, string>> {
  const bodies = new Map<string, string>();
  await Promise.all(
    notes.map(async (m) => {
      const b = await src.local(m.id);
      if (b !== undefined) bodies.set(m.id, b);
    }),
  );
  let queue = notes.filter((m) => !bodies.has(m.id)).map((m) => m.id);
  while (queue.length && src.fetch) {
    const batch = await src.fetch(queue.slice(0, MAX_BATCH_NOTES));
    for (const n of batch.notes) bodies.set(n.id, n.body);
    if (batch.notes.length === 0) break; // no progress: leave the rest out
    queue = [...batch.deferred, ...queue.slice(MAX_BATCH_NOTES)];
  }
  return bodies;
}

/**
 * The library rows of a vault's prompts, in path order (bodies from loadBodies). A prompt
 * whose body can't be had is a title-only row.
 */
export async function loadPromptRows(metas: NoteMeta[], src: PromptBodies): Promise<PromptRow[]> {
  const prompts = metas
    .filter((m) => isPromptPath(m.path))
    .sort((a, b) => a.path.localeCompare(b.path));
  const bodies = await loadBodies(prompts, src);
  return prompts.map((m) => promptRow(m, bodies.get(m.id)));
}
