// The client interface every screen codes against. HttpNotesApi (lib/api/http_api.dart)
// implements it over the real HTTP API; tests use mocktail mocks of NotesApi.
// Semantics follow packages/core/src/api.ts and web/src/api.ts exactly.
import 'models.dart';

/// Any non-2xx response that is not modelled as a result value.
class ApiException implements Exception {
  ApiException(this.status, this.code);
  final int status;

  /// The `{ error }` code from the body, or the status text.
  final String code;
  @override
  String toString() => 'ApiException($status $code)';
}

/// 403: role too low or not a member of the vault.
class ForbiddenException extends ApiException {
  ForbiddenException(super.status, super.code);
}

class NotFoundException extends ApiException {
  NotFoundException(super.status, super.code);
}

/// 409 { error: 'path_taken' } on create, rename, move or file create.
class PathTakenException extends ApiException {
  PathTakenException(super.status, super.code);
}

/// 401 after a refresh attempt: the user must sign in again.
class UnauthorizedException extends ApiException {
  UnauthorizedException([String code = 'unauthorized']) : super(401, code);
}

/// 401 { error: 'account_deleted' }: the account was deleted (here or on another device) and
/// the token predates it. Never refreshed or retried; the client has already signed out
/// locally with `AuthService.signOut(accountDeleted: true)`. A subclass of
/// [UnauthorizedException], so every existing "back to sign-in" catch site still applies.
class AccountDeletedException extends UnauthorizedException {
  AccountDeletedException() : super('account_deleted');
}

/// Outcome of a versioned write (save, restore, guarded delete): a stale If-Match is a
/// result carrying the server's current note, never an exception.
sealed class WriteResult {
  const WriteResult();
}

class Saved extends WriteResult {
  const Saved(this.meta);
  final NoteMeta meta;
}

class Deleted extends WriteResult {
  const Deleted();
}

class Conflict extends WriteResult {
  const Conflict(this.current);

  /// The server's copy (ConflictRes.current).
  final Note current;
}

abstract interface class NotesApi {
  Future<Me> me();

  /// DELETE /api/me. [confirm] must equal the user's email (case-insensitive), else
  /// ApiException(400, 'confirm_mismatch'). Returns the ids of the vaults that were deleted
  /// (those the user owned). Afterwards every call throws [AccountDeletedException].
  Future<List<String>> deleteAccount(String confirm);
  Future<VaultSummary> createVault(String name);
  Future<VaultSummary> renameVault(String vaultId, String name);

  Future<Tree> tree(String vaultId);
  Future<String> createFolder(String vaultId, String path);

  /// 409 folder_not_empty surfaces as ApiException.
  Future<void> deleteFolder(String vaultId, String path);

  /// Throws PathTakenException when the path exists.
  Future<Note> createNote(String vaultId, String path, {String? body});

  /// The ETag version is authoritative over the body's version.
  Future<Note> getNote(String vaultId, String noteId);

  /// PUT with If-Match. [path] set = rename/move (PathTakenException if taken).
  /// Returns [Saved] or [Conflict].
  Future<WriteResult> saveNote(String vaultId, String noteId, int version, String body, {String? path});

  /// With [version], If-Match guards the delete -> [Deleted] or [Conflict].
  Future<WriteResult> deleteNote(String vaultId, String noteId, {int? version});

  Future<List<HistoryEntry>> history(String vaultId, String noteId);
  Future<Note> historyVersion(String vaultId, String noteId, int version);

  /// POST restore with If-Match: currentVersion -> [Saved] or [Conflict].
  Future<WriteResult> restore(String vaultId, String noteId, int currentVersion, int version);

  Future<List<NoteMeta>> backlinks(String vaultId, String noteId);
  Future<List<TagCount>> tags(String vaultId);

  /* M5 */
  Future<List<FileMeta>> listFiles(String vaultId);

  /// Presign, POST the bytes to S3 (multipart form: fields first, then 'file'), then
  /// /complete. [read] is opened once and streamed (files go up to [maxFileBytes], never
  /// held in memory); [size] must be its length. Rejects an empty file or one over
  /// [maxFileBytes] before any request. M11b: into [folder], never '' (no file sits at the
  /// top level: 400 folder_required); 404 folder_not_found ([NotFoundException]) when it
  /// doesn't exist (inFolder in features/files/file_utils.dart creates it and retries).
  Future<FileMeta> uploadFile(
    String vaultId,
    String name,
    String contentType,
    int size,
    Stream<List<int>> Function() read, {
    required String folder,
  });

  /// M11b: PATCH files/{id} { folder } (never '': 400 folder_required). [PathTakenException]
  /// when that folder has a file of that name; [NotFoundException] 'folder_not_found'.
  Future<FileMeta> moveFile(String vaultId, String fileId, String folder);

  /// Short-lived presigned GET.
  Future<Uri> fileUrl(String vaultId, String fileId, {bool download = false});
  Future<void> deleteFile(String vaultId, String fileId);

  /* M6 — eventually consistent. Empty q is a caller bug (400 invalid_query). */
  Future<List<SearchHit>> search(String vaultId, String q, {int? limit});

  /* M7 */
  Future<List<Member>> members(String vaultId);
  Future<Member> invite(String vaultId, String email, Role role);
  Future<Member> changeRole(String vaultId, String memberKey, Role role);
  Future<void> removeMember(String vaultId, String memberKey);

  /* M9 */

  /// PATCH the vault's settings (owner). Clearing the daily template sends '' for it.
  Future<VaultSummary> updateVaultSettings(String vaultId, VaultSettings settings);

  /// Trashed notes and files (viewer+). Note and file deletes above move to the trash.
  Future<Trash> trash(String vaultId);

  /// Restores a trashed note, as `<name> (restored).md` if its path is taken now.
  Future<NoteMeta> restoreNote(String vaultId, String noteId);
  Future<FileMeta> restoreFile(String vaultId, String fileId);

  /// Delete one trashed item for good.
  Future<void> purgeNote(String vaultId, String noteId);
  Future<void> purgeFile(String vaultId, String fileId);
  Future<void> emptyTrash(String vaultId);

  /// Eventually consistent, like search.
  Future<List<VaultTask>> tasks(String vaultId, {TaskStatus status = TaskStatus.open});

  /// Replaces the caller's pins in this vault (max [maxPins]); returns the stored ids.
  Future<List<String>> setPins(String vaultId, List<String> noteIds);

  /// Idempotent: returns the existing link when already published.
  Future<PublishRes> publish(String vaultId, String noteId);
  Future<void> unpublish(String vaultId, String noteId);

  /// The whole vault, or with [folder] only the notes under it (paths relative to it) plus
  /// the attachments those notes embed.
  Future<Job> startExport(String vaultId, {String? folder});

  /// Asks for a presigned POST for a zip of [size] bytes (at most [maxImportBytes]), streams
  /// [read] to S3, then starts the import job.
  Future<Job> startImport(String vaultId, int size, Stream<List<int>> Function() read);
  Future<Job> job(String vaultId, String jobId);

  /* M12 */

  /// POST folders/move: starts the job moving folder [from] (and everything under it) to
  /// [to]; a rename is a move to the same parent. Errors: [NotFoundException]
  /// 'folder_not_found', [PathTakenException] (a folder or note is at [to]), ApiException
  /// 400 'invalid_path' (same path, or [to] inside [from]) and 409 'job_running'.
  Future<Job> moveFolder(String vaultId, String from, String to);

  /* M10 */

  /// GET tree with If-None-Match: [TreeNotModified] on 304, else the tree and its ETag.
  /// Kept apart from [tree] so plain readers (and their mocks) stay as they are.
  Future<TreeFetch> treeSince(String vaultId, {String? ifNoneMatch});

  /// POST notes-batch: up to [maxBatchNotes] ids.
  Future<NotesBatchRes> notesBatch(String vaultId, List<String> ids);
}
