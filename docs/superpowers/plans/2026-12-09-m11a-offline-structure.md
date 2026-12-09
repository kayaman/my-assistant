# M11a Offline Rename, Move, Delete and Folders — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename, move and delete notes, and create and delete folders, while offline on web and Flutter, replayed safely when back online.

**Architecture:** Extend each client's M10 outbox. The per-note `save` entry becomes the note's single pending record (base version and path, plus optional new body, new path, or deleted). New folder entries are `mkdir` and `rmdir`. Replay stops being strict seq order and runs in six phases chosen by a pure `phaseOf(entry)`. The local tree view overlays every pending record. The UI calls the sync engine instead of the API for these five actions. No server change.

**Tech Stack:** Web: TypeScript, React, `idb`, vitest with `fake-indexeddb`. Flutter: Dart, Riverpod, `mocktail`, `fake_async`.

**Spec:** `docs/superpowers/specs/2026-12-09-m11a-offline-structure-design.md`

## Global Constraints

- No backend, infra or `packages/core` API change. Use the existing routes: `PUT note {body, path?}` with If-Match, `DELETE note` with If-Match, `POST folders`, `DELETE folders?path=`.
- At most one outbox record per note. A note's record replays as at most two requests: text, then path.
- Replay phase order: 1 `mkdir` → 2 text saves of existing notes → 3 deletes → 4 renames and moves → 5 creates → 6 `rmdir`. Within a phase, seq (outbox) order.
- Never trash a note the server changed after `baseVersion` (a 409 on delete means the note is kept and the user is told).
- Viewers get none of the new offline actions.
- Still online-only, keeping the M10 hint: folder rename, uploads, trash view and restore, history, publish, pins, members, settings, import and export, downloads.
- Fixed copy:
  - Delete confirmation, shown only when the note has unsent text:
    - title: "Delete this note?"
    - message: "This note has changes that haven't synced yet. Deleting it discards them."
    - confirm: "Move to trash"
  - Kept: "‹title› was changed on another device, so it was kept."
  - Renamed on replay: "‹old title› was saved as ‹new title›, because that name was taken."
  - Recreated: "‹title› was deleted on another device; your changes were saved as a new note."
  - Blocked hint: "Resolve this note's unsent change first"
  - Web sync chip tooltip: "Changes made offline are kept on this device and sent when you're back online."
- Web run: `pnpm --filter web test`, `pnpm --filter web typecheck`. Flutter run, from `app/`: `flutter test test/offline test/workspace`, `flutter analyze`.

## Review Focus

1. **Renaming the note open in the editor while text is still unsent.** The editor follows the new path and keeps typing into the same record; no second record appears. Tests: W4 `move of an open note with queued text keeps one record`, F3 the same.
2. **A note created offline, then renamed and edited, then synced.** One POST at the final path with the final body, and the editor switches to the real id. Tests: W3 `create renamed offline posts once at the final path`, F2 the same.
3. **Restarting with an M10-era outbox on disk.** Old `save` entries get `basePath` filled in and replay unchanged. Tests: W1 `upgrade from v2 fills basePath`, F1 `legacy save entry gets basePath on load`.
4. **A case-only rename** (`Foo.md` → `foo.md`). It's the same note, so it's allowed and isn't a clash with itself. Tests: W4 `case-only rename is allowed`, F3 the same.
5. **Delete, then Undo before syncing.** The note comes back with its unsent text, and nothing is sent. Tests: W4 `undo of a queued delete restores text and sends nothing`, F3 the same.

---

## Web

### Task W1: Outbox record shape, migration and queue methods

**Files:**
- Modify: `web/src/offline/store.ts` (types :14-16, `DB_VERSION` :11, `upgrade` :58-83, `queueSave` :174-196, `ackSave` :230-239, `ackCreate` :244-269)
- Create: `web/src/offline/outbox.ts` (pure rules)
- Test: `web/test/outboxRules.test.ts` (new), `web/test/offlineStore.test.ts`

**Interfaces:**
- Produces, in `store.ts`:
  ```ts
  export type SaveEntry = { kind: 'save'; noteId: string; baseVersion: number; basePath: string;
    body?: string; path?: string; deleted?: true };
  export type CreateEntry = { kind: 'create'; tempId: string; path: string; body: string; deleted?: true };
  export type FolderEntry = { kind: 'mkdir' | 'rmdir'; path: string };
  export type OutboxEntry = SaveEntry | CreateEntry | FolderEntry;
  ```
  - `deleted` on a `create` exists only so Undo can restore before the delete is sent. A deleted `create` is never sent and is removed when sync starts.
  - On a `save`, `deleted` keeps `body` and `path` only for Undo. Replay ignores them.
- Produces, in `outbox.ts`:
  - `phaseOf(e: OutboxEntry): 1|2|3|4|5|6`:
    - mkdir 1
    - save with `body` (not deleted) 2
    - save deleted 3
    - save with `path` only 4
    - create 5 (or 0 = skip when deleted)
    - rmdir 6
  - `nextToReplay(items: OutboxItem[]): OutboxItem | undefined`: the lowest (phase, seq), skipping `failed` items and phase 0.
  - `noteIdOf(e): string | undefined`.
- Produces, new `LocalStore` methods (each is one IDB transaction):
  - `queueMove(vaultId, noteId, base: {version: number; path: string}, path: string, aliases?: string[]): Promise<void>`:
    - on a create, sets its `path`;
    - otherwise sets or clears `path` on the note's save, creating one with no body when needed;
    - renaming back to `basePath` clears `path`.
  - `queueDelete(vaultId, noteId, base: {version: number; path: string}, aliases?: string[]): Promise<void>`: sets `deleted: true`, creating a bare save when needed.
  - `cancelDelete(vaultId, noteId, aliases?): Promise<boolean>`: clears `deleted`. If the record then has no body and no path, it is removed.
  - `queueFolder(vaultId, kind: 'mkdir'|'rmdir', path): Promise<void>`: an opposite pending entry with the same `pathKey` cancels both.
  - `ackSave(seq, sentBody, version)` changes: when the body is unchanged and a `path` or `deleted` is pending, clear `body` and set `baseVersion = version` instead of deleting the entry.
  - `ackPath(seq, version, path)`: removes the entry, or keeps the remaining body rebased.
  - `queueSave` keeps M10 coalescing and also folds into a non-failed save that has only a `path`.
- Consumes: `pathKey` and `normalizePath` from `@notes/core`.

- [ ] **Step 1: Write failing tests in `web/test/outboxRules.test.ts`**
  - `phaseOf orders mkdir, text, delete, rename, create, rmdir`: one entry of each kind, sorted by `nextToReplay` repeatedly; expect `['mkdir','save:body','save:deleted','save:path','create','rmdir']`.
  - `a save with body and path replays text first`: `phaseOf({kind:'save', body:'x', path:'b.md', …}) === 2`.
  - `deleted create is skipped`: `nextToReplay([{seq:1, entry:{kind:'create', deleted:true,…}}]) === undefined`.
  - `failed items are skipped`.

- [ ] **Step 2: Write failing tests in `web/test/offlineStore.test.ts`, new `describe('offline store: structure')`**
  - `queueMove on an existing note creates a bare save with basePath`.
  - `queueMove back to basePath clears path and drops an empty record`.
  - `queueMove on a create changes its path`.
  - `queueDelete then cancelDelete restores body and path`.
  - `queueDelete on a create marks it deleted; cancelDelete restores it`.
  - `queueSave after queueMove folds into the same record`: `outbox()` has length 1 with both `body` and `path`.
  - `queueFolder mkdir then rmdir of the same path (any case) cancels both`.
  - `ackSave with a pending path keeps the record without body, rebased`.
  - `ackPath removes the record`.
  - `upgrade from v2 fills basePath`: open a raw v2 DB via `idb`, add a save entry and the note `{path:'A/x.md'}`, then open `openLocalStore` and expect `basePath === 'A/x.md'`. Use `'Recovered note.md'` when the note isn't held.

- [ ] **Step 3: Run `pnpm --filter web test -- outboxRules offlineStore`**
  Expected: FAIL (missing exports and methods).

- [ ] **Step 4: Implement**
  - `DB_VERSION = 3`. In `upgrade`, when `oldVersion < 3`, walk the `outbox` cursor in the upgrade transaction and set `basePath` from the `notes` store.
  - Add the methods above, and `outbox.ts`.

- [ ] **Step 5: Run the same tests, then `pnpm --filter web typecheck`**
  Expected: PASS. Type errors in `sync.ts` from `body?` are fixed in W3; until then, narrow with `?? ''` only where the compiler demands it.

- [ ] **Step 6: Commit**
  `feat(web): offline outbox records renames, deletes and folder changes`

### Task W2: Fake server learns paths, deletes and folders

**Files:**
- Modify: `web/test/syncFake.ts`, and `SyncApi` in `web/src/offline/sync.ts:31-34`

**Interfaces:**
- Produces:
  - `SyncApi = Pick<Api, 'treeIfChanged'|'notesBatch'|'getNote'|'saveNote'|'createNote'|'deleteNote'|'createFolder'|'deleteFolder'>`.
  - `FakeServer`:
    - `saveNote` honours `req.path`: `PathTakenError` on a case-insensitive clash with another note; otherwise updates path and version.
    - `deleteNote(v, id, version?)`: conflict when stale; `NotFoundError` when unknown.
    - `createFolder` and `deleteFolder`: `ApiError(409,'folder_not_empty')` when any note or folder sits under the path.
    - The tree returns `folders`.
  - Helpers:
    - `rename(id, path)`: another device renames.
    - `trash(id)`: another device deletes.
    - `folders: Set<string>`.

- [ ] **Step 1: Extend the fake and the `SyncApi` pick**
- [ ] **Step 2: Run `pnpm --filter web test -- sync`**
  Expected: the existing tests still PASS.
- [ ] **Step 3: Commit**
  `test(web): fake server handles rename, delete and folders`

### Task W3: Phased replay

**Files:**
- Modify: `web/src/offline/sync.ts` (`replay` :494-502, `replaySave` :504-552, `replayCreate` :554-580, `NoteEvent` :49-68)
- Test: `web/test/sync.test.ts`, new `describe('structure replay')`

**Interfaces:**
- Consumes: `nextToReplay` and `phaseOf` (W1), `ackSave` and `ackPath` (W1), the fake (W2).
- Produces:
  - New `NoteEvent` kinds:
    - `{kind:'kept'; vaultId; note: Note}`
    - `{kind:'moved'; vaultId; noteId; path: string; requested: string}` (emitted on every replayed move; `path !== requested` means it was numbered)
    - `{kind:'recreated'; vaultId; tempId: string; note: Note}`
  - A successful replayed delete emits the existing `gone`.

**Replay rules** (spec "Replay", in these terms):
- **Phase 2:** `saveNote(v, id, baseVersion, {body})`.
  - Conflict: the M10 conflict flow. It must not drop a pending `path`, so instead of `removeEntry`, use `updateEntry` without `body`, rebased to `current.version`.
  - 404: becomes a `create` at `path ?? basePath`, then emit `recreated` once it posts.
- **Phase 3:** `deleteNote(v, id, baseVersion)`.
  - Deleted or 404: `removeEntry`, `deleteNotes`, emit `gone`.
  - Conflict: `removeEntry`, `putNotes([current])`, emit `kept`.
- **Phase 4:** `saveNote(v, id, baseVersion, {body: heldNote.body, path})`.
  - `PathTakenError`: retry `numbered(path, i)`.
  - Conflict: if `current.path` differs from `basePath`, drop the record. Otherwise retry once with `current.version` and `current.body`. A second conflict rebases the entry (`baseVersion`, `basePath`) and leaves it for the next run.
  - 404: `removeEntry`.
  - Success: `ackPath`, then `putNotes`, then `moved`.
- **Phase 5:** unchanged M10 `replayCreate`.
- **Phase 1 and phase 6:**
  - `createFolder`, or `deleteFolder` treating 409 or 404 as done, then `removeEntry`.
  - Other non-transient errors go to `markFailed`.
- Before the loop, remove deleted creates.

- [ ] **Step 1: Write failing tests in `sync.test.ts`, using `setup({online:false})`, queueing via the store, then going online and calling `engine.sync()`**
  - `own rename replays after the text of a note linking to it`: queue a body save on B and a move on A, with A's record older. Expect `server.ops()` to show B's PUT before A's PUT with a path.
  - `delete of a note changed elsewhere keeps it and emits kept`.
  - `delete of a note already gone is done`.
  - `rename to a taken path is numbered and emits moved with requested`: expect `path === 'x 2.md'`.
  - `rename conflicting with a rename elsewhere drops ours`.
  - `rename conflicting with an edit elsewhere retries on the current version`: the final server body is the other device's and the path is ours.
  - `edit + rename of one note sends two PUTs, text first`.
  - `create renamed offline posts once at the final path` (Review Focus 2).
  - `created then deleted offline sends nothing`.
  - `mkdir then a create inside it: folder POST comes first`.
  - `rmdir of a folder someone filled is dropped quietly`.
  - `saved text 404 recreates at the desired path and emits recreated`.

- [ ] **Step 2: Run `pnpm --filter web test -- sync`**
  Expected: the new tests FAIL.
- [ ] **Step 3: Implement replay through `nextToReplay`, with `replayDelete`, `replayMove` and `replayFolder` private methods next to `replaySave`**
- [ ] **Step 4: Run `pnpm --filter web test` and `pnpm --filter web typecheck`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `feat(web): replay offline changes in phases: folders, text, deletes, renames, creates`

### Task W4: Engine write API and tree overlay

**Files:**
- Modify: `web/src/offline/sync.ts` (`readTree` :743-782, `readNote` :785-804; new public methods after `create` :703)
- Test: `web/test/sync.test.ts`, new `describe('structure while offline')`

**Interfaces:**
- Produces, `SyncEngine` public methods:
  - `move(vaultId, noteId, version: number, path: string): Promise<{kind:'moved'; meta: NoteMeta} | {kind:'queued'} | {kind:'conflict'; current: Note}>`
    - Online with nothing queued for the note: a direct `api.saveNote` with the held body.
    - Otherwise: `queueMove`.
    - Local case-insensitive clash with another note in `readTree`: throws `PathTakenError`. Not a clash with itself.
  - `trash(vaultId, noteId, version: number): Promise<{kind:'deleted'} | {kind:'queued'} | {kind:'conflict'; current: Note}>`
  - `undoTrash(vaultId, noteId): Promise<boolean>`: `cancelDelete`, then `emitTree`.
  - `createFolder(vaultId, path): Promise<'created'|'queued'>`
  - `deleteFolder(vaultId, path): Promise<'deleted'|'queued'>`: offline, throws `ApiError(409,'folder_not_empty')` when the overlay tree has anything under it.
  - `hasUnsentText(vaultId, noteId): Promise<boolean>`
  - `blocked(vaultId, noteId): Promise<boolean>`: true when the note's record is `failed`.
- `readTree` overlay:
  - saves with `path` move their meta;
  - deleted saves and creates are hidden;
  - pending `mkdir` adds the folder and its ancestors; pending `rmdir` removes it.
- `readNote` returns the overlaid path.
- Every queue call is followed by `countPending(true)` and `emitTree`, which also tells the other tabs, as `create` does.

- [ ] **Step 1: Write failing tests**
  - `move offline moves the note in readTree at once`.
  - `move of an open note with queued text keeps one record` (Review Focus 1).
  - `case-only rename is allowed` (Review Focus 4).
  - `move onto another note's path is refused locally`.
  - `trash offline hides the note; undoTrash brings it back with its text` (Review Focus 5: `undo of a queued delete restores text and sends nothing`, asserting `server.ops()` is empty after `sync()`).
  - `deleteFolder offline refuses a folder with a note in the overlay`.
  - `createFolder offline shows the folder and its ancestors`.
  - `pending count counts folder entries`.
  - `a poll does not undo a pending move` (pull, then `readTree` still shows the new path).

- [ ] **Step 2: Run, then FAIL; implement; run `pnpm --filter web test`**
  Expected: PASS.
- [ ] **Step 3: Commit**
  `feat(web): sync engine moves, trashes and manages folders offline`

### Task W5: Web UI uses the engine

**Files:**
- Modify:
  - `web/src/workspace/NotePane.tsx` (`moveTo` :243-269, `TitleField locked` :361)
  - `web/src/workspace/Workspace.tsx` (`trashNote` :330-351, `undoTrashNote` :263-281, menu items :539-546 and :594-605, newFolder dialog :903-920, deleteFolder dialog :921-942, `onNote` :433-449)
  - `web/src/workspace/Sidebar.tsx` (:158-168, :445-456)
  - `web/src/offline/ui.ts` (`needsServerFor` :40)
  - `web/src/workspace/Header.tsx` (:182)
- Test: `web/test/offlineUi.test.tsx` (:172-183 inverted), new `web/test/structureUi.test.tsx`

**Interfaces:**
- Consumes the W4 engine methods and W3 events.
- Rules:
  - The rename field and the "Move or rename…" and "Move to trash" items are disabled when the user can't edit, or with the blocked hint when `engine.blocked(...)`. They are no longer disabled for offline or `tmp-` notes.
  - New folder and Delete folder are enabled offline for editors.
  - `trashNote`: if `await engine.hasUnsentText(...)`, show the delete confirmation from Global Constraints first. A `queued` result shows the same undo toast, with Undo calling `engine.undoTrash`.
  - `onNote` toasts the `kept`, `moved` (only when `path !== requested`) and `recreated` copy from Global Constraints.
  - Header tooltip: the new copy.

- [ ] **Step 1: Write failing tests**
  - In `offlineUi.test.tsx`, replace the "disabled offline" assertion for New folder and Delete empty folder with "enabled offline for editors, disabled for viewers".
  - In `structureUi.test.tsx`, render `Workspace` with a fake engine:
    - `offline Move or rename is enabled and calls engine.move`;
    - `trash with unsent text asks first`;
    - `trash without unsent text does not ask`;
    - `blocked note shows the hint`;
    - `kept event shows its toast copy`.
- [ ] **Step 2: Run `pnpm --filter web test`, FAIL; implement; run again, then `pnpm --filter web typecheck` and `pnpm biome check web`**
  Expected: PASS, no lint errors.
- [ ] **Step 3: Commit**
  `feat(web): rename, move, delete and folders work offline`

---

## Flutter

### Task F1: Outbox model, legacy load and rules

**Files:**
- Modify: `app/lib/offline/outbox.dart`, `app/lib/offline/sync_engine.dart` (`_load` :195-203)
- Create: `app/lib/offline/outbox_rules.dart`
- Test: `app/test/offline/outbox_rules_test.dart` (new), `app/test/offline/offline_store_test.dart`

**Interfaces:**
- Produces:
  - `SaveEntry`:
    - add `String basePath` (JSON key `basePath`, default `''` when absent);
    - `String? body` (now nullable);
    - `String? path`;
    - `bool deleted` (default false).
    - `copyWith` gains `path`, `deleted`, `basePath` and `bool clearBody`, `bool clearPath`, `bool clearConflict`.
  - `CreateEntry`: add `bool deleted`.
  - `FolderEntry({required FolderOp op, required String path})`:
    - `enum FolderOp { mkdir, rmdir }`;
    - `noteId` returns `''`;
    - JSON `{kind:'mkdir'|'rmdir', path}`.
  - In `outbox_rules.dart`, pure functions mirroring W1:
    - `int phaseOf(OutboxEntry e)` (0 = skip)
    - `OutboxEntry? nextToReplay(List<OutboxEntry> outbox, Set<String> skip)`: skips `failure`, conflicts and phase 0.
    - `List<OutboxEntry> withMove(List<OutboxEntry> o, String noteId, {required int baseVersion, required String basePath, required String path})`
    - `List<OutboxEntry> withDelete(o, noteId, {baseVersion, basePath})`
    - `List<OutboxEntry> withoutDelete(o, noteId)`
    - `List<OutboxEntry> withFolder(o, FolderOp op, String path)`: cancels the opposite op with the same `pathKey`.
  - `_load` fills an empty `basePath` from `_local.tree` (else `'Recovered.md'`) and writes the outbox back once.

- [ ] **Step 1: Write failing tests**
  - In `outbox_rules_test.dart`, the same cases as W1 Steps 1–2: phases, coalescing, cancel, deleted-create skip.
  - In `offline_store_test.dart`, `legacy save entry gets basePath on load`: write `[{kind:'save',noteId:'n1',baseVersion:2,body:'x'}]` to `outbox.json` and a tree holding n1 at `A/x.md`; open a `VaultSync`; expect `basePath == 'A/x.md'` (Review Focus 3).
  - JSON round-trip of every entry kind.
- [ ] **Step 2: Run `flutter test test/offline`**
  Expected: FAIL.
- [ ] **Step 3: Implement**
  Fix callers of `body` now being nullable (`sync_engine.dart` save and replay paths).
- [ ] **Step 4: Run `flutter test test/offline && flutter analyze`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `feat(app): offline outbox records renames, deletes and folder changes`

### Task F2: Phased replay

**Files:**
- Modify: `app/lib/offline/sync_engine.dart` (`_replay` :536-573, `_finalRefusal` :577-585, `_replaySave` :590-649, events :72-111)
- Test: `app/test/offline/sync_engine_test.dart`, new `group('structure replay')`

**Interfaces:**
- Consumes: `nextToReplay` (F1); `NotesApi.deleteNote`, `createFolder`, `deleteFolder`, and `saveNote(..., path:)`.
- Produces events:
  - `NoteKept(Note note)`
  - `NoteMoved(String noteId, String path, String requested)`
  - `NoteRecreated(String oldId, Note note)`
  - A successful replayed delete emits the existing `NoteGone`.
- Rules: the same as W3. On a phase 2 conflict, the `SaveEntry` keeps `conflict` (Flutter's waiting state) and keeps its `path`. The rename still replays in phase 4: `nextToReplay` must not skip a conflict entry when the phase is 4. The conflict blocks only its text.
- `_finalRefusal`: folder entries follow the create rules (404 and 409 are not failures; they're done).

- [ ] **Step 1: Write failing tests**
  The W3 list, using `MockApi` stubs and `fakeAsync`, plus `rename replays while its text waits on a conflict`.
- [ ] **Step 2: Run `flutter test test/offline/sync_engine_test.dart`**
  Expected: FAIL.
- [ ] **Step 3: Implement `_replayDelete`, `_replayMove` and `_replayFolder` next to `_replaySave`**
- [ ] **Step 4: Run `flutter test test/offline && flutter analyze`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `feat(app): replay offline changes in phases`

### Task F3: Engine write API and tree overlay

**Files:**
- Modify: `app/lib/offline/sync_engine.dart` (the `tree` getter :184-192, `readNote` :245-263; new methods after `create` :372)
- Test: `app/test/offline/sync_engine_test.dart`, new `group('structure while offline')`

**Interfaces:**
- Produces, on `VaultSync`:
  - `Future<WriteResult> move(String noteId, int version, String path)`: online and not queued, calls the API; offline, `Saved(meta at the new path)`; throws `PathTakenException` on a local clash with another note.
  - `Future<WriteResult> trash(String noteId, int version)`: `Deleted` online or queued; `Conflict` when the online call returns one.
  - `Future<bool> undoTrash(String noteId)`
  - `Future<bool> createFolder(String path)`: true when queued.
  - `Future<bool> deleteFolder(String path)`: true when queued; throws `ApiException(409,'folder_not_empty')` when the overlay has anything under it.
  - `bool hasUnsentText(String noteId)`
  - `bool isBlocked(String noteId)`: `failureFor` or `conflictFor` is non-null.
- The `tree` getter overlays moves, deletes and folder entries, as W4 does.
- `SyncStatus.pending` counts folder entries too. The hub's `_waiting` is unchanged.

- [ ] **Step 1: Write failing tests**
  The W4 list in Dart: Review Focus 1, 4 and 5, the local clash, the overlay, and a poll not undoing a pending move.
- [ ] **Step 2: Run, then FAIL; implement; run `flutter test test/offline && flutter analyze`**
  Expected: PASS.
- [ ] **Step 3: Commit**
  `feat(app): sync engine moves, trashes and manages folders offline`

### Task F4: Flutter UI uses the engine

**Files:**
- Modify:
  - `app/lib/workspace/workspace_screen.dart`:
    - `_noteMenu` :641-647, which drops `&& !isTempId(...)` for rename and trash
    - `_rename` :416-444, `_moveClosed` :446-458, `_trash` :461-505, `_undoTrash` :509-517
    - `_newFolder` :392-414, `_deleteFolder` :726-751
    - the tree "More" menu :860-892
  - `app/lib/workspace/note_actions.dart` (:47, :52)
  - `app/lib/workspace/note_tree.dart` (:90-91)
  - `app/lib/workspace/note_pane.dart` (`moveTo` :378-402, `_onSyncEvent` :313-342)
- Test: `app/test/workspace/workspace_offline_test.dart` (:283-328 updated)

**Interfaces:**
- Consumes the F3 methods and F2 events.
- Rules:
  - `NoteActionsMenu` gets separate `canMove` and `canTrash` flags. "Rename or move" and "Move to trash" are enabled offline for editors and disabled with the blocked-hint subtitle when `isBlocked`.
  - Pin and Publish stay online-only.
  - Folder menu items and `Key('new-folder')` are enabled offline.
  - `_trash`: when `hasUnsentText`, call `showConfirmDialog` with the Global Constraints copy (`danger: true`) first.
  - Undo SnackBar on a queued trash calls `undoTrash`.
  - `NoteKept`, `NoteMoved` (when `path != requested`) and `NoteRecreated` show SnackBars with the fixed copy.

- [ ] **Step 1: Update and write failing widget tests**
  In `workspace_offline_test.dart`, `goOffline()` also makes `deleteNote`, `createFolder` and `deleteFolder` throw `SocketException`. Replace the "online-only actions are disabled offline" test with:
  - `offline: rename, trash and new folder are enabled; pin and publish are not`;
  - `offline rename shows the new path in the tree`;
  - `offline trash with unsent text asks first`;
  - `trash undo restores the note`;
  - `kept snackbar after reconnect`.
- [ ] **Step 2: Run `flutter test test/workspace`, FAIL; implement; run `flutter test && flutter analyze`**
  Expected: PASS.
- [ ] **Step 3: Commit**
  `feat(app): rename, move, delete and folders work offline`

---

## Task V: Verify, deploy and ship

- [ ] **Step 1: Full checks**
  Run `pnpm -r test`, `pnpm -r typecheck`, `pnpm biome check .`, and in `app/`, `flutter test && flutter analyze`.
  Expected: everything passes.
- [ ] **Step 2: Deploy web to dev**
  Run `scripts/deploy-web.sh dev`. No infra change, so no `cdk deploy`.
- [ ] **Step 3: Two-device check on dev.notes.magj.dev**
  Use two browser profiles, or web plus the Linux app. Go offline on one device with DevTools "Offline", or by disabling the network. Record the result of each:
  - offline rename on one device + online edit on the other;
  - offline delete + online edit (expect "kept");
  - offline create, rename, delete (expect no requests);
  - offline folder delete + online add to that folder.
- [ ] **Step 4: Push the branch, open the PR, wait for CI, merge; then deploy web to prod with `scripts/deploy-web.sh prod` and run `scripts/smoke.sh notes.magj.dev`**
  Expected: all checks pass.
