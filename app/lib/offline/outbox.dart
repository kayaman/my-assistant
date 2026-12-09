// Offline writes waiting for the server (contract: "M10" in packages/core/src/api.ts).
//   save   { noteId, baseVersion, body }  coalesced per note: last body wins, baseVersion
//          is the first. [SaveEntry.conflict] is set once a replay came back 409: the entry
//          then waits for the user (the conflict flow) and is not replayed.
//   create { tempId, path, body }  a note made offline; [tempId] stands for its id until
//          the POST answers with the real one.
// Either kind may carry a [SyncFailure]: the server refused it for good (400/403/413...).
// It is then never replayed and nothing more joins it; the user copies or discards it.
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

sealed class OutboxEntry {
  const OutboxEntry();

  /// The note this entry writes (its temp id for a create).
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
            body: j['body'] as String,
            conflict: j['conflict'] == null ? null : Note.fromJson(j['conflict'] as Map<String, dynamic>),
            failure: failure,
          ),
        'create' => CreateEntry(
            tempId: j['tempId'] as String,
            path: j['path'] as String,
            body: j['body'] as String,
            failure: failure,
          ),
        _ => null,
      };
    } catch (_) {
      return null;
    }
  }
}

class SaveEntry extends OutboxEntry {
  const SaveEntry({required this.noteId, required this.baseVersion, required this.body, this.conflict, this.failure});
  @override
  final String noteId;
  final int baseVersion;
  final String body;

  /// The server's note from a 409 on replay; set = waiting for the user.
  final Note? conflict;

  @override
  final SyncFailure? failure;

  SaveEntry copyWith({int? baseVersion, String? body, SyncFailure? failure}) => SaveEntry(
        noteId: noteId,
        baseVersion: baseVersion ?? this.baseVersion,
        body: body ?? this.body,
        conflict: conflict,
        failure: failure ?? this.failure,
      );

  @override
  Map<String, dynamic> toJson() => {
        'kind': 'save',
        'noteId': noteId,
        'baseVersion': baseVersion,
        'body': body,
        if (conflict != null) 'conflict': conflict!.toJson(),
        if (failure != null) 'failure': failure!.toJson(),
      };
}

class CreateEntry extends OutboxEntry {
  const CreateEntry({required this.tempId, required this.path, required this.body, this.failure});
  final String tempId;
  final String path;
  final String body;

  @override
  final SyncFailure? failure;

  @override
  String get noteId => tempId;

  CreateEntry copyWith({String? path, String? body, SyncFailure? failure}) => CreateEntry(
        tempId: tempId,
        path: path ?? this.path,
        body: body ?? this.body,
        failure: failure ?? this.failure,
      );

  @override
  Map<String, dynamic> toJson() => {
        'kind': 'create',
        'tempId': tempId,
        'path': path,
        'body': body,
        if (failure != null) 'failure': failure!.toJson(),
      };
}

/// Temp ids look like this; the server never hands out ids with this prefix.
const tempIdPrefix = 'local:';

bool isTempId(String id) => id.startsWith(tempIdPrefix);
