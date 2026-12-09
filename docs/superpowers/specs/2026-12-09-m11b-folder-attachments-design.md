# M11b — Attachments live in folders, offline per folder, 200 MB uploads

## Intent
The user asked to "scope attachments per folder" (both meanings: files belong to a folder,
and offline caching is chosen per folder) and to raise the upload limit to 200 MB.
Today attachments are flat per vault (names unique vault-wide), are never stored on the
device, and download links expire after 5 minutes, so embeds break offline.

## Goals
- An attachment belongs to a folder ('' = vault root), like a note. Names are unique per
  folder (case-insensitive), so `Trip/photo.jpg` and `Work/photo.jpg` can coexist.
- Uploads go into the open note's folder by default; the Files screen and tree show and
  filter files by folder; a file can be moved to another folder.
- `![[name]]` resolves the way Obsidian users expect (rule below), and every existing
  embed keeps working with no data migration.
- Offline per folder, per device: "Keep attachments offline" on a folder (subfolders
  included; on the vault root = everything). The sync engine downloads those files and
  embeds and the Files screen use the local copy, online or off.
- `MAX_FILE_BYTES` = 200 MiB on server and both clients.

## Non-goals
- File rename (still not offered), folder rename/move (server has none).
- Moving a note does not move the files it embeds (Obsidian doesn't either; the
  resolution fallback keeps the embed working while the name stays unique).
- Offline uploads (still online-only, M10 hint).
- Multipart upload: one presigned POST handles 200 MiB fine.

## Anti-goals
- Any existing embed breaking, or any existing file needing a migration step.
- Filling a phone silently: offline size is shown per folder before and after turning it on.
- Cached files surviving sign-out or account deletion, or leaking between users.

## Approaches considered
1. **File gets a `folder` field; uniqueness on the lowercased full path; tree carries the
   files** (chosen). Old items have no `folder` = root, and the root name-lock key stays
   `FILENAME#<name>`, so nothing migrates. Putting files in the tree makes the existing
   ETag poll the change feed for files too (offline diff for free).
2. Files as notes-like path items (`PATH#` lock shared with notes). Cleaner model, but
   rewrites the files repo, trash and import, and needs a backfill. Not worth it.
3. Keep files flat and only add a per-folder "view". Doesn't meet "names unique per
   folder" and gives offline nothing to scope by.

## Design (my calls)
**Contract (`packages/core/src/api.ts`, binding):**
- `FileMeta.folder: string` ('' for root). `CreateFileReq` gains optional `folder`
  (normalized like folder paths; must exist unless ''). 404 `folder_not_found`.
- `PATCH /api/vaults/{v}/files/{id}` `{ folder }` (editor) moves a file; 409
  `path_taken` if the target folder has that name.
- `Tree` gains `files: TreeFile[]` = `{ id, name, folder, size, contentType }`, ready files
  only. Tree ETag covers them.
- `MAX_FILE_BYTES = 200 * 1024 * 1024`.
- Deleting a folder: 409 `folder_not_empty` also when files live in it (unchanged rule).

**Embed resolution** (`resolveEmbed(target, noteFolder, files)` in core, Dart twin in
`app/lib/core/`, used by both editors/previews, note downloads, the export and MCP):
1. Target containing `/` = vault-relative path: exact match (case-insensitive) or nothing.
2. Same folder as the note.
3. Nearest ancestor folder of the note, walking up to the root.
4. Elsewhere in the vault: unique match; if several, the shortest path, then alphabetical.
Rule 3 then root means every embed of a pre-M11b file (all at root) still resolves.

**Server:** name lock key = lowercased `folder/name` (root keeps `FILENAME#<name>`).
Trash/restore keep the folder (restore into root if the folder is gone). Export: vault
export puts each file at its folder path (`<folder>/<name>`; root files stay under
`attachments/` as today); folder export includes the files in that folder subtree at
relative paths plus embedded files from elsewhere under `attachments/`. Import: a
non-Markdown entry lands in its zip folder (created if needed), `attachments/` → root.
MCP: unaffected except `read_note`-style outputs that name embeds use the resolver.

**Offline (both clients):** per-device set of pinned folders per vault (stored with the
offline data, wiped with it). After each tree sync, the engine computes the wanted set
(ready files under a pinned folder), downloads missing ones by id (fresh signed URL each,
2 at a time, resumable across runs), and deletes local files no longer wanted or no
longer in the tree. Files are immutable per id, so no revalidation. Web: blobs in a new
IndexedDB store (DB version bump), quota checked with `navigator.storage.estimate()` and
`persist()` requested on first pin; Flutter: `offline/<user>/<vault>/files/<id>`, 0600.
UI: folder menu "Keep attachments offline" toggle with the folder's total size, a progress
line in the sync indicator ("Downloading 3 attachments…"), embeds and Files screen read
local first; the Files screen works offline for cached files (others greyed with the
hint). Flutter's Files screen stops being blocked as a whole offline.

## Verification
- Core + Dart resolver tests on the same table of cases (both run it).
- Backend: per-folder uniqueness, root key unchanged (pre-M11b item still found), move,
  folder-not-empty with files, tree ETag changes on upload/move/delete, 200 MiB policy,
  export/import layouts.
- Clients: upload into note folder, move, embed resolution, pin → download → offline
  render, unpin → deleted, sign-out wipes.
- Deployed to dev and prod and smoke-checked; on the phone: pin a folder, airplane mode,
  embeds still show.

## Left to the builders
Module layout, IndexedDB/JSON schema versions, exact wording, download concurrency
tuning, how the pinned-folder UI looks inside the existing menus.
