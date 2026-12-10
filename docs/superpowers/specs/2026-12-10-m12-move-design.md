# M12: move notes, move and rename folders

## Context
The user asked for "move notes, move folders". Notes can already be moved, but only by typing a new path ("Move or rename…"). There's no picker, no drag-and-drop, and no menu on tree rows. Folders can't be moved or renamed at all.

The user chose:
- a "Move to folder…" picker plus drag-and-drop in both apps;
- online-only folder moves, while single-note moves keep working offline as they do today;
- folder rename included;
- MCP tools `move_note` and `move_folder`.

## Design

Decided with the user: picker + drag-and-drop, folder moves online-only, folder rename, MCP move tools. The rest are my calls.

**Folder move = one server job.** A folder can hold hundreds of notes, and each needs its own path-lock swap. That is too slow for one API request and too big for one DynamoDB transaction (100 items). So it reuses the export/import job machinery in `backend/src/jobs/` (`store.ts`, `run.ts`, `api.ts`):
- one job at a time per vault;
- polling through `GET jobs/{id}`;
- a dead worker is reported as `timeout`.

**Contract** (`packages/core/src/api.ts`)
- `POST /api/vaults/{v}/folders/move {from, to}` → 202 `JobRes` (editor).
- Job kind `'move'` carries `{from, to}`.
- Errors:
  - 404 `folder_not_found` when `from` doesn't exist;
  - 409 `path_taken` when a folder or note already exists at `to`. Folders are never merged.
  - 400 `invalid_path` when `to` is inside `from`, or `to` equals `from`;
  - 409 `job_running`.
- A rename is a move to the same parent with a new last segment. A case-only rename (`a` → `A`) only rewrites the display casing.
- Also fix the stale "rename/move is online-only" sentence in the client sync model section, since M11a queues it offline.

**Job worker** (new `backend/src/jobs/move.ts`). It is idempotent, so a rerun finishes the work.
1. Create the `FOLDER#` items for `to` and every subfolder (reuse `createFolder` / `folderUpserts`).
2. Move each note under `from`: swap the path prefix with a new `moveNote(v, id, newPath, actor)` in `repo/notes.ts`.
   - It reuses `saveNote`'s rename path (path-lock swap, version bump so clients refetch, history entry, search upsert, relink queue).
   - It saves the current body unchanged.
   - On `version_conflict` or `busy` it re-reads and retries.
3. Move each file under `from` with the existing `moveFile` (`repo/files.ts:315`), mapping its subfolder.
4. Sweep again until nothing remains under `from`, at most 3 passes, so notes created mid-move are caught. Then delete the old `FOLDER#` items.
5. Trashed items keep their old folder. Restore already falls back to the root when the folder is gone.

Links: `[[Title]]` links survive a move unchanged. Path links (`[[Old/Note]]`) are rewritten by the existing relink. Embeds keep working because the files move with their notes.

**Note move.** No backend change is needed. Clients use the existing `sync.move()` (web `web/src/offline/sync.ts:1118`, Flutter `sync_engine.dart:570`), which works offline.

**Web** (`web/src/`)
- Generalize `files/MoveFileDialog.tsx` into a shared folder picker, `MoveToFolderDialog`. For a folder, it hides the folder itself and its subtree.
- Menus:
  - The note header menu gets "Move to folder…", kept next to "Move or rename…".
  - Tree note rows (`Sidebar.tsx` `TreeItem`) get a small menu with "Move to folder…".
  - `folderMenuItems` gets "Move to folder…" and "Rename folder…" (the rename uses the existing `PromptDialog`).
- Drag-and-drop with HTML5 DnD in `Sidebar.tsx`:
  - Notes, attachments and folders can be dragged onto folder rows or onto a root drop zone.
  - Note → `sync.move`; file → `files.move`; folder → folder-move job.
  - The drop target is highlighted.
  - Dropping a folder onto itself or a descendant is refused.
  - Keyboard users have the menu.
- Folder moves run through a `useFolderMove` hook:
  - It flushes the outbox first.
  - It starts the job and polls, reusing the `TransferDialog` polling helper.
  - The sync chip shows "Moving folder…". When the job is done it refreshes the tree, and the open note follows its new path.
  - Offline, the folder-move items are disabled with the existing offline hint.
- Pins: if a pinned folder (IndexedDB `pinned`) is under `from`, remap it to `to`. On other devices, a pin whose folder has disappeared is dropped.
- The mock API (`web/src/mock`) implements the move route and job.

**Flutter** (`app/lib/`)
- Turn the inline folder picker in `features/files/files_screen.dart:212` into a reusable `showFolderPicker`, then use it from:
  - the note menu (`note_actions.dart`, new `NoteAction.moveToFolder`);
  - the folder menu in `note_tree.dart` (Move to folder…, Rename folder…);
  - the Files screen.
- Drag-and-drop in `NoteTreeView`: `LongPressDraggable` on note, file and folder rows, and `DragTarget` on folder rows and the root. It behaves the same as on the web.
- Folder moves go through `api.moveFolder` + job polling, the same as the existing export flow. They are disabled offline.
- Pins in `offline_folders.json` are remapped on the device that ran the move.

**MCP** (`backend/src/mcp/tools.ts`)
- `move_note {vault, note, folder}` moves a note into a folder ('' = root). It reads the current version and calls `saveNote` with the new path. Errors are `path_taken` / `folder_not_found`.
- `move_folder {vault, from, to}` starts the job and polls for up to about 20 s. It returns either done or the job id with a "still moving" message.
- Both need the editor role.
- Update the server instructions line in `server.ts:23`, which currently says there are no move tools.

## Verification
- **Backend tests:**
  - moving a nested folder moves its notes, subfolders and files;
  - path links are rewritten;
  - a clash gives `path_taken`;
  - moving a folder into itself gives `invalid_path`;
  - a case-only rename works;
  - a rerun after a mid-way crash completes the move;
  - a note created mid-move is caught by the sweep;
  - a viewer gets 403;
  - `job_running`.
- **Web and Flutter tests:** the picker hides the folder's own subtree; drop rules (no drop into self); the menus; offline disabling; pin remap.
- **Manual on dev** (web, plus the phone with a dev APK if the user wants it):
  - drag a note into a folder;
  - rename a folder holding notes with embeds and check that the embeds and links still work;
  - move a folder into another one;
  - in Claude, ask it to move a note.

## Contract
Authoritative text: the "Folder move / rename (M12)" block in `packages/core/src/api.ts`, plus
`isUnderFolder`, `remapPath` and `checkFolderMove` in `packages/core/src/paths.ts`.
