# M11a — Offline rename, move, delete and folders

## Intent
M10 made notes readable, editable and creatable offline, but anything that changes the
vault's *structure* is still disabled offline with a hint: renaming or moving a note,
deleting it, creating or deleting a folder. M11a lifts that, on web (PWA) and Flutter, so a
stretch without a connection (commute, flight, phone without signal) feels like being
online, and everything lands on the server when the connection is back.

The user did not give a specific trigger; the target is that common case. Attachments
offline are deliberately split off into M11b (a separate design: it is a storage-budget
question, not a replay question).

## Goals
- Offline, for editors and owners: rename a note, move it to another folder, delete it
  (to trash), create a folder, delete an empty folder. Web and Flutter, same rules.
- Offline changes show at once in the local tree/editor, survive app restarts, and replay
  automatically when online, as M10's saves and creates do.
- Any combination of offline changes to one note (create, edit, rename, move, delete, in
  any order) collapses to one record, replayed as at most two requests (text, then path).

## Non-goals
- Folder rename/move (the server has no such operation; still not offered).
- Attachments offline (M11b), uploads, trash view/restore/purge, history/restore, publish,
  pins, members, settings, import/export: stay online-only, disabled with the M10 hint.
- Offline search, backlinks, tags, tasks (unchanged from M10).
- Any server/API change. M11a is client-only.

## Anti-goals
- Silently losing anyone's text. A replay never overwrites a newer server body without
  going through the existing conflict flow, and an offline delete never trashes a note
  that someone else changed after this device last saw it.
- Viewers gaining write paths: all new offline actions stay disabled for viewers.

## Constraints (from the existing system)
- Rename/move = `PUT note` with `path` (and `body`, which is required) under `If-Match`.
  409 `version_conflict` carries the current note; 409 `path_taken` when the path exists.
- Delete = `DELETE note` with optional `If-Match`; it moves the note to trash (30 days,
  restorable). Stale `If-Match` -> 409 with the current note. Unknown/trashed -> 404.
- Rename relinks (api.ts): after a PUT that changes a path, the server rewrites `[[links]]`
  in the notes linking to it a few seconds later, saving them as new versions. Any
  pending offline change to such a note must reach the server *before* the rename does,
  or it hits a 409 caused by our own rename.
- Folders: `POST folders` is idempotent (creates ancestors); `DELETE folders?path=` only
  when empty, else 409 `folder_not_empty`. Note create/rename upserts ancestor folders.
- M10 outbox (web `web/src/offline/store.ts`, Flutter `app/lib/offline/outbox.dart`):
  `save {noteId, baseVersion, body}` coalesced per note, `create {tempId, path, body}`,
  `failed` marks for permanent refusals, temp ids remapped on create ack.

## Approaches considered
1. **New outbox entry kinds replayed in order** (`rename`, `delete`, `mkdir`, `rmdir`).
   Mirrors user actions, but every pair of kinds needs its own interaction rule
   (create+rename+edit+delete offline = four entries) and order-dependent bugs multiply.
2. **One pending state per note** (chosen by the user). Each note with offline changes has
   a single record: the server version it is based on plus its desired path, body or
   "deleted". Replay compares the record with the server and sends one request. Extends
   M10's per-note coalescing of saves; impossible combinations cannot arise.
3. **Server endpoint applying all queued changes in one transaction.** Atomic, but a large
   new endpoint, and DynamoDB's 100-item transaction limit breaks on long offline sessions.

## Design

### Data model (both clients)
The per-note outbox entry generalises M10's `save` and `create`:

```
NoteChange {
  noteId          // real id, or temp id for a note created offline
  isNew           // true = created offline (no server copy yet)
  baseVersion     // server version this change is based on (absent when isNew)
  basePath        // server path at baseVersion (absent when isNew)
  path?           // desired path, if changed (or the path of a new note)
  body?           // desired body, if changed (always set when isNew)
  deleted         // desired: gone
  failed?         // as in M10
}
```

Plus a small ordered list of folder entries: `{ kind: 'mkdir' | 'rmdir', path }`.
Existing M10 entries are migrated on upgrade: `save` -> `{isNew:false, baseVersion, body}`,
`create` -> `{isNew:true, path, body}` (web: IndexedDB version bump; Flutter: outbox.json
schema version). The builder may keep `save`/`create` as names if the shape is equivalent.

### Recording offline actions (coalescing)
- Edit: set `body` (last wins), as today.
- Rename/move: set `path` (last wins). Renaming back to `basePath` clears `path`.
- Delete: of a `isNew` note -> drop its record entirely (nothing was ever sent). Otherwise
  set `deleted = true` and drop `path`/`body` (the text stays recoverable from trash on the
  server, which still has `baseVersion`'s body; unsent local edits are discarded, see
  "Delete with unsent edits" below).
- Create folder: append `mkdir`, unless an identical pending `rmdir` exists (cancel both).
- Delete folder: only when locally empty (no notes or subfolders in the local view);
  append `rmdir`, or cancel a pending `mkdir` of the same path.
- Paths are validated locally with the same rules as the server (`@notes/core`), and a
  local path clash (case-insensitive) is refused at once, as online.

### Local view
The tree shown is the server tree with the pending changes applied on top (new notes
added, renamed notes moved, deleted notes hidden, pending folders added/removed). Polls
replace the server tree and the overlay is re-applied, so a poll never makes a pending
change flicker away. Open editors follow a rename (same note, new path); an open note
deleted offline closes as it does online.

### Replay (when online, in phases)
The order is chosen so that our own renames never make our own pending changes conflict
(see Rename relinks) and so that paths freed offline are free before they are taken.
Within a phase, records go in creation order.

1. **Folders created:** `mkdir` entries (idempotent; failures other than network ->
   `failed`).
2. **Text of existing notes:** every record with a `body` change and not `deleted` sends
   `PUT {body}` (path unchanged) with `If-Match: baseVersion`.
   - 200 -> `baseVersion` becomes the new version (rebased as M10's `ackSave` if more was
     typed meanwhile); `body` is cleared.
   - 409 `version_conflict` -> existing conflict flow for the text (web: local text becomes
     a draft; Flutter: the entry waits for the user, as today). The record's pending
     `path`, if any, is **not** held back: it still goes in phase 4 (no text is at stake
     in a rename; resolving the conflict, "take theirs" included, only decides the text).
   - 404 (trashed elsewhere) -> recreate at the desired path as a new note and say so.
3. **Deletes:** `DELETE` with `If-Match: baseVersion`.
   204 or 404 -> done. 409 (changed elsewhere since) -> **not deleted**: drop the record,
   take the server's current note, and tell the user "‹title› was changed on another
   device, so it was kept". (Anti-goal: never trash someone else's newer text.)
4. **Renames and moves:** records with a `path` change send
   `PUT {body: <base or just-acked body>, path}` with `If-Match: baseVersion`.
   - 200 -> done.
   - 409 `version_conflict` -> no text at stake: retry once against the current note
     (`body: current.body`, `If-Match: current.version`). If the server's path also changed
     since `basePath`, the server's wins and the record is dropped (a rename elsewhere is
     the newer intent; nothing is lost).
   - 409 `path_taken` -> "<name> 2.md", "<name> 3.md"… and tell the user the final name.
     This includes chains and swaps (A away from X while B moves to X, or A and B swapping
     paths) when the order happens to be wrong: accepted, no dependency ordering or
     temporary paths (rare, harmless, user is told).
   - 404 -> drop the record.
5. **Notes created offline:** `POST notes {path, body}`; `path_taken` -> "<name> 2.md"… as
   M10; then remap the temp id (open editors, other records, local copy) as M10. Last, so
   paths freed by phases 3–4 are free.
6. **Folders deleted:** `rmdir` entries. 409 `folder_not_empty` (someone added notes) or
   404 -> drop the entry; the next poll shows the folder as the server has it.

Links in the local copy are not rewritten offline: after an offline rename, notes linking
to the old name show the link as unresolved until the server's rewrite arrives after sync.

### Notes whose change is failed or waiting on a conflict
Rename, move and delete are disabled (with a hint: "Resolve this note's unsent change
first") on a note whose record is `failed` or waiting on a conflict (Flutter). This keeps
strictly one record per note.

Permanent refusals (403 role lost, 400, 413) mark the record `failed` exactly as M10 (kept,
shown with Copy text and Discard, never resent).

### Delete with unsent edits
Deleting a note that has unsent edits asks first, on both clients: "This note has changes
that haven't synced yet. Deleting it discards them." Confirming drops the local text. The
server's trash still holds the last synced version for 30 days. (No drafts copy: Flutter
has no drafts store, and the user has just been told.)

### UI
- The M10 offline hint is removed from: rename, move (drag and menu), delete note, new
  folder, delete folder. It stays on everything in Non-goals.
- Pending count includes note changes and folder entries ("Offline · 3 changes waiting").
- Messages after replay for the non-obvious outcomes: kept-not-deleted, renamed to
  "‹name› 2", recreated-after-trash.

## Verification
- Unit tests of the coalescing rules (every pair and triple of create/edit/rename/delete
  on one note collapses to the expected record) and of replay against a mock API for each
  response listed above; both web (vitest) and Flutter (`flutter test`), same cases.
- Store migration test: an M10 outbox with `save` and `create` entries upgrades losslessly.
- Two-device check on dev: offline rename + online edit, offline delete + online edit,
  offline create-rename-delete (nothing sent), offline folder delete + online add.
- Deployed to dev and prod and verified, per the milestone rule.

## Left to the builders
Exact module layout and names, whether `NoteChange` replaces or wraps the M10 entry types,
IndexedDB/JSON schema version numbers, wording of messages and toasts, how the overlay is
computed (memoised or recomputed per poll).
