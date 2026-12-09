// Offline writes waiting for the server (contract: "M10" in packages/core/src/api.ts, and
// M11a for renames, deletes and folders).
//   save   { noteId, baseVersion, basePath, body?, path?, deleted? }  one record per note,
//          coalesced: last body and last path win, baseVersion/basePath are the first.
//          [SaveEntry.conflict] is set once a replay came back 409: the text then waits for
//          the user (the conflict flow) and is not replayed.
//   create { tempId, path, body, deleted? }  a note made offline; [tempId] stands for its id
//          until the POST answers with the real one.
//   mkdir / rmdir { path }  a folder made or removed offline.
// A save or create may carry a [SyncFailure]: the server refused it for good
// (400/403/413...). It is then never replayed and nothing more joins it; the user copies
// or discards it.
import '../api/models.dart';

/// Why the server refused an entry for good: the response status and its error code.
class SyncFailure {
  const SyncFailure(this.status, this.code);
  final int status;
  final String code;

  Map<String, dynamic> toJson() => {'status': status, 'code': code};

  static SyncFailure? fromJson(Object? j) {
    if (j is! Map<String, dynamic>) return null;
    return SyncFailure((j['status'] as num).toInt(), j['code'] as String);
  }
}

/// Which folder change a [FolderEntry] records.
enum FolderOp { mkdir, rmdir }

sealed class OutboxEntry {
  const OutboxEntry();

  /// The note this entry writes (its temp id for a create; '' for a folder entry).
  String get noteId;

  /// Set when the server refused this entry for good.
  SyncFailure? get failure;

  Map<String, dynamic> toJson();

  static OutboxEntry? fromJson(Object? j) {
    if (j is! Map<String, dynamic>) return null;
    try {
      final failure = SyncFailure.fromJson(j['failure']);
      return switch (j['kind']) {
        'save' => SaveEntry(
            noteId: j['noteId'] as String,
            baseVersion: (j['baseVersion'] as num).toInt(),
            basePath: j['basePath'] as String? ?? '',
            body: j['body'] as String?,
            path: j['path'] as String?,
            deleted: j['deleted'] == true,
            conflict: j['conflict'] == null ? null : Note.fromJson(j['conflict'] as Map<String, dynamic>),
            failure: failure,
          ),
        'create' => CreateEntry(
            tempId: j['tempId'] as String,
            path: j['path'] as String,
            body: j['body'] as String,
            deleted: j['deleted'] == true,
            deletedAt: (j['deletedAt'] as num?)?.toInt(),
            failure: failure,
          ),
        'mkdir' => FolderEntry(op: FolderOp.mkdir, path: j['path'] as String, failure: failure),
        'rmdir' => FolderEntry(op: FolderOp.rmdir, path: j['path'] as String, failure: failure),
        _ => null,
      };
    } catch (_) {
      return null;
    }
  }
}

class SaveEntry extends OutboxEntry {
  const SaveEntry({
    required this.noteId,
    required this.baseVersion,
    this.basePath = '',
    this.body,
    this.path,
    this.deleted = false,
    this.conflict,
    this.failure,
  });
  @override
  final String noteId;
  final int baseVersion;

  /// The server path at [baseVersion] ('' only in an entry written before M11a, until load).
  final String basePath;

  /// The text to send; null = no text change pending.
  final String? body;

  /// The path to move the note to; null = no move pending.
  final String? path;

  /// The note is to be deleted (a pending [body] or [path] is kept only for undo).
  final bool deleted;

  /// The server's note from a 409 on replay; set = waiting for the user.
  final Note? conflict;

  @override
  final SyncFailure? failure;

  SaveEntry copyWith({
    int? baseVersion,
    String? basePath,
    String? body,
    String? path,
    bool? deleted,
    Note? conflict,
    SyncFailure? failure,
    bool clearBody = false,
    bool clearPath = false,
    bool clearConflict = false,
  }) =>
      SaveEntry(
        noteId: noteId,
        baseVersion: baseVersion ?? this.baseVersion,
        basePath: basePath ?? this.basePath,
        body: clearBody ? null : body ?? this.body,
        path: clearPath ? null : path ?? this.path,
        deleted: deleted ?? this.deleted,
        conflict: clearConflict ? null : conflict ?? this.conflict,
        failure: failure ?? this.failure,
      );

  @override
  Map<String, dynamic> toJson() => {
        'kind': 'save',
        'noteId': noteId,
        'baseVersion': baseVersion,
        'basePath': basePath,
        if (body != null) 'body': body,
        if (path != null) 'path': path,
        if (deleted) 'deleted': true,
        if (conflict != null) 'conflict': conflict!.toJson(),
        if (failure != null) 'failure': failure!.toJson(),
      };
}

class CreateEntry extends OutboxEntry {
  const CreateEntry({
    required this.tempId,
    required this.path,
    required this.body,
    this.deleted = false,
    this.deletedAt,
    this.failure,
  });
  final String tempId;
  final String path;
  final String body;

  /// Deleted before it was sent: never sent, kept only so undo can restore it.
  final bool deleted;

  /// When it was deleted (epoch ms): it is dropped for good only after the undo grace
  /// period (R11), so an Undo shortly after still finds it.
  final int? deletedAt;

  @override
  final SyncFailure? failure;

  @override
  String get noteId => tempId;

  CreateEntry copyWith({
    String? path,
    String? body,
    bool? deleted,
    int? deletedAt,
    bool clearDeletedAt = false,
    SyncFailure? failure,
  }) =>
      CreateEntry(
        tempId: tempId,
        path: path ?? this.path,
        body: body ?? this.body,
        deleted: deleted ?? this.deleted,
        deletedAt: clearDeletedAt ? null : deletedAt ?? this.deletedAt,
        failure: failure ?? this.failure,
      );

  @override
  Map<String, dynamic> toJson() => {
        'kind': 'create',
        'tempId': tempId,
        'path': path,
        'body': body,
        if (deleted) 'deleted': true,
        if (deletedAt != null) 'deletedAt': deletedAt,
        if (failure != null) 'failure': failure!.toJson(),
      };
}

/// A folder made or removed offline.
class FolderEntry extends OutboxEntry {
  const FolderEntry({required this.op, required this.path, this.failure});
  final FolderOp op;
  final String path;

  @override
  String get noteId => '';

  @override
  final SyncFailure? failure;

  FolderEntry copyWith({SyncFailure? failure}) => FolderEntry(op: op, path: path, failure: failure ?? this.failure);

  @override
  Map<String, dynamic> toJson() => {
        'kind': op.name,
        'path': path,
        if (failure != null) 'failure': failure!.toJson(),
      };
}

/// Temp ids look like this; the server never hands out ids with this prefix.
const tempIdPrefix = 'local:';

bool isTempId(String id) => id.startsWith(tempIdPrefix);
