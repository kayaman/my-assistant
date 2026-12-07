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
  | 'busy';
export type ApiError = { error: ErrorCode | (string & {}) };

/** Max note body size accepted by PUT/POST (bytes, UTF-8). */
export const MAX_NOTE_BYTES = 1_000_000;
