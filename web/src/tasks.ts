/**
 * M9 tasks view. The server lists task lines across the vault (eventually consistent);
 * ticking one is client-side: read the note, flip that line with core toggleTaskLine (which
 * refuses when the line no longer holds that task) and save with If-Match.
 */
import { type NoteMeta, toggleTaskLine, type VaultTask } from '@notes/core';
import type { Api } from './api';

export type TaskGroup = { noteId: string; title: string; path: string; tasks: VaultTask[] };

/** Tasks grouped by note, notes in first-seen order, tasks in list order. */
export function groupTasks(tasks: readonly VaultTask[]): TaskGroup[] {
  const groups = new Map<string, TaskGroup>();
  for (const t of tasks) {
    let g = groups.get(t.noteId);
    if (!g) {
      g = { noteId: t.noteId, title: t.title, path: t.path, tasks: [] };
      groups.set(t.noteId, g);
    }
    g.tasks.push(t);
  }
  return [...groups.values()];
}

export type ToggleResult =
  | { kind: 'saved'; done: boolean; meta: NoteMeta }
  /** The note already had the task in the wanted state (someone else got there first). */
  | { kind: 'unchanged'; done: boolean }
  | { kind: 'stale' };

/**
 * Moves `task` from the state the list shows (`task.done`) to the other one; 'stale' when
 * the list no longer matches the note. A task the note already has in the wanted state is
 * left alone ('unchanged'), so clicking an out-of-date row never undoes someone else's tick.
 */
export async function toggleVaultTask(
  client: Pick<Api, 'getNote' | 'saveNote'>,
  vaultId: string,
  task: VaultTask,
): Promise<ToggleResult> {
  const want = !task.done;
  const note = await client.getNote(vaultId, task.noteId);
  const flipped = toggleTaskLine(note.body, task.line, task.text);
  if (!flipped) return { kind: 'stale' };
  // toggleTaskLine flips whatever the line holds now: landing on !want means it already was want.
  if (flipped.done !== want) return { kind: 'unchanged', done: want };
  const r = await client.saveNote(vaultId, task.noteId, note.version, { body: flipped.body });
  if (r.kind === 'conflict') return { kind: 'stale' };
  return { kind: 'saved', done: flipped.done, meta: r.meta };
}
