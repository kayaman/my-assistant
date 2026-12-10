// Dart mirror of the HTTP contract in packages/core/src/api.ts. That file is binding:
// field names and semantics here must follow it. JSON in, immutable values out.
import '../core/links.dart' show EmbedCandidate;

enum Role {
  viewer,
  editor,
  owner;

  static Role parse(String s) => Role.values.firstWhere((r) => r.name == s);

  /// Mirrors roleAtLeast() in packages/core/src/roles.ts.
  bool atLeast(Role need) => index >= need.index;
}

/// M9 vault-wide settings (daily notes, templates). Defaults apply to unset fields.
class VaultSettings {
  const VaultSettings({
    required this.dailyFolder,
    required this.dailyFormat,
    this.dailyTemplate,
    required this.templatesFolder,
  });

  /// DEFAULT_VAULT_SETTINGS.
  static const defaults = VaultSettings(dailyFolder: 'Journal', dailyFormat: 'YYYY-MM-DD', templatesFolder: 'Templates');

  /// Folder for daily notes; '' = vault root.
  final String dailyFolder;

  /// formatDate pattern for the daily note's file name (may contain '/').
  final String dailyFormat;

  /// Note path used as the daily note template, if any.
  final String? dailyTemplate;

  /// Folder whose notes are offered as templates.
  final String templatesFolder;

  /// Same shape as fromJson reads (the offline /me cache).
  Map<String, dynamic> toJson() => {
        'dailyFolder': dailyFolder,
        'dailyFormat': dailyFormat,
        'dailyTemplate': ?dailyTemplate,
        'templatesFolder': templatesFolder,
      };

  factory VaultSettings.fromJson(Map<String, dynamic>? j) {
    if (j == null) return defaults;
    final tpl = j['dailyTemplate'] as String?;
    return VaultSettings(
      dailyFolder: j['dailyFolder'] as String? ?? defaults.dailyFolder,
      dailyFormat: j['dailyFormat'] as String? ?? defaults.dailyFormat,
      dailyTemplate: tpl == null || tpl.isEmpty ? null : tpl,
      templatesFolder: j['templatesFolder'] as String? ?? defaults.templatesFolder,
    );
  }
}

class VaultSummary {
  const VaultSummary({
    required this.id,
    required this.name,
    required this.role,
    this.settings = VaultSettings.defaults,
    this.pins = const [],
  });
  final String id;
  final String name;
  final Role role;

  /// M9: vault-wide settings.
  final VaultSettings settings;

  /// M9: the caller's pinned note ids in this vault, in pin order.
  final List<String> pins;

  Map<String, dynamic> toJson() =>
      {'id': id, 'name': name, 'role': role.name, 'settings': settings.toJson(), 'pins': pins};

  factory VaultSummary.fromJson(Map<String, dynamic> j) => VaultSummary(
        id: j['id'] as String,
        name: j['name'] as String,
        role: Role.parse(j['role'] as String),
        settings: VaultSettings.fromJson(j['settings'] as Map<String, dynamic>?),
        pins: [for (final p in (j['pins'] as List? ?? const [])) p as String],
      );

  VaultSummary copyWith({String? name, VaultSettings? settings, List<String>? pins}) => VaultSummary(
        id: id,
        name: name ?? this.name,
        role: role,
        settings: settings ?? this.settings,
        pins: pins ?? this.pins,
      );
}

class Me {
  const Me({required this.userId, required this.email, required this.name, required this.vaults});
  final String userId;
  final String email;
  final String name;
  final List<VaultSummary> vaults;

  Map<String, dynamic> toJson() => {
        'user': {'id': userId, 'email': email, 'name': name},
        'vaults': [for (final v in vaults) v.toJson()],
      };

  factory Me.fromJson(Map<String, dynamic> j) {
    final u = j['user'] as Map<String, dynamic>;
    return Me(
      userId: u['id'] as String,
      email: u['email'] as String,
      name: u['name'] as String,
      vaults: [for (final v in j['vaults'] as List) VaultSummary.fromJson(v as Map<String, dynamic>)],
    );
  }
}

class NoteMeta {
  const NoteMeta({
    required this.id,
    required this.path,
    required this.title,
    required this.tags,
    required this.version,
    required this.updatedAt,
    required this.updatedBy,
    this.publicToken,
  });
  final String id;

  /// Vault-relative, '/'-separated, ends in '.md'.
  final String path;

  /// Basename without '.md'; what [[wikilinks]] match against.
  final String title;
  final List<String> tags;

  /// Monotonic per note, starts at 1. Sent back as If-Match.
  final int version;
  final String updatedAt;
  final String updatedBy;

  /// M9: set while the note is published at `/p/<publicToken>`.
  final String? publicToken;

  Map<String, dynamic> toJson() => {
        'id': id,
        'path': path,
        'title': title,
        'tags': tags,
        'version': version,
        'updatedAt': updatedAt,
        'updatedBy': updatedBy,
        'publicToken': ?publicToken,
      };

  factory NoteMeta.fromJson(Map<String, dynamic> j) => NoteMeta(
        id: j['id'] as String,
        path: j['path'] as String,
        title: j['title'] as String,
        tags: [for (final t in (j['tags'] as List? ?? const [])) t as String],
        version: (j['version'] as num).toInt(),
        updatedAt: j['updatedAt'] as String? ?? '',
        updatedBy: j['updatedBy'] as String? ?? '',
        publicToken: j['publicToken'] as String?,
      );
}

class Note extends NoteMeta {
  const Note({
    required super.id,
    required super.path,
    required super.title,
    required super.tags,
    required super.version,
    required super.updatedAt,
    required super.updatedBy,
    super.publicToken,
    required this.body,
  });
  final String body;

  @override
  Map<String, dynamic> toJson() => {...super.toJson(), 'body': body};

  factory Note.fromJson(Map<String, dynamic> j) {
    final m = NoteMeta.fromJson(j);
    return Note(
      id: m.id,
      path: m.path,
      title: m.title,
      tags: m.tags,
      version: m.version,
      updatedAt: m.updatedAt,
      updatedBy: m.updatedBy,
      publicToken: m.publicToken,
      body: j['body'] as String? ?? '',
    );
  }

  Note withVersion(int v) => withBody(body, version: v);

  Note withBody(String body, {int? version}) => Note(
        id: id, path: path, title: title, tags: tags, version: version ?? this.version,
        updatedAt: updatedAt, updatedBy: updatedBy, publicToken: publicToken, body: body,
      );
}

class Tree {
  const Tree({required this.folders, required this.notes, this.files = const [], this.filesListed = false});
  final List<String> folders;
  final List<NoteMeta> notes;

  /// M11b: every ready attachment. Empty when the server (or a tree cached before M11b)
  /// doesn't list them; see [filesListed].
  final List<TreeFile> files;

  /// Whether the tree carried `files` at all (an M11b server). When false, [files] says
  /// nothing and readers fall back to listing the files.
  final bool filesListed;

  /// This tree with other folders and/or notes, the same files.
  Tree withEntries({List<String>? folders, List<NoteMeta>? notes}) =>
      Tree(folders: folders ?? this.folders, notes: notes ?? this.notes, files: files, filesListed: filesListed);

  /// Notes as metadata only, even when they are [Note]s.
  Map<String, dynamic> toJson() => {
        'folders': folders,
        'notes': [for (final n in notes) n.toJson()..remove('body')],
        if (filesListed) 'files': [for (final f in files) f.toJson()],
      };

  factory Tree.fromJson(Map<String, dynamic> j) => Tree(
        folders: [for (final f in j['folders'] as List) f as String],
        notes: [for (final n in j['notes'] as List) NoteMeta.fromJson(n as Map<String, dynamic>)],
        files: [for (final f in (j['files'] as List?) ?? const []) TreeFile.fromJson(f as Map<String, dynamic>)],
        filesListed: j['files'] is List,
      );
}

/// M11b: a ready attachment as the tree lists it.
class TreeFile implements EmbedCandidate {
  const TreeFile({
    required this.id,
    required this.name,
    this.folder = '',
    required this.size,
    required this.contentType,
  });
  @override
  final String id;
  @override
  final String name;

  /// '' = vault root.
  @override
  final String folder;
  final int size;
  final String contentType;

  /// `folder/name`, or the name at the root.
  String get path => folder.isEmpty ? name : '$folder/$name';

  factory TreeFile.fromJson(Map<String, dynamic> j) => TreeFile(
        id: j['id'] as String,
        name: j['name'] as String,
        folder: j['folder'] as String? ?? '',
        size: (j['size'] as num).toInt(),
        contentType: j['contentType'] as String? ?? 'application/octet-stream',
      );

  /// A ready [FileMeta] as the tree would list it.
  factory TreeFile.of(FileMeta f) =>
      TreeFile(id: f.id, name: f.name, folder: f.folder, size: f.size, contentType: f.contentType);

  Map<String, dynamic> toJson() => {'id': id, 'name': name, 'folder': folder, 'size': size, 'contentType': contentType};
}

class HistoryEntry {
  const HistoryEntry({required this.version, required this.updatedAt, required this.updatedBy});
  final int version;
  final String updatedAt;
  final String updatedBy;

  factory HistoryEntry.fromJson(Map<String, dynamic> j) => HistoryEntry(
        version: (j['version'] as num).toInt(),
        updatedAt: j['updatedAt'] as String? ?? '',
        updatedBy: j['updatedBy'] as String? ?? '',
      );
}

class TagCount {
  const TagCount(this.tag, this.count);
  final String tag;
  final int count;
}

/// Max note body accepted by PUT/POST (bytes, UTF-8).
const maxNoteBytes = 1000000;

/* ── M5 attachments ── */
const maxFileBytes = 200 * 1024 * 1024;

class FileMeta implements EmbedCandidate {
  const FileMeta({
    required this.id,
    required this.name,
    this.folder = '',
    required this.size,
    required this.contentType,
    required this.status,
    required this.createdAt,
    required this.createdBy,
  });
  @override
  final String id;

  /// Unique per folder (case-insensitive), no '/'.
  @override
  final String name;

  /// M11b: the folder the file lives in, '' for the vault root (also when missing).
  @override
  final String folder;
  final int size;
  final String contentType;

  /// 'pending' | 'ready'
  final String status;
  final String createdAt;
  final String createdBy;

  bool get ready => status == 'ready';

  /// `folder/name`, or the name at the root.
  String get path => folder.isEmpty ? name : '$folder/$name';

  /// A file the tree lists (always ready; who made it and when are not listed).
  factory FileMeta.fromTree(TreeFile f) => FileMeta(
        id: f.id,
        name: f.name,
        folder: f.folder,
        size: f.size,
        contentType: f.contentType,
        status: 'ready',
        createdAt: '',
        createdBy: '',
      );

  factory FileMeta.fromJson(Map<String, dynamic> j) => FileMeta(
        id: j['id'] as String,
        name: j['name'] as String,
        folder: j['folder'] as String? ?? '',
        size: (j['size'] as num).toInt(),
        contentType: j['contentType'] as String,
        status: j['status'] as String,
        createdAt: j['createdAt'] as String? ?? '',
        createdBy: j['createdBy'] as String? ?? '',
      );
}

class UploadTarget {
  const UploadTarget({required this.url, required this.fields});
  final String url;
  final Map<String, String> fields;

  factory UploadTarget.fromJson(Map<String, dynamic> u) => UploadTarget(
        url: u['url'] as String,
        fields: (u['fields'] as Map).map((k, v) => MapEntry(k as String, v as String)),
      );
}

class CreateFileRes {
  const CreateFileRes({required this.file, required this.upload});
  final FileMeta file;
  final UploadTarget upload;

  factory CreateFileRes.fromJson(Map<String, dynamic> j) => CreateFileRes(
        file: FileMeta.fromJson(j['file'] as Map<String, dynamic>),
        upload: UploadTarget.fromJson(j['upload'] as Map<String, dynamic>),
      );
}

/* ── M6 search ── */
class SearchHit {
  const SearchHit({required this.note, required this.snippet, required this.highlights, required this.score});
  final NoteMeta note;

  /// Plain text; never HTML.
  final String snippet;

  /// [start, end) offsets into [snippet].
  final List<(int, int)> highlights;
  final double score;

  factory SearchHit.fromJson(Map<String, dynamic> j) => SearchHit(
        note: NoteMeta.fromJson(j['note'] as Map<String, dynamic>),
        snippet: j['snippet'] as String,
        highlights: [
          for (final h in (j['highlights'] as List).cast<List>())
            ((h[0] as num).toInt(), (h[1] as num).toInt()),
        ],
        score: (j['score'] as num).toDouble(),
      );
}

/* ── M7 sharing ── */
class Member {
  const Member({
    required this.memberKey,
    this.userId,
    required this.email,
    this.name,
    required this.role,
    required this.status,
  });

  /// userId for active members, `invite:<email>` for pending invites.
  final String memberKey;
  final String? userId;
  final String email;
  final String? name;
  final Role role;

  /// 'active' | 'invited'
  final String status;

  factory Member.fromJson(Map<String, dynamic> j) => Member(
        memberKey: j['memberKey'] as String,
        userId: j['userId'] as String?,
        email: j['email'] as String,
        name: j['name'] as String?,
        role: Role.parse(j['role'] as String),
        status: j['status'] as String,
      );
}

/* ── M9 power features ── */

/// Who trashed an item, when, and when it is purged for good (30 days later).
class TrashInfo {
  const TrashInfo({required this.deletedAt, required this.deletedBy, required this.expiresAt});
  final String deletedAt;
  final String deletedBy;
  final String expiresAt;

  factory TrashInfo.fromJson(Map<String, dynamic> j) => TrashInfo(
        deletedAt: j['deletedAt'] as String? ?? '',
        deletedBy: j['deletedBy'] as String? ?? '',
        expiresAt: j['expiresAt'] as String? ?? '',
      );
}

class TrashedNote {
  const TrashedNote(this.note, this.trash);
  final NoteMeta note;
  final TrashInfo trash;

  factory TrashedNote.fromJson(Map<String, dynamic> j) => TrashedNote(NoteMeta.fromJson(j), TrashInfo.fromJson(j));
}

class TrashedFile {
  const TrashedFile(this.file, this.trash);
  final FileMeta file;
  final TrashInfo trash;

  factory TrashedFile.fromJson(Map<String, dynamic> j) => TrashedFile(FileMeta.fromJson(j), TrashInfo.fromJson(j));
}

class Trash {
  const Trash({required this.notes, required this.files});
  final List<TrashedNote> notes;
  final List<TrashedFile> files;

  bool get isEmpty => notes.isEmpty && files.isEmpty;

  factory Trash.fromJson(Map<String, dynamic> j) => Trash(
        notes: [for (final n in j['notes'] as List? ?? const []) TrashedNote.fromJson(n as Map<String, dynamic>)],
        files: [for (final f in j['files'] as List? ?? const []) TrashedFile.fromJson(f as Map<String, dynamic>)],
      );
}

enum TaskStatus { open, done, all }

class VaultTask {
  const VaultTask({
    required this.noteId,
    required this.path,
    required this.title,
    required this.line,
    required this.text,
    required this.done,
  });
  final String noteId;
  final String path;
  final String title;

  /// 1-based line in the note body.
  final int line;
  final String text;
  final bool done;

  factory VaultTask.fromJson(Map<String, dynamic> j) => VaultTask(
        noteId: j['noteId'] as String,
        path: j['path'] as String,
        title: j['title'] as String? ?? '',
        line: (j['line'] as num).toInt(),
        text: j['text'] as String? ?? '',
        done: j['done'] as bool? ?? false,
      );

  VaultTask withDone(bool done) =>
      VaultTask(noteId: noteId, path: path, title: title, line: line, text: text, done: done);
}

const maxPins = 50;

class PublishRes {
  const PublishRes({required this.token, required this.url});
  final String token;

  /// `https://<domain>/p/<token>`
  final String url;

  factory PublishRes.fromJson(Map<String, dynamic> j) =>
      PublishRes(token: j['token'] as String, url: j['url'] as String);
}

const maxImportBytes = 500 * 1024 * 1024;

enum JobStatus {
  queued,
  running,
  done,
  failed;

  static JobStatus parse(String s) => JobStatus.values.firstWhere((v) => v.name == s, orElse: () => JobStatus.queued);
  bool get finished => this == done || this == failed;
}

class JobStats {
  const JobStats({required this.notes, required this.files, required this.skipped, required this.renamed});
  final int notes;
  final int files;
  final int skipped;
  final int renamed;

  factory JobStats.fromJson(Map<String, dynamic> j) => JobStats(
        notes: (j['notes'] as num? ?? 0).toInt(),
        files: (j['files'] as num? ?? 0).toInt(),
        skipped: (j['skipped'] as num? ?? 0).toInt(),
        renamed: (j['renamed'] as num? ?? 0).toInt(),
      );
}

class Job {
  const Job({
    required this.id,
    required this.kind,
    required this.status,
    required this.createdAt,
    this.url,
    this.error,
    this.stats,
    this.from,
    this.to,
  });
  final String id;

  /// 'export' | 'import' | 'move' (M12)
  final String kind;

  /// Folder move (M12): the folder moved and where it went (normalized).
  final String? from;
  final String? to;
  final JobStatus status;
  final String createdAt;

  /// Export: presigned download URL once done (expires with the zip).
  final String? url;
  final String? error;
  final JobStats? stats;

  factory Job.fromJson(Map<String, dynamic> j) => Job(
        id: j['id'] as String,
        kind: j['kind'] as String? ?? '',
        status: JobStatus.parse(j['status'] as String? ?? 'queued'),
        createdAt: j['createdAt'] as String? ?? '',
        url: j['url'] as String?,
        error: j['error'] as String?,
        stats: j['stats'] == null ? null : JobStats.fromJson(j['stats'] as Map<String, dynamic>),
        from: j['from'] as String?,
        to: j['to'] as String?,
      );
}

/* ── M10 offline-first and live sync ── */

/// MAX_BATCH_NOTES: ids per notes-batch request.
const maxBatchNotes = 100;

/// Outcome of GET tree with If-None-Match.
sealed class TreeFetch {
  const TreeFetch();
}

/// 200: the tree, and its ETag (quoted, as sent; null if the server sent none).
class TreeChanged extends TreeFetch {
  const TreeChanged(this.tree, this.etag);
  final Tree tree;
  final String? etag;
}

/// 304: the tree still matches the ETag sent.
class TreeNotModified extends TreeFetch {
  const TreeNotModified();
}

/// NotesBatchRes: current notes, ids that are gone, and ids to ask for again.
class NotesBatchRes {
  const NotesBatchRes({required this.notes, required this.missing, required this.deferred});
  final List<Note> notes;
  final List<String> missing;
  final List<String> deferred;

  factory NotesBatchRes.fromJson(Map<String, dynamic> j) => NotesBatchRes(
        notes: [for (final n in j['notes'] as List? ?? const []) Note.fromJson(n as Map<String, dynamic>)],
        missing: [for (final id in j['missing'] as List? ?? const []) id as String],
        deferred: [for (final id in j['deferred'] as List? ?? const []) id as String],
      );
}
