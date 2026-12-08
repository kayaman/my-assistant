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

export type VaultSummary = { id: string; name: string; role: Role };
export type Me = { user: { id: string; email: string; name: string }; vaults: VaultSummary[] };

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
};
export type Note = NoteMeta & { body: string };

export type Tree = { folders: string[]; notes: NoteMeta[] };

export type CreateVaultReq = { name: string };
export type RenameVaultReq = { name: string };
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
  | 'account_deleted';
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
 * Embeds: ![[name.png]] resolves to the file whose name matches case-insensitively.
 */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export type FileMeta = {
  id: string;
  /** Unique per vault (case-insensitive), no '/'; e.g. 'diagram.png'. */
  name: string;
  size: number;
  contentType: string;
  status: 'pending' | 'ready';
  createdAt: string;
  createdBy: string;
};
export type CreateFileReq = { name: string; size: number; contentType: string };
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
};
export type MembersRes = { members: Member[] };
export type InviteReq = { email: string; role: Exclude<Role, 'owner'> };
export type ChangeRoleReq = { role: Exclude<Role, 'owner'> };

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
