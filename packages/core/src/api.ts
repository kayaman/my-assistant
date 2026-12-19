/**
 * HTTP API contract shared by backend and web (M3/M4). All routes live under /api and
 * require a Cognito access token. Paths are vault-relative, '/'-separated, no leading slash,
 * notes end in '.md' (e.g. 'Projects/notes app.md'); folders have no trailing slash.
 *
 *   GET    /api/me                                             -> Me
 *   POST   /api/vaults                       CreateVaultReq    -> 201 VaultSummary
 *   PATCH  /api/vaults/{vaultId}             RenameVaultReq    -> 200 VaultSummary   (owner)
 *   GET    /api/vaults/{vaultId}/tree                          -> Tree               (viewer)
 *   POST   /api/vaults/{vaultId}/folders     CreateFolderReq   -> 201 { path }       (editor)
 *   DELETE /api/vaults/{vaultId}/folders?path=<path>           -> 204 | 409 not empty (editor)
 *   POST   /api/vaults/{vaultId}/folders/move MoveFolderReq -> 202 JobRes (editor; M12, see below)
 *   POST   /api/vaults/{vaultId}/notes       CreateNoteReq     -> 201 Note | 409 path taken (editor)
 *   GET    /api/vaults/{vaultId}/notes/{noteId}                -> Note, header ETag: "<version>"
 *   PUT    /api/vaults/{vaultId}/notes/{noteId} SaveNoteReq    -> 200 NoteMeta       (editor)
 *          header If-Match: "<version>" required (428 without). Stale -> 409 ConflictRes.
 *          Path change = rename/move; 409 { error: 'path_taken' } if the new path exists.
 *   DELETE /api/vaults/{vaultId}/notes/{noteId}                -> 204                (editor)
 *          header If-Match: "<version>" optional; stale -> 409 ConflictRes.
 *   GET    /api/vaults/{vaultId}/notes/{noteId}/history        -> HistoryRes
 *   GET    /api/vaults/{vaultId}/notes/{noteId}/history/{version} -> Note (that version's body)
 *   POST   /api/vaults/{vaultId}/notes/{noteId}/restore RestoreReq -> 200 NoteMeta  (editor, If-Match)
 *   GET    /api/vaults/{vaultId}/notes/{noteId}/backlinks      -> BacklinksRes
 *   GET    /api/vaults/{vaultId}/tags                          -> TagsRes
 *
 * Errors: { error: ErrorCode | string } with 400 bad input, 403 role too low / not a member,
 * 404 unknown note, 409 conflict (version_conflict | path_taken | folder_not_empty),
 * 413 too_large (body over MAX_NOTE_BYTES), 428 missing If-Match, 503 busy (concurrent writes
 * kept colliding; retry later). A save that keeps colliding answers 409 version_conflict instead.
 * GET history/{version}: body, version, updatedAt, updatedBy and tags are that version's;
 * path and title are the note's current ones (past paths are not recorded).
 */
import type { Role } from './roles';

export type VaultSummary = {
  id: string;
  name: string;
  role: Role;
  /** M9: vault-wide settings (defaults applied when unset). */
  settings: VaultSettings;
  /** M9: the caller's pinned note ids in this vault, in pin order. */
  pins: string[];
};
export type Me = {
  user: { id: string; email: string; name: string };
  vaults: VaultSummary[];
  /** Teams (below), newest own team first-ish; absent on old payloads. */
  teams?: TeamSummary[];
  /** Notes explicitly shared with this user (below); absent on old payloads. */
  sharedNotes?: SharedNote[];
};

export type NoteMeta = {
  id: string;
  path: string;
  /** Basename without '.md'; what [[wikilinks]] match against. */
  title: string;
  tags: string[];
  /** Monotonic per note, starts at 1. Sent back as If-Match. */
  version: number;
  updatedAt: string;
  updatedBy: string;
  /** M9: set while the note is published at /p/<publicToken>. */
  publicToken?: string;
};
export type Note = NoteMeta & { body: string };

/** M11b: a ready attachment as listed in the tree (pending uploads are left out). */
export type TreeFile = {
  id: string;
  name: string;
  folder: string;
  size: number;
  contentType: string;
};
/**
 * `files` (M11b) lists every ready attachment; the tree ETag changes whenever one is added,
 * moved or deleted. Optional only because trees cached by pre-M11b clients lack it: read a
 * missing `files` as [].
 */
export type Tree = { folders: string[]; notes: NoteMeta[]; files?: TreeFile[] };

export type CreateVaultReq = { name: string };
/** PATCH /api/vaults/{id}: rename and/or change settings (owner). At least one field. */
export type RenameVaultReq = { name?: string; settings?: Partial<VaultSettings> };
export type CreateFolderReq = { path: string };
export type CreateNoteReq = { path: string; body?: string };
export type SaveNoteReq = { body: string; path?: string };
export type RestoreReq = { version: number };

export type ConflictRes = { error: 'version_conflict'; current: Note };
export type HistoryEntry = { version: number; updatedAt: string; updatedBy: string };
export type HistoryRes = { versions: HistoryEntry[] };
export type BacklinksRes = { notes: NoteMeta[] };
export type TagsRes = { tags: { tag: string; count: number }[] };
export type ErrorCode =
  | 'version_conflict'
  | 'path_taken'
  | 'folder_not_empty'
  | 'folder_not_found'
  | 'folder_required'
  | 'too_large'
  | 'forbidden'
  | 'not_found'
  | 'note_not_found'
  | 'version_not_found'
  | 'if_match_required'
  | 'invalid_if_match'
  | 'invalid_json'
  | 'invalid_body'
  | 'invalid_name'
  | 'invalid_path'
  | 'invalid_version'
  | 'busy'
  | 'invalid_query'
  | 'upload_missing'
  | 'already_member'
  | 'owner_immutable'
  | 'invalid_email'
  | 'member_not_found'
  | 'confirm_mismatch'
  | 'account_deleted'
  | 'trash_not_found'
  | 'too_many_pins'
  | 'job_not_found'
  | 'import_too_large'
  | 'invalid_archive'
  | 'job_running'
  | 'connection_not_found'
  | 'connection_expired'
  | 'connection_state';
export type ApiError = { error: ErrorCode | (string & {}) };

/** Max note body size accepted by PUT/POST (bytes, UTF-8). */
export const MAX_NOTE_BYTES = 1_000_000;

/* ───────────────────────────── M5: attachments ─────────────────────────────
 *   POST   /api/vaults/{vaultId}/files            CreateFileReq -> 201 CreateFileRes   (editor)
 *          Returns a presigned S3 POST (policy enforces content-length-range 1..MAX_FILE_BYTES
 *          and the exact key). The browser POSTs the file straight to S3, then calls /complete.
 *          409 { error: 'path_taken' } if a file with that name (case-insensitive) exists.
 *   POST   /api/vaults/{vaultId}/files/{fileId}/complete         -> 200 FileMeta       (editor)
 *          HeadObject verifies the upload; status pending -> ready. 409 'upload_missing' if absent.
 *   GET    /api/vaults/{vaultId}/files                           -> FilesRes          (viewer)
 *   GET    /api/vaults/{vaultId}/files/{fileId}/url              -> FileUrlRes        (viewer)
 *          Short-lived (5 min) presigned GET; <img src> cannot carry the Bearer token.
 *          Query ?download=1 sets Content-Disposition: attachment.
 *   DELETE /api/vaults/{vaultId}/files/{fileId}                  -> 204               (editor)
 *   PATCH  /api/vaults/{vaultId}/files/{fileId}   MoveFileReq   -> 200 FileMeta        (editor)
 *          M11b: moves the file to another folder. 404 'folder_not_found', 409 'path_taken'
 *          if that folder already has a file of that name (case-insensitive). 400
 *          'folder_required' for '' (no file goes to the top level, see below).
 *
 * M11b, attachments live in folders (docs/superpowers/specs/2026-12-09-m11b-folder-attachments-design.md):
 *   - FileMeta.folder: '' = vault root. Names are unique per folder (case-insensitive), so the
 *     'path_taken' check of POST files is per folder. Items written before M11b have no folder
 *     and are at the root; their name lock key is unchanged (no migration).
 *   - CreateFileReq.folder: normalized like folder paths; 404 'folder_not_found' unless an
 *     existing folder.
 *   - Deleting a folder that still holds files is 409 'folder_not_empty', as for notes.
 *   - No file sits at the top level: POST files and PATCH files/{id} answer 400
 *     'folder_required' for a missing or '' folder. Clients upload into the open note's
 *     folder, or FILES_FOLDER ('Files', paths.ts) when that is the top level or nothing is
 *     open (uploadFolder()), creating it first if missing; an import puts top-level zip
 *     entries there. Items from before this rule may still say '' until they are moved
 *     (backend/scripts/move-root-files.ts); clients still show them at the root.
 *   - Embeds: ![[target]] resolves with resolveEmbed() in links.ts (same folder, then ancestors,
 *     then a unique match elsewhere). Every client and the server use that one rule.
 */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;
export type FileMeta = {
  id: string;
  /** Unique per folder (case-insensitive), no '/'; e.g. 'diagram.png'. */
  name: string;
  /** M11b: the folder the file lives in. '' (vault root) only on files from before uploads needed a folder. */
  folder: string;
  size: number;
  contentType: string;
  status: 'pending' | 'ready';
  createdAt: string;
  createdBy: string;
};
/** `folder` missing or '' is 400 'folder_required'. */
export type CreateFileReq = { name: string; size: number; contentType: string; folder: string };
/** M11b: PATCH files/{fileId}. folder '' is 400 'folder_required'. */
export type MoveFileReq = { folder: string };
export type CreateFileRes = {
  file: FileMeta;
  upload: { url: string; fields: Record<string, string> };
};
export type FilesRes = { files: FileMeta[] };
export type FileUrlRes = { url: string; expiresAt: string };

/* ─────────────────────────────── M6: search ───────────────────────────────
 *   GET    /api/vaults/{vaultId}/search?q=<query>&limit=<1..50, default 20> -> SearchRes (viewer)
 * Full text over title, path, tags and body. Eventually consistent: note writes enqueue an
 * SQS FIFO message (group = vaultId) and an indexer rebuilds that vault's index in S3.
 * Empty or whitespace q -> 400 'invalid_query'.
 */
export type SearchHit = {
  note: NoteMeta;
  /** Plain text around the best match; never HTML. */
  snippet: string;
  /** [start, end) character offsets of matched terms within snippet. */
  highlights: [number, number][];
  score: number;
};
export type SearchRes = { hits: SearchHit[] };

/* ─────────────────────────────── M7: sharing ──────────────────────────────
 *   GET    /api/vaults/{vaultId}/members                         -> MembersRes        (viewer)
 *   POST   /api/vaults/{vaultId}/members      InviteReq          -> 201 Member        (owner)
 *          email normalized with normalizeEmail. A user who already exists with that verified
 *          email becomes a Member immediately (status 'active'); otherwise an Invite is stored
 *          (status 'invited') and accepted on their first sign-in. 409 'already_member'.
 *   PATCH  /api/vaults/{vaultId}/members/{memberKey} ChangeRoleReq -> 200 Member      (owner)
 *   DELETE /api/vaults/{vaultId}/members/{memberKey}             -> 204               (owner, or self to leave)
 *          memberKey = userId for active members, 'invite:<email>' for pending invites.
 *          The owner cannot be demoted or removed: 409 'owner_immutable'.
 *          400 'invalid_email' for a malformed invite email; 404 'member_not_found' for an
 *          unknown memberKey. The list is ordered: owner, active members by name, invites.
 */
export type Member = {
  memberKey: string;
  userId?: string;
  email: string;
  name?: string;
  role: Role;
  status: 'active' | 'invited';
  /** Teams: set when this access came from sharing the library with the owner's team. */
  sharedViaTeamId?: string;
};
export type MembersRes = { members: Member[] };
export type InviteReq = { email: string; role: Exclude<Role, 'owner'> };
export type ChangeRoleReq = { role: Exclude<Role, 'owner'> };

/* ─────────────────────────────── Teams ──────────────────────────────
 * One personal team per user. Being on a team grants nothing by itself: a library or a
 * single note becomes visible to a teammate only when the owner explicitly shares it
 * with the team, and that grant is a snapshot of the team members at share time (later
 * joiners see nothing). Removing a teammate revokes everything they got via the team
 * (direct shares to the person are kept).
 *
 *   GET    /api/team                                            -> TeamRes   (own team)
 *   PATCH  /api/team                          { name }          -> TeamRes   (owner)
 *   POST   /api/team/invites                  { email }         -> 201 TeamMemberEntry
 *          Email normalized with normalizeEmail. A user who already exists with that
 *          verified email joins at once; otherwise the invite is accepted on their
 *          first sign-in with that same verified email. 409 'already_member'.
 *   DELETE /api/team/members/{memberKey}                        -> 204 (owner removes/cancels)
 *   GET    /api/teams/{teamId}                                  -> TeamRes   (any member)
 *   DELETE /api/teams/{teamId}/membership                       -> 204 (leave a team you are in)
 *          memberKey = userId for active members, 'invite:<email>' for pending invites.
 *
 *   POST   /api/vaults/{vaultId}/shares/team { role }            -> 200 ShareTeamRes (vault owner)
 *   DELETE /api/vaults/{vaultId}/shares/team                     -> 204 (undo that snapshot)
 *   POST   /api/vaults/{vaultId}/notes/{noteId}/shares/team { role }  -> 200 ShareTeamRes (vault owner)
 *   DELETE /api/vaults/{vaultId}/notes/{noteId}/shares/team      -> 204
 *   GET    /api/vaults/{vaultId}/notes/{noteId}/shares           -> NoteSharesRes (vault editor)
 *   GET    /api/shared-notes                                     -> SharedNotesRes
 *          Notes shared with the caller that they have no vault membership for.
 *
 * Note routes (GET/PUT note, history, backlinks) also accept a per-note share: vault
 * membership OR a NoteShare of at least the needed role. Tree, search, tags, tasks and
 * notes-batch filter to accessible notes for a caller whose access is only via shares.
 */
export type TeamSummary = {
  id: string;
  name: string;
  ownerId: string;
  /** The caller's role in this team. */
  role: 'owner' | 'member';
};
export type TeamMemberEntry = {
  memberKey: string;
  userId?: string;
  email: string;
  name?: string;
  role: 'owner' | 'member';
  status: 'active' | 'invited';
};
export type Team = TeamSummary & { members: TeamMemberEntry[] };
export type TeamRes = { team: Team };
export type InviteTeamReq = { email: string };
export type RenameTeamReq = { name: string };
export type ShareTeamReq = { role: Exclude<Role, 'owner'> };
export type ShareTeamRes = {
  vaultId: string;
  /** Present for note shares. */
  noteId?: string;
  granted: string[];
  alreadyMember: string[];
};
export type NoteShareEntry = {
  userId: string;
  email: string;
  name?: string;
  role: Exclude<Role, 'owner'>;
};
export type NoteSharesRes = { shares: NoteShareEntry[] };
export type SharedNote = {
  vaultId: string;
  vaultName: string;
  noteId: string;
  title: string;
  path: string;
  role: Exclude<Role, 'owner'>;
};
export type SharedNotesRes = { notes: SharedNote[] };

/* ──────────────────────────── Account deletion ────────────────────────────
 * Required by App Store guideline 5.1.1(v): an app that creates accounts must let users delete
 * them in-app.
 *   DELETE /api/me                      DeleteAccountReq  -> 200 DeleteAccountRes
 *          Must be sent with the Cognito ACCESS token (token_use 'access' with a username
 *          claim, as web and app do for every call); an ID token or a token without a
 *          username is 401 { error: 'unauthorized' } and changes nothing.
 *          `confirm` must equal the signed-in user's email (case-insensitive), else 400
 *          'confirm_mismatch'. The request itself replaces the User item with a pending
 *          tombstone, stops writes to every vault the user owns (`deletedVaults`, the owned
 *          vaults known at request time) and hands the rest to an asynchronous, retried worker:
 *          - every vault the user OWNS is deleted for everyone (notes, versions, files, search
 *            index, members, invites; S3 objects including all object versions); the vaults
 *            leave every member's /me within seconds, the data is purged in the background.
 *          - the user's memberships in other vaults and invites addressed to their email are
 *            removed (a second, delayed pass catches anything created just before).
 *          - the Cognito user is signed out everywhere and deleted.
 *          From the 200 on, every /api route (GET /api/me included) answers 401
 *          { error: 'account_deleted' } for that user, for as long as the deletion is pending
 *          (a pending deletion never expires; a failure is retried and alarmed) and for 2 h
 *          after it completed, so no access token issued before can silently re-create the
 *          account. A repeated DELETE while pending re-triggers the worker; after completion
 *          it is a no-op 200 { deletedVaults: [] }.
 *          Signing in again later with the same Google account starts a fresh, empty account.
 *
 * NOTE: Sign in with Apple must not be enabled for an App Store build until Apple token
 * revocation (/auth/revoke) is implemented; Cognito does not expose Apple tokens.
 */
export type DeleteAccountReq = { confirm: string };
export type DeleteAccountRes = { deletedVaults: string[] };

/* ─────────────────────────────── M9: power features ───────────────────────────────
 * Vault settings (daily notes, templates)
 *   PATCH  /api/vaults/{vaultId}       RenameVaultReq      -> 200 VaultSummary          (owner)
 *          settings fields are validated: folders are normalized paths ('' = vault root),
 *          dailyFormat uses formatDate tokens and must yield a valid file name.
 *
 * Trash (30 days; expired items are purged automatically)
 *   DELETE /api/vaults/{vaultId}/notes/{noteId}  [If-Match]   -> 204  now MOVES TO TRASH (editor)
 *   DELETE /api/vaults/{vaultId}/files/{fileId}              -> 204  now MOVES TO TRASH (editor)
 *          Trashing frees the path/name, drops tags/links/search entries and unpublishes.
 *   GET    /api/vaults/{vaultId}/trash                         -> TrashRes              (viewer)
 *   POST   /api/vaults/{vaultId}/trash/notes/{noteId}/restore  -> 200 NoteMeta          (editor)
 *   POST   /api/vaults/{vaultId}/trash/files/{fileId}/restore  -> 200 FileMeta          (editor)
 *          If the old path/name is taken, restores as '<name> (restored)[ n].<ext>'.
 *   DELETE /api/vaults/{vaultId}/trash/notes/{noteId}          -> 204 purge one         (editor)
 *   DELETE /api/vaults/{vaultId}/trash/files/{fileId}          -> 204 purge one         (editor)
 *   DELETE /api/vaults/{vaultId}/trash                         -> 204 empty trash       (editor)
 *          404 'trash_not_found' for an unknown/expired trash item.
 *          Purge is asynchronous: on 204 the item(s) are already gone from GET trash and can
 *          no longer be restored (404 'trash_not_found'); the history and stored bytes are
 *          deleted in the background shortly after. Repeating the DELETE is harmless.
 *
 * Rename relinks: a PUT that changes a note's path answers as before; the server then
 * asynchronously rewrites [[links]] in the notes linking to it (rewriteWikilinks), saving them as
 * new versions by the renaming user. Clients may see those notes change a few seconds later.
 * Bare [[Old]] links become [[New]], or the path form [[folder/New]] when another note already
 * wins the title New (lowest path among equal titles).
 *
 * Tasks
 *   GET    /api/vaults/{vaultId}/tasks?status=open|done|all (default open) -> TasksRes (viewer)
 *          Eventually consistent like search. Toggling is client-side: GET the note,
 *          toggleTaskLine(body, line, text) and PUT with If-Match (undefined = list is stale).
 *
 * Pins (per user, per vault; recent notes are tracked client-side per device)
 *   PUT    /api/vaults/{vaultId}/pins        PinsReq           -> 200 PinsRes          (viewer)
 *          Max MAX_PINS ids (400 'too_many_pins'); unknown ids are dropped.
 *
 * Public links (read-only, no sign-in)
 *   POST   /api/vaults/{vaultId}/notes/{noteId}/publish       -> 200 PublishRes        (editor)
 *          Idempotent: returns the existing token if already published.
 *   DELETE /api/vaults/{vaultId}/notes/{noteId}/publish       -> 204                   (editor)
 *   GET    /api/public/{token}                 NO AUTH        -> PublicNote | 404 not_found
 *   GET    /api/public/{token}/files/{name}    NO AUTH        -> 302 to a short-lived presigned
 *          GET of the ready attachment `![[name]]` shows in that note (resolveEmbed from the
 *          note's folder; `name` matched case-insensitively), only if the note's current body
 *          embeds it (![[name]]); else 404.
 *          Both public routes send 'X-Robots-Tag: noindex' and are rate limited.
 *          The page URL is https://<domain>/p/<token>.
 *
 * Export / import (asynchronous jobs)
 *   POST   /api/vaults/{vaultId}/export      ExportReq?       -> 202 JobRes            (viewer)
 *          No body (or no `folder`): zip of all notes (current versions, at their paths) +
 *          every ready attachment at '<folder>/<name>' (M11b); root attachments under
 *          'attachments/<name>' (ATTACHMENTS_DIR).
 *          With `folder`: only the notes under that folder (any depth, matched
 *          case-insensitively), at paths relative to it, + the ready attachments in that
 *          folder's subtree (paths relative to it) + the ready attachments those notes embed
 *          from elsewhere (`![[target]]` outside code, resolved with resolveEmbed from each
 *          note's folder) under 'attachments/<name>'; a path already in the zip is skipped.
 *          `folder` is normalized like
 *          a vault path (normalizePath): not a string -> 400 'invalid_body'; invalid ->
 *          400 'invalid_path'. A folder with no notes (or that does not exist) gives an empty
 *          zip. The job carries the normalized `folder`; its download is named
 *          '<folder's last segment>.zip' (vault export: 'notes-export-<YYYY-MM-DD>.zip').
 *          Folder exports share the vault's one-export-at-a-time lock (409 'job_running').
 *   POST   /api/vaults/{vaultId}/import          ImportReq    -> 201 ImportStartRes    (editor)
 *          Presigned POST for a .zip of at most MAX_IMPORT_BYTES ('import_too_large').
 *   POST   /api/vaults/{vaultId}/import/{jobId}/start         -> 202 JobRes            (editor)
 *          .md -> notes at their paths ('<name> (imported).md' on conflict); other files ->
 *          attachments in their zip folder (created if needed; a top-level 'attachments/' maps
 *          to the root), renamed on conflict in that folder, embeds rewritten to follow;
 *          .obsidian/, .trash/ and dotfiles skipped. 'invalid_archive' in Job.error for a bad zip.
 *   GET    /api/vaults/{vaultId}/jobs/{jobId}                 -> 200 Job | 404 job_not_found
 *          Jobs are kept 7 days; export zips 1 day.
 *          One queued/running job per vault and kind: POST export / POST import while another
 *          is queued or running -> 409 JobRunningRes { error: 'job_running', jobId } (poll that
 *          job instead). A job whose worker died is reported failed with error 'timeout' once
 *          it has been running for over 16 minutes.
 *
 * Folder move / rename (M12, asynchronous job kind 'move')
 *   POST   /api/vaults/{vaultId}/folders/move MoveFolderReq -> 202 JobRes            (editor)
 *          Moves folder `from` with everything under it (notes, subfolders, ready and pending
 *          attachments) to `to`. A rename is a move to the same parent with a new last segment;
 *          a case-only rename ('a' -> 'A') only changes the display casing. Both are normalized
 *          (normalizePath; not strings -> 400 'invalid_body', invalid -> 400 'invalid_path').
 *          Checked before the job starts: checkFolderMove(from, to) -> 400 'invalid_path'
 *          (same path, or `to` inside `from`); `from` not an existing folder -> 404
 *          'folder_not_found'; a folder or note already at `to` (case-insensitive) -> 409
 *          'path_taken' (folders are never merged); another move queued/running -> 409
 *          JobRunningRes. Missing parents of `to` are created.
 *          The worker moves every note with a path change (same as PUT with a new path: new
 *          version, history entry, search update, [[path links]] in other notes rewritten),
 *          every attachment as PATCH files/{id} would, then sweeps again (notes created under
 *          `from` meanwhile) and removes the old folders. It is idempotent: a rerun finishes
 *          a move a dead worker left half done. Trashed notes and files keep their old path;
 *          restore already falls back to the root. Job carries `from`/`to`;
 *          `stats.notes`/`stats.files` count what moved. Online-only in both clients.
 */
export type VaultSettings = {
  /** Folder for daily notes; '' = vault root. */
  dailyFolder: string;
  /** formatDate pattern for the daily note's file name (may contain '/'). */
  dailyFormat: string;
  /** Note path used as the daily note template, if any. */
  dailyTemplate?: string;
  /** Folder whose notes are offered as templates. */
  templatesFolder: string;
};
export const DEFAULT_VAULT_SETTINGS: VaultSettings = {
  dailyFolder: 'Journal',
  dailyFormat: 'YYYY-MM-DD',
  templatesFolder: 'Templates',
};

export type TrashedNote = NoteMeta & { deletedAt: string; deletedBy: string; expiresAt: string };
export type TrashedFile = FileMeta & { deletedAt: string; deletedBy: string; expiresAt: string };
export type TrashRes = { notes: TrashedNote[]; files: TrashedFile[] };

export type VaultTask = {
  noteId: string;
  path: string;
  title: string;
  /** 1-based line in the note body. */
  line: number;
  text: string;
  done: boolean;
};
export type TasksRes = { tasks: VaultTask[] };

export const MAX_PINS = 50;
export type PinsReq = { noteIds: string[] };
export type PinsRes = { noteIds: string[] };

export type PublishRes = { token: string; url: string };
export type PublicNote = { title: string; body: string; updatedAt: string };

export const MAX_IMPORT_BYTES = 500 * 1024 * 1024;
export type ImportReq = { size: number };
/** Optional body of POST export: `folder` limits the export to one folder. */
export type ExportReq = { folder?: string };
/** Zip folder of attachments in vault and folder exports (and client note zips). */
export const ATTACHMENTS_DIR = 'attachments';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export type Job = {
  id: string;
  kind: 'export' | 'import' | 'move';
  status: JobStatus;
  createdAt: string;
  /** Folder export: the normalized folder path. Absent for a vault export and imports. */
  folder?: string;
  /** Folder move (M12): the folder moved and where it went (normalized). */
  from?: string;
  to?: string;
  /** Export: presigned download URL once done (expires with the zip). */
  url?: string;
  error?: ErrorCode | (string & {});
  stats?: { notes: number; files: number; skipped: number; renamed: number };
};
export type JobRes = { job: Job };
/** Body of POST folders/move (M12). */
export type MoveFolderReq = { from: string; to: string };
/** 409 body of POST export / import while a job of that kind is queued or running. */
export type JobRunningRes = { error: 'job_running'; jobId: string };
export type ImportStartRes = { job: Job; upload: { url: string; fields: Record<string, string> } };

/* ------------------------------------------------------------------------------------------
 * M10 — offline-first and live sync
 *
 * Clients keep a local copy of each vault (tree + note bodies) and an outbox of offline
 * writes, and poll for changes. Two server additions; nothing else changes.
 *
 *   GET  /api/vaults/{vaultId}/tree   (unchanged body) now sends `ETag: "<hex>"` (a hash of
 *        the exact response body; strong, quoted). A request with a matching
 *        `If-None-Match` gets 304 with no body. Clients poll it about every 30 s while
 *        visible/foregrounded, and at once on focus/online/resume.
 *   POST /api/vaults/{vaultId}/notes-batch   NotesBatchReq -> NotesBatchRes   (viewer)
 *        Up to MAX_BATCH_NOTES ids (deduped; more -> 400 invalid_body). Returns current
 *        notes (same shape as GET note, pinned to their current version). Ids that don't
 *        exist, are trashed or are not in this vault go to `missing`. If the response would
 *        exceed BATCH_RESPONSE_BYTES, the remaining ids go to `deferred` (in request
 *        order) and the client asks again for them. At least one note is always returned
 *        when any exist, even if it alone exceeds the budget.
 *
 * Client sync model (web and Flutter, same rules):
 *  - The local store is per signed-in user (keyed by user id) and is wiped on sign-out
 *    and on account deletion, like drafts.
 *  - Sync: fetch tree (If-None-Match). For every note whose version differs from the local
 *    copy (or is missing locally), fetch bodies via notes-batch; delete local notes absent
 *    from the tree (unless they have pending outbox entries). Attachments are not cached
 *    beyond what the browser/http cache already keeps.
 *  - Offline writes allowed: edit an existing note's body, create a new note; since M11a
 *    also rename/move a note, delete/trash a note and create/delete folders (see the outbox
 *    entries in the clients). Everything else (folder move/rename (M12), uploads, publish,
 *    pins, members, settings, import/export, history/restore) is online-only and disabled
 *    while offline.
 *  - Outbox entries: { kind:'save', noteId, baseVersion, body } (coalesced per note: last
 *    body wins, baseVersion is the first) and { kind:'create', tempId, path, body }.
 *    Replayed in order when online: save -> PUT with If-Match baseVersion; a 409
 *    version_conflict goes to the existing conflict flow (the local text becomes a draft;
 *    nothing is silently overwritten). create -> POST notes; 409 path_taken retries as
 *    "<name> 2.md", "<name> 3.md"...; then later outbox entries/open editors referring to
 *    tempId switch to the real id.
 *  - Reads while offline come from the local copy; full-text search, backlinks, tags,
 *    tasks, trash and history need the network (title search works offline).
 * ---------------------------------------------------------------------------------------- */
export const MAX_BATCH_NOTES = 100;
/** Server-side budget for one notes-batch response (Lambda's limit is 6 MB). */
export const BATCH_RESPONSE_BYTES = 4 * 1024 * 1024;
export type NotesBatchReq = { ids: string[] };
export type NotesBatchRes = { notes: Note[]; missing: string[]; deferred: string[] };

/* ------------------------------------------------------------------------------------------
 * MCP connections — one-time approval of each Claude connection
 *
 * A connection is one sign-in of Claude (the MCP client) to Notes; refreshing its tokens keeps
 * the same connection, signing in again (re-adding the connector, or after the 30-day refresh
 * token expired) makes a new one. The first tool call of an unknown connection stores it as
 * 'pending' and the tool answers with instructions; tools run only once the user approved it
 * here. initialize and tools/list are never gated.
 *
 *   GET  /api/mcp/connections                         -> 200 McpConnectionsRes
 *        The caller's connections: pending first, then newest first. A pending connection
 *        can be approved for 24 h after it was requested (it is hidden after that; the next
 *        tool call from the same connection requests it again). At most MAX_PENDING_MCP
 *        pending connections per user; further ones are refused by the tool until some are
 *        approved or revoked. Approved and revoked connections disappear 31 days after they
 *        were created / revoked, when no token of theirs can still be valid.
 *   POST /api/mcp/connections/{connectionId}/approve  -> 200 McpConnectionRes
 *        pending -> approved. 409 'connection_expired' once the 24 h have passed.
 *   POST /api/mcp/connections/{connectionId}/revoke   -> 200 McpConnectionRes
 *        pending | approved -> revoked. Claude must be re-connected (signed in again) and the
 *        new connection approved to use the notes again.
 *        Both: 404 'connection_not_found' for an unknown id (or another user's);
 *        409 'connection_state' for any other transition (e.g. approving a revoked one).
 *   These routes accept only web/app tokens: an MCP token cannot approve its own connection.
 *   Account deletion removes every connection.
 * ---------------------------------------------------------------------------------------- */
export const MAX_PENDING_MCP = 10;
export type McpConnectionStatus = 'pending' | 'approved' | 'revoked';
export type McpConnection = {
  /** The connection's id (its sign-in's origin_jti); not secret. */
  id: string;
  status: McpConnectionStatus;
  /** When Claude first used it (for pending: last requested). */
  createdAt: string;
  approvedAt?: string;
  revokedAt?: string;
  /** Last tool call, recorded at most every 5 minutes. */
  lastUsedAt?: string;
};
export type McpConnectionsRes = { connections: McpConnection[] };
export type McpConnectionRes = { connection: McpConnection };
