// Dart mirror of the HTTP contract in packages/core/src/api.ts. That file is binding:
// field names and semantics here must follow it. JSON in, immutable values out.

enum Role {
  viewer,
  editor,
  owner;

  static Role parse(String s) => Role.values.firstWhere((r) => r.name == s);

  /// Mirrors roleAtLeast() in packages/core/src/roles.ts.
  bool atLeast(Role need) => index >= need.index;
}

class VaultSummary {
  const VaultSummary({required this.id, required this.name, required this.role});
  final String id;
  final String name;
  final Role role;

  factory VaultSummary.fromJson(Map<String, dynamic> j) => VaultSummary(
        id: j['id'] as String,
        name: j['name'] as String,
        role: Role.parse(j['role'] as String),
      );
}

class Me {
  const Me({required this.userId, required this.email, required this.name, required this.vaults});
  final String userId;
  final String email;
  final String name;
  final List<VaultSummary> vaults;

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

  factory NoteMeta.fromJson(Map<String, dynamic> j) => NoteMeta(
        id: j['id'] as String,
        path: j['path'] as String,
        title: j['title'] as String,
        tags: [for (final t in (j['tags'] as List? ?? const [])) t as String],
        version: (j['version'] as num).toInt(),
        updatedAt: j['updatedAt'] as String? ?? '',
        updatedBy: j['updatedBy'] as String? ?? '',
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
    required this.body,
  });
  final String body;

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
      body: j['body'] as String? ?? '',
    );
  }

  Note withVersion(int v) => Note(
        id: id, path: path, title: title, tags: tags, version: v,
        updatedAt: updatedAt, updatedBy: updatedBy, body: body,
      );
}

class Tree {
  const Tree({required this.folders, required this.notes});
  final List<String> folders;
  final List<NoteMeta> notes;

  factory Tree.fromJson(Map<String, dynamic> j) => Tree(
        folders: [for (final f in j['folders'] as List) f as String],
        notes: [for (final n in j['notes'] as List) NoteMeta.fromJson(n as Map<String, dynamic>)],
      );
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
const maxFileBytes = 100 * 1024 * 1024;

class FileMeta {
  const FileMeta({
    required this.id,
    required this.name,
    required this.size,
    required this.contentType,
    required this.status,
    required this.createdAt,
    required this.createdBy,
  });
  final String id;

  /// Unique per vault (case-insensitive), no '/'.
  final String name;
  final int size;
  final String contentType;

  /// 'pending' | 'ready'
  final String status;
  final String createdAt;
  final String createdBy;

  bool get ready => status == 'ready';

  factory FileMeta.fromJson(Map<String, dynamic> j) => FileMeta(
        id: j['id'] as String,
        name: j['name'] as String,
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
}

class CreateFileRes {
  const CreateFileRes({required this.file, required this.upload});
  final FileMeta file;
  final UploadTarget upload;

  factory CreateFileRes.fromJson(Map<String, dynamic> j) {
    final u = j['upload'] as Map<String, dynamic>;
    return CreateFileRes(
      file: FileMeta.fromJson(j['file'] as Map<String, dynamic>),
      upload: UploadTarget(
        url: u['url'] as String,
        fields: (u['fields'] as Map).map((k, v) => MapEntry(k as String, v as String)),
      ),
    );
  }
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
