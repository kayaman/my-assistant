import type { Note } from '@notes/core';

/**
 * What to do when a save comes back 409 because someone else saved this note first.
 *
 * - `ask`: open the conflict dialog (Keep mine / Take theirs / Copy mine to a new note).
 * - `keepMine`: re-save the local text over theirs, using the server's version.
 * - `takeTheirs`: drop local edits and load the server's note.
 * - `merge`: save `body` (some combination of both) using the server's version.
 *
 * Bodies that are already identical never reach this function; the editor adopts the
 * server's version silently in that case.
 */
export type ConflictChoice =
  | { kind: 'ask' }
  | { kind: 'keepMine' }
  | { kind: 'takeTheirs' }
  | { kind: 'merge'; body: string };

export function resolveConflict(local: string, server: Note): ConflictChoice {
  // TODO(user): decide the merge policy. Ideas, with their trade-offs:
  //  - Auto "take theirs" when local has no unsaved edits. Needs the base text (the body as
  //    last loaded/saved) passed in; without it you can't tell "unchanged" from "edited".
  //  - Auto "keep mine" when server.updatedBy is you (another tab or device of yours):
  //    convenient, but silently drops whatever that other tab typed.
  //  - Append both: `${server.body}\n\n---\n\n${local}` as a `merge`. Never loses text,
  //    but leaves a duplicated mess to clean up by hand.
  //  - Line-based 3-way merge against the base, asking only on overlapping hunks: best
  //    result, but needs the base text and a diff library (~5 kB).
  // Return { kind: 'ask' } for anything you don't want to decide automatically.
  void local;
  void server;
  return { kind: 'ask' };
}
