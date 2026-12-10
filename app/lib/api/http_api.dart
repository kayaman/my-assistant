// NotesApi over the real HTTP API. Port of web/src/api.ts: same error mapping, same
// version-conflict handling, same URL encoding (encodeURIComponent, never '+').
import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

import '../auth/auth.dart';
import 'api.dart';
import 'models.dart';

final _etag = RegExp(r'^(?:W/)?"(\d+)"$');

String _enc(String s) => Uri.encodeComponent(s);
String _ifMatch(int version) => '"$version"';

class HttpNotesApi implements NotesApi {
  HttpNotesApi(
    this.config,
    this.client,
    this.auth, {
    this.requestTimeout = const Duration(seconds: 30),
    this.uploadTimeout = const Duration(minutes: 10),
    this.importTimeout = const Duration(minutes: 60),
  }) : _base = config.apiBase.endsWith('/') ? config.apiBase.substring(0, config.apiBase.length - 1) : config.apiBase;

  final AppConfig config;
  final http.Client client;
  final AuthService auth;

  /// Limit for one API call, from sending the request to the last byte of the body.
  final Duration requestTimeout;

  /// Limit for the S3 upload POST (bodies up to [maxFileBytes]).
  final Duration uploadTimeout;

  /// Limit for the import zip's S3 POST (up to [maxImportBytes]).
  final Duration importTimeout;
  final String _base;

  /* ── transport ── */

  /// Sends an authenticated request. On 401 refreshes once and retries; a second 401 (or a
  /// rejected refresh token, or no session at all) throws [UnauthorizedException]. A 401
  /// { error: 'account_deleted' } is never refreshed: it signs out (with the notice) and
  /// throws [AccountDeletedException]. A refresh
  /// that cannot reach the token endpoint propagates its ordinary (retryable) error and
  /// leaves the session alone.
  Future<http.Response> _raw(String method, String path, {Object? body, Map<String, String> headers = const {}}) async {
    Future<http.Response> attempt() async {
      final token = await auth.accessToken();
      if (token == null) throw UnauthorizedException();
      final req = http.Request(method, Uri.parse('$_base$path'));
      req.headers.addAll(headers);
      req.headers['Authorization'] = 'Bearer $token';
      if (body != null) {
        req.headers['Content-Type'] = 'application/json';
        req.body = jsonEncode(body);
      }
      return _fetch(req, requestTimeout);
    }

    var res = await attempt();
    if (res.statusCode == 401) {
      // A deleted account is final: refreshing cannot help (and the Cognito user is gone).
      if (_accountDeleted(res)) return _onAccountDeleted();
      if (!await auth.refresh()) throw UnauthorizedException();
      res = await attempt();
      if (res.statusCode == 401) {
        if (_accountDeleted(res)) return _onAccountDeleted();
        // A freshly refreshed token is still refused: the session is unusable. Signing out
        // sends the AuthGate back to the sign-in screen; not the user's choice, so offline
        // edits are kept for when they sign in again.
        await auth.signOut(reason: SignOutReason.expired);
        throw UnauthorizedException();
      }
    }
    return res;
  }

  static bool _accountDeleted(http.Response res) {
    try {
      final body = jsonDecode(utf8.decode(res.bodyBytes));
      return body is Map && body['error'] == 'account_deleted';
    } catch (_) {
      return false;
    }
  }

  /// Signs out locally with the "account deleted" notice, then throws.
  Future<Never> _onAccountDeleted() async {
    await auth.signOut(accountDeleted: true);
    throw AccountDeletedException();
  }

  /// Sends [req] and reads the whole body within [limit]. A half-open connection would
  /// otherwise hang forever (autosave stuck on "Saving…"); the [TimeoutException] is an
  /// ordinary error, deliberately not an ApiException, so autosave and the providers'
  /// retry policy (lib/main.dart: ApiException < 500 is final) treat it as transient.
  Future<http.Response> _fetch(http.BaseRequest req, Duration limit) =>
      client.send(req).then(http.Response.fromStream).timeout(limit);

  /// [_raw], throwing the mapped exception on any non-2xx.
  Future<http.Response> _send(String method, String path, {Object? body}) async {
    final res = await _raw(method, path, body: body);
    if (!_ok(res)) throw _errorFor(res);
    return res;
  }

  Future<Map<String, dynamic>> _get(String path) async => _json(await _send('GET', path));
  Future<Map<String, dynamic>> _write(String method, String path, Object body) async =>
      _json(await _send(method, path, body: body));

  static bool _ok(http.Response r) => r.statusCode >= 200 && r.statusCode < 300;

  static Map<String, dynamic> _json(http.Response r) => jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;

  static ApiException _errorFor(http.Response res) {
    var code = (res.reasonPhrase?.isNotEmpty ?? false) ? res.reasonPhrase! : 'error';
    try {
      final body = jsonDecode(utf8.decode(res.bodyBytes));
      if (body is Map && body['error'] is String) code = body['error'] as String;
    } catch (_) {
      // non-JSON error body: keep the status text
    }
    return switch (res.statusCode) {
      403 => ForbiddenException(403, code),
      404 => NotFoundException(404, code),
      409 when code == 'path_taken' => PathTakenException(409, code),
      _ => ApiException(res.statusCode, code),
    };
  }

  /// The server's note from a stale-version 409, or null for any other response.
  static Note? _versionConflict(http.Response res) {
    if (res.statusCode != 409) return null;
    try {
      final body = _json(res);
      final current = body['current'];
      if (body['error'] == 'version_conflict' && current is Map<String, dynamic>) return Note.fromJson(current);
    } catch (_) {
      // not a ConflictRes
    }
    return null;
  }

  /// PUT/POST with If-Match; a version_conflict 409 is a result, not an exception.
  Future<WriteResult> _versioned(String method, String path, int version, Object body) async {
    final res = await _raw(method, path, body: body, headers: {'If-Match': _ifMatch(version)});
    if (_ok(res)) return Saved(NoteMeta.fromJson(_json(res)));
    final current = _versionConflict(res);
    if (current != null) return Conflict(current);
    throw _errorFor(res);
  }

  String _vault(String vaultId) => '/api/vaults/${_enc(vaultId)}';
  String _note(String vaultId, String noteId) => '${_vault(vaultId)}/notes/${_enc(noteId)}';

  /* ── vaults ── */

  @override
  Future<Me> me() async => Me.fromJson(await _get('/api/me'));

  @override
  Future<List<String>> deleteAccount(String confirm) async => [
        for (final id in (await _write('DELETE', '/api/me', {'confirm': confirm}))['deletedVaults'] as List)
          id as String,
      ];

  @override
  Future<VaultSummary> createVault(String name) async =>
      VaultSummary.fromJson(await _write('POST', '/api/vaults', {'name': name}));

  @override
  Future<VaultSummary> renameVault(String vaultId, String name) async =>
      VaultSummary.fromJson(await _write('PATCH', _vault(vaultId), {'name': name}));

  /* ── tree and notes ── */

  @override
  Future<Tree> tree(String vaultId) async => Tree.fromJson(await _get('${_vault(vaultId)}/tree'));

  @override
  Future<TreeFetch> treeSince(String vaultId, {String? ifNoneMatch}) async {
    final res = await _raw('GET', '${_vault(vaultId)}/tree',
        headers: ifNoneMatch == null ? const {} : {'If-None-Match': ifNoneMatch});
    if (res.statusCode == 304) return const TreeNotModified();
    if (!_ok(res)) throw _errorFor(res);
    return TreeChanged(Tree.fromJson(_json(res)), res.headers['etag']);
  }

  @override
  Future<NotesBatchRes> notesBatch(String vaultId, List<String> ids) async =>
      NotesBatchRes.fromJson(await _write('POST', '${_vault(vaultId)}/notes-batch', {'ids': ids}));

  @override
  Future<String> createFolder(String vaultId, String path) async =>
      (await _write('POST', '${_vault(vaultId)}/folders', {'path': path}))['path'] as String;

  @override
  Future<void> deleteFolder(String vaultId, String path) async {
    await _send('DELETE', '${_vault(vaultId)}/folders?path=${_enc(path)}');
  }

  @override
  Future<Note> createNote(String vaultId, String path, {String? body}) async =>
      Note.fromJson(await _write('POST', '${_vault(vaultId)}/notes', {'path': path, 'body': ?body}));

  @override
  Future<Note> getNote(String vaultId, String noteId) async {
    final res = await _send('GET', _note(vaultId, noteId));
    final note = Note.fromJson(_json(res));
    // The ETag is authoritative for If-Match; the body's version should agree.
    final m = _etag.firstMatch(res.headers['etag'] ?? '');
    return m == null ? note : note.withVersion(int.parse(m.group(1)!));
  }

  @override
  Future<WriteResult> saveNote(String vaultId, String noteId, int version, String body, {String? path}) =>
      _versioned('PUT', _note(vaultId, noteId), version, {'body': body, 'path': ?path});

  @override
  Future<WriteResult> deleteNote(String vaultId, String noteId, {int? version}) async {
    final res = await _raw('DELETE', _note(vaultId, noteId),
        headers: version == null ? const {} : {'If-Match': _ifMatch(version)});
    if (_ok(res)) return const Deleted();
    final current = _versionConflict(res);
    if (current != null) return Conflict(current);
    throw _errorFor(res);
  }

  @override
  Future<List<HistoryEntry>> history(String vaultId, String noteId) async => [
        for (final e in (await _get('${_note(vaultId, noteId)}/history'))['versions'] as List)
          HistoryEntry.fromJson(e as Map<String, dynamic>),
      ];

  @override
  Future<Note> historyVersion(String vaultId, String noteId, int version) async =>
      Note.fromJson(await _get('${_note(vaultId, noteId)}/history/$version'));

  @override
  Future<WriteResult> restore(String vaultId, String noteId, int currentVersion, int version) =>
      _versioned('POST', '${_note(vaultId, noteId)}/restore', currentVersion, {'version': version});

  @override
  Future<List<NoteMeta>> backlinks(String vaultId, String noteId) async => [
        for (final n in (await _get('${_note(vaultId, noteId)}/backlinks'))['notes'] as List)
          NoteMeta.fromJson(n as Map<String, dynamic>),
      ];

  @override
  Future<List<TagCount>> tags(String vaultId) async => [
        for (final t in (await _get('${_vault(vaultId)}/tags'))['tags'] as List)
          TagCount((t as Map)['tag'] as String, (t['count'] as num).toInt()),
      ];

  /* ── M5 files ── */

  @override
  Future<List<FileMeta>> listFiles(String vaultId) async => [
        for (final f in (await _get('${_vault(vaultId)}/files'))['files'] as List)
          FileMeta.fromJson(f as Map<String, dynamic>),
      ];

  @override
  Future<FileMeta> uploadFile(
    String vaultId,
    String name,
    String contentType,
    int size,
    Stream<List<int>> Function() read, {
    String folder = '',
  }) async {
    // Mirrors the S3 policy's content-length-range 1..maxFileBytes, so a doomed upload
    // never creates a pending file record.
    if (size < 1 || size > maxFileBytes) throw ApiException(413, 'too_large');
    final created = CreateFileRes.fromJson(await _write('POST', '${_vault(vaultId)}/files', {
      'name': name,
      'size': size,
      'contentType': contentType,
      if (folder.isNotEmpty) 'folder': folder,
    }));

    // Presigned POST straight to S3: no Authorization header (the policy authorizes it),
    // every policy field first, the file last (S3 ignores fields after it). Streamed.
    final form = http.MultipartRequest('POST', Uri.parse(created.upload.url))
      ..fields.addAll(created.upload.fields)
      ..files.add(http.MultipartFile('file', read(), size, filename: name, contentType: _mediaType(contentType)));
    final s3 = await _fetch(form, uploadTimeout);
    if (!_ok(s3)) throw ApiException(s3.statusCode, 'upload_failed');

    return FileMeta.fromJson(_json(await _send('POST', '${_vault(vaultId)}/files/${_enc(created.file.id)}/complete')));
  }

  @override
  Future<FileMeta> moveFile(String vaultId, String fileId, String folder) async =>
      FileMeta.fromJson(await _write('PATCH', '${_vault(vaultId)}/files/${_enc(fileId)}', {'folder': folder}));

  @override
  Future<Uri> fileUrl(String vaultId, String fileId, {bool download = false}) async {
    final res = await _get('${_vault(vaultId)}/files/${_enc(fileId)}/url${download ? '?download=1' : ''}');
    return Uri.parse(res['url'] as String);
  }

  @override
  Future<void> deleteFile(String vaultId, String fileId) async {
    await _send('DELETE', '${_vault(vaultId)}/files/${_enc(fileId)}');
  }

  /* ── M6 search ── */

  @override
  Future<List<SearchHit>> search(String vaultId, String q, {int? limit}) async {
    // encodeComponent, not queryParameters: a '+' for space is not decoded upstream.
    final l = limit == null ? '' : '&limit=$limit';
    final res = await _get('${_vault(vaultId)}/search?q=${_enc(q)}$l');
    return [for (final h in res['hits'] as List) SearchHit.fromJson(h as Map<String, dynamic>)];
  }

  /* ── M7 sharing ── */

  @override
  Future<List<Member>> members(String vaultId) async => [
        for (final m in (await _get('${_vault(vaultId)}/members'))['members'] as List)
          Member.fromJson(m as Map<String, dynamic>),
      ];

  @override
  Future<Member> invite(String vaultId, String email, Role role) async =>
      Member.fromJson(await _write('POST', '${_vault(vaultId)}/members', {'email': email, 'role': role.name}));

  @override
  Future<Member> changeRole(String vaultId, String memberKey, Role role) async =>
      Member.fromJson(await _write('PATCH', '${_vault(vaultId)}/members/${_enc(memberKey)}', {'role': role.name}));

  @override
  Future<void> removeMember(String vaultId, String memberKey) async {
    await _send('DELETE', '${_vault(vaultId)}/members/${_enc(memberKey)}');
  }

  /* ── M9 ── */

  @override
  Future<VaultSummary> updateVaultSettings(String vaultId, VaultSettings s) async =>
      VaultSummary.fromJson(await _write('PATCH', _vault(vaultId), {
        'settings': {
          'dailyFolder': s.dailyFolder,
          'dailyFormat': s.dailyFormat,
          // '' clears it (a Partial update cannot express "unset" by omission).
          'dailyTemplate': s.dailyTemplate ?? '',
          'templatesFolder': s.templatesFolder,
        },
      }));

  String _trash(String vaultId) => '${_vault(vaultId)}/trash';

  @override
  Future<Trash> trash(String vaultId) async => Trash.fromJson(await _get(_trash(vaultId)));

  @override
  Future<NoteMeta> restoreNote(String vaultId, String noteId) async =>
      NoteMeta.fromJson(_json(await _send('POST', '${_trash(vaultId)}/notes/${_enc(noteId)}/restore')));

  @override
  Future<FileMeta> restoreFile(String vaultId, String fileId) async =>
      FileMeta.fromJson(_json(await _send('POST', '${_trash(vaultId)}/files/${_enc(fileId)}/restore')));

  @override
  Future<void> purgeNote(String vaultId, String noteId) async {
    await _send('DELETE', '${_trash(vaultId)}/notes/${_enc(noteId)}');
  }

  @override
  Future<void> purgeFile(String vaultId, String fileId) async {
    await _send('DELETE', '${_trash(vaultId)}/files/${_enc(fileId)}');
  }

  @override
  Future<void> emptyTrash(String vaultId) async {
    await _send('DELETE', _trash(vaultId));
  }

  @override
  Future<List<VaultTask>> tasks(String vaultId, {TaskStatus status = TaskStatus.open}) async => [
        for (final t in (await _get('${_vault(vaultId)}/tasks?status=${status.name}'))['tasks'] as List)
          VaultTask.fromJson(t as Map<String, dynamic>),
      ];

  @override
  Future<List<String>> setPins(String vaultId, List<String> noteIds) async => [
        for (final id in (await _write('PUT', '${_vault(vaultId)}/pins', {'noteIds': noteIds}))['noteIds'] as List)
          id as String,
      ];

  @override
  Future<PublishRes> publish(String vaultId, String noteId) async =>
      PublishRes.fromJson(_json(await _send('POST', '${_note(vaultId, noteId)}/publish')));

  @override
  Future<void> unpublish(String vaultId, String noteId) async {
    await _send('DELETE', '${_note(vaultId, noteId)}/publish');
  }

  /// JobRes `{job}`; GET jobs/{id} answers the bare Job.
  static Job _job(Map<String, dynamic> j) => Job.fromJson((j['job'] as Map<String, dynamic>?) ?? j);

  @override
  Future<Job> startExport(String vaultId, {String? folder}) async {
    final path = '${_vault(vaultId)}/export';
    if (folder == null) return _job(_json(await _send('POST', path)));
    // Folder export: the export start request plus `folder` (packages/core/src/api.ts, added
    // alongside the backend's folder filter). The whole folder contract lives here.
    return _job(await _write('POST', path, {'folder': folder}));
  }

  @override
  Future<Job> job(String vaultId, String jobId) async => _job(await _get('${_vault(vaultId)}/jobs/${_enc(jobId)}'));

  @override
  Future<Job> moveFolder(String vaultId, String from, String to) async =>
      _job(await _write('POST', '${_vault(vaultId)}/folders/move', {'from': from, 'to': to}));

  @override
  Future<Job> startImport(String vaultId, int size, Stream<List<int>> Function() read) async {
    if (size < 1) throw ApiException(400, 'invalid_archive');
    if (size > maxImportBytes) throw ApiException(413, 'import_too_large');
    final res = await _write('POST', '${_vault(vaultId)}/import', {'size': size});
    final job = Job.fromJson(res['job'] as Map<String, dynamic>);
    final upload = UploadTarget.fromJson(res['upload'] as Map<String, dynamic>);
    // Same presigned-POST rules as uploadFile; streamed, since a zip may be 500 MB.
    final form = http.MultipartRequest('POST', Uri.parse(upload.url))
      ..fields.addAll(upload.fields)
      ..files.add(http.MultipartFile('file', read(), size,
          filename: 'import.zip', contentType: MediaType('application', 'zip')));
    final s3 = await _fetch(form, importTimeout);
    if (!_ok(s3)) throw ApiException(s3.statusCode, 'upload_failed');
    return _job(_json(await _send('POST', '${_vault(vaultId)}/import/${_enc(job.id)}/start')));
  }
}

MediaType? _mediaType(String contentType) {
  try {
    return MediaType.parse(contentType);
  } catch (_) {
    return MediaType('application', 'octet-stream');
  }
}
