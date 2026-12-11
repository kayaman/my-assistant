// The local copy of each vault for offline-first reads and writes (M10). Files under the
// app support dir:
//   offline/me.json                       the last /me (to start the app offline)
//   offline/<userId>/<vaultId>/tree.json  the server tree, its ETag, and which note
//                                         versions are held locally
//   offline/<userId>/<vaultId>/notes/<id>.json   one note (server copy) each
//   offline/<userId>/<vaultId>/outbox.json       offline writes waiting for the server
//   offline/<userId>/<vaultId>/offline_folders.json  M11b: folders whose attachments
//                                         this device keeps
//   offline/<userId>/<vaultId>/files/<fileId>    M11b: one attachment kept offline
// Every write is atomic (temp file + rename) and 0600 (the root dir 0700) on Linux/macOS,
// like the session file; operations on one vault run one at a time. A user's copies are
// wiped when they sign out themselves and on account deletion; a session that merely
// expired keeps them (the outbox is the only copy of unsent edits), and only that same
// user ever reads them again. Starting signed out drops everything without unsent edits.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../api/models.dart';
import 'outbox.dart';

/// The server tree as last seen, its ETag, and the versions of the note bodies held.
class LocalTree {
  const LocalTree({required this.tree, required this.etag, required this.have});
  final Tree tree;
  final String? etag;

  /// noteId -> version of the body stored under notes/.
  final Map<String, int> have;

  Map<String, dynamic> toJson() => {'tree': tree.toJson(), 'etag': etag, 'have': have};

  static LocalTree? fromJson(Object? j) {
    if (j is! Map<String, dynamic>) return null;
    try {
      return LocalTree(
        tree: Tree.fromJson(j['tree'] as Map<String, dynamic>),
        etag: j['etag'] as String?,
        have: {
          for (final e in (j['have'] as Map<String, dynamic>? ?? const {}).entries) e.key: (e.value as num).toInt(),
        },
      );
    } catch (_) {
      return null;
    }
  }
}

/// One vault's local copy, for one user.
abstract interface class VaultStore {
  Future<LocalTree?> readTree();
  Future<void> writeTree(LocalTree tree);
  Future<Note?> readNote(String id);
  Future<void> writeNotes(List<Note> notes);

  /// Writes those of [notes] whose version is newer than the copy stored (or not held),
  /// as one step of the vault's queue, and returns them: a slow fetch never rolls back a
  /// version written meanwhile.
  Future<List<Note>> writeNewerNotes(List<Note> notes);
  Future<void> deleteNotes(List<String> ids);
  Future<List<OutboxEntry>> readOutbox();
  Future<void> writeOutbox(List<OutboxEntry> entries);

  /// Read-modify-write of the outbox as one step of the vault's queue: [change] gets the
  /// stored entries (a copy it may edit) and returns the new list, or null for no change.
  /// Resolves to the outbox as stored afterwards. The stored outbox is the truth: an
  /// engine's copy may be stale, so every change goes through here.
  Future<List<OutboxEntry>> updateOutbox(List<OutboxEntry>? Function(List<OutboxEntry> current) change);

  /* ── M11b: attachments kept on this device ── */

  /// The folders ('' = the whole vault) whose attachments this device keeps offline.
  Future<Set<String>> readOfflineFolders();
  Future<void> writeOfflineFolders(Set<String> folders);

  /// fileId -> local path, for every attachment held.
  Future<Map<String, String>> heldFiles();

  /// Streams [bytes] into the attachment's local file (a temp file renamed when complete,
  /// 0600) and returns its path. Nothing is kept when the stream fails (rethrown) or the
  /// store is wiped meanwhile (null).
  Future<String?> writeFile(String fileId, Stream<List<int>> bytes);
  Future<void> deleteFiles(Iterable<String> ids);
}

/// All local copies on this device.
abstract interface class OfflineStorage {
  VaultStore vault(String userId, String vaultId);
  Future<Me?> readMe();
  Future<void> writeMe(Me me);

  /// Delete everything. Stores handed out before keep working as no-ops (an engine that
  /// is still shutting down must not write anything back).
  Future<void> wipe();

  /// Delete one user's copies (and the cached /me when it is theirs); their stores handed
  /// out before become no-ops. Other users' copies stay.
  Future<void> wipeUser(String userId);

  /// Nobody is signed in: delete every user's copies except those with unsent edits, and
  /// the cached /me.
  Future<void> prune();

  /// vaultId -> outbox entries waiting, for the vaults of [userId] that have any.
  Future<Map<String, int>> pendingByVault(String userId);
}

/* ── in memory (tests) ── */

class MemoryOfflineStorage implements OfflineStorage {
  final _vaults = <(String, String), _MemoryVault>{};
  Me? _me;
  int wipes = 0;

  @override
  VaultStore vault(String userId, String vaultId) => _vaults.putIfAbsent((userId, vaultId), _MemoryVault.new);

  @override
  Future<Me?> readMe() async => _me;

  @override
  Future<void> writeMe(Me me) async => _me = me;

  void _drop(bool Function(String userId) which) {
    _vaults.removeWhere((k, v) {
      if (!which(k.$1)) return false;
      v.closed = true;
      return true;
    });
  }

  @override
  Future<void> wipe() async {
    wipes++;
    _drop((_) => true);
    _me = null;
  }

  @override
  Future<void> wipeUser(String userId) async {
    _drop((u) => u == userId);
    if (_me?.userId == userId) _me = null;
  }

  @override
  Future<void> prune() async {
    final keep = {for (final e in _vaults.entries) if (e.value._outbox.isNotEmpty) e.key.$1};
    _drop((u) => !keep.contains(u));
    _me = null;
  }

  @override
  Future<Map<String, int>> pendingByVault(String userId) async => {
        for (final e in _vaults.entries)
          if (e.key.$1 == userId && e.value._outbox.isNotEmpty) e.key.$2: e.value._outbox.length,
      };
}

class _MemoryVault implements VaultStore {
  bool closed = false;
  LocalTree? _tree;
  final _notes = <String, Note>{};
  List<OutboxEntry> _outbox = const [];

  bool get _live => !closed;

  @override
  Future<LocalTree?> readTree() async => _live ? _tree : null;

  @override
  Future<void> writeTree(LocalTree tree) async {
    if (_live) _tree = tree;
  }

  @override
  Future<Note?> readNote(String id) async => _live ? _notes[id] : null;

  @override
  Future<void> writeNotes(List<Note> notes) async {
    if (!_live) return;
    for (final n in notes) {
      _notes[n.id] = n;
    }
  }

  @override
  Future<List<Note>> writeNewerNotes(List<Note> notes) async {
    if (!_live) return const [];
    final newer = [for (final n in notes) if ((_notes[n.id]?.version ?? -1) < n.version) n];
    for (final n in newer) {
      _notes[n.id] = n;
    }
    return newer;
  }

  @override
  Future<void> deleteNotes(List<String> ids) async {
    if (_live) ids.forEach(_notes.remove);
  }

  @override
  Future<List<OutboxEntry>> readOutbox() async => _live ? _outbox : const [];

  @override
  Future<void> writeOutbox(List<OutboxEntry> entries) async {
    if (_live) _outbox = List.unmodifiable(entries);
  }

  @override
  Future<List<OutboxEntry>> updateOutbox(List<OutboxEntry>? Function(List<OutboxEntry> current) change) async {
    if (!_live) return const [];
    final next = change([..._outbox]);
    if (next != null) _outbox = List.unmodifiable(next);
    return _outbox;
  }

  Set<String> _folders = const {};

  /// fileId -> bytes held.
  final files = <String, List<int>>{};

  @override
  Future<Set<String>> readOfflineFolders() async => _live ? {..._folders} : <String>{};

  @override
  Future<void> writeOfflineFolders(Set<String> folders) async {
    if (_live) _folders = {...folders};
  }

  @override
  Future<Map<String, String>> heldFiles() async => _live ? {for (final id in files.keys) id: 'memory/$id'} : {};

  @override
  Future<String?> writeFile(String fileId, Stream<List<int>> bytes) async {
    final all = <int>[];
    await for (final c in bytes) {
      all.addAll(c);
    }
    if (!_live) return null;
    files[fileId] = all;
    return 'memory/$fileId';
  }

  @override
  Future<void> deleteFiles(Iterable<String> ids) async {
    if (_live) ids.forEach(files.remove);
  }
}

/* ── files ── */

/// A path segment from any id: '/', '\', '.', ':' and the like are %-escaped, so no id can
/// leave its directory or collide with the temp files.
String _segment(String id) => Uri.encodeComponent(id).replaceAll('.', '%2E').replaceAll('*', '%2A');

final _posix = Platform.isLinux || Platform.isMacOS;

Future<void> _chmod(String mode, List<String> paths) async {
  if (!_posix || paths.isEmpty) return;
  final r = await Process.run('chmod', [mode, ...paths]);
  if (r.exitCode != 0) throw FileSystemException('chmod $mode failed: ${r.stderr}', paths.first);
}

/// Atomic, 0600: fresh temp files (restricted before anything is written) replace the
/// targets by rename. One chmod for the whole batch.
Future<void> _writeAll(Map<File, String> contents) async {
  if (contents.isEmpty) return;
  final tmps = <File, File>{};
  try {
    for (final f in contents.keys) {
      await f.parent.create(recursive: true);
      final tmp = File('${f.path}.tmp');
      // A leftover from a crash may have any mode: never reuse it.
      if (await tmp.exists()) await tmp.delete();
      await tmp.create(exclusive: true);
      tmps[f] = tmp;
    }
    await _chmod('600', [for (final t in tmps.values) t.path]);
    for (final MapEntry(key: f, value: tmp) in tmps.entries) {
      await tmp.writeAsString(contents[f]!, flush: true);
      await tmp.rename(f.path);
    }
  } catch (_) {
    for (final t in tmps.values) {
      if (await t.exists()) await t.delete();
    }
    rethrow;
  }
}

Future<Object?> _readJson(File f) async {
  try {
    if (!await f.exists()) return null;
    return jsonDecode(await f.readAsString());
  } catch (_) {
    return null;
  }
}

class FileOfflineStorage implements OfflineStorage {
  FileOfflineStorage(this._dir);

  /// Usually path_provider's getApplicationSupportDirectory.
  final Future<Directory> Function() _dir;

  int _generation = 0;
  final _open = <String, _FileVault>{};

  /// Root-level operations (me.json, wipe) run one at a time.
  Future<void> _queue = Future.value();

  Future<T> _serial<T>(Future<T> Function() op) {
    final next = _queue.then((_) => op());
    _queue = next.then((_) {}, onError: (Object _) {});
    return next;
  }

  Future<Directory> _root() async => Directory('${(await _dir()).path}${Platform.pathSeparator}offline');

  /// Creates the root (0700) on first use.
  Future<Directory> _ensureRoot() async {
    final root = await _root();
    if (!await root.exists()) {
      await root.create(recursive: true);
      await _chmod('700', [root.path]);
    }
    return root;
  }

  @override
  VaultStore vault(String userId, String vaultId) {
    final key = '${_segment(userId)}/${_segment(vaultId)}';
    final open = _open[key];
    if (open != null && !open.closed) return open;
    return _open[key] = _FileVault(this, key);
  }

  Future<File> _meFile() async => File('${(await _root()).path}${Platform.pathSeparator}me.json');

  Future<Me?> _readMe() async {
    final j = await _readJson(await _meFile());
    if (j is! Map<String, dynamic>) return null;
    try {
      return Me.fromJson(j);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<Me?> readMe() => _serial(_readMe);

  @override
  Future<void> writeMe(Me me) {
    final gen = _generation;
    return _serial(() async {
      if (gen != _generation) return;
      await _ensureRoot();
      await _writeAll({await _meFile(): jsonEncode(me.toJson())});
    });
  }

  /// Closes the open stores of the users [which] picks (by path segment); resolves once
  /// their running writes are done, so nothing lands after a delete.
  Future<void> _close(bool Function(String userSegment) which) async {
    final closing = [
      for (final MapEntry(:key, :value) in _open.entries)
        if (which(key.substring(0, key.indexOf('/')))) value,
    ];
    for (final v in closing) {
      v.closed = true;
      _open.remove(v._key);
    }
    for (final v in closing) {
      await v._queue;
    }
  }

  @override
  Future<void> wipe() {
    _generation++;
    final closed = _close((_) => true);
    return _serial(() async {
      await closed;
      final root = await _root();
      if (await root.exists()) await root.delete(recursive: true);
    });
  }

  @override
  Future<void> wipeUser(String userId) {
    _generation++;
    final seg = _segment(userId);
    final closed = _close((u) => u == seg);
    return _serial(() async {
      await closed;
      final dir = Directory('${(await _root()).path}${Platform.pathSeparator}$seg');
      if (await dir.exists()) await dir.delete(recursive: true);
      if ((await _readMe())?.userId == userId) {
        final f = await _meFile();
        if (await f.exists()) await f.delete();
      }
    });
  }

  @override
  Future<void> prune() {
    _generation++;
    return _serial(() async {
      final root = await _root();
      if (!await root.exists()) return;
      final me = await _meFile();
      if (await me.exists()) await me.delete();
      await for (final user in root.list()) {
        if (user is! Directory) continue;
        if (await _hasOutbox(user)) continue;
        final seg = user.path.substring(user.path.lastIndexOf(Platform.pathSeparator) + 1);
        await _close((u) => u == seg);
        await user.delete(recursive: true);
      }
    });
  }

  static Future<bool> _hasOutbox(Directory user) async {
    await for (final vault in user.list()) {
      if (vault is! Directory) continue;
      final j = await _readJson(File('${vault.path}${Platform.pathSeparator}outbox.json'));
      if (j is List && j.isNotEmpty) return true;
    }
    return false;
  }

  @override
  Future<Map<String, int>> pendingByVault(String userId) async {
    final dir = Directory('${(await _root()).path}${Platform.pathSeparator}${_segment(userId)}');
    if (!await dir.exists()) return const {};
    final out = <String, int>{};
    await for (final v in dir.list()) {
      if (v is! Directory) continue;
      final vaultId = Uri.decodeComponent(v.path.substring(v.path.lastIndexOf(Platform.pathSeparator) + 1));
      final n = (await vault(userId, vaultId).readOutbox()).length;
      if (n > 0) out[vaultId] = n;
    }
    return out;
  }
}

class _FileVault implements VaultStore {
  _FileVault(this._owner, this._key);
  final FileOfflineStorage _owner;
  final String _key;
  bool closed = false;
  Future<void> _queue = Future.value();

  bool get _live => !closed;

  /// Runs [op] after everything queued before it; a wiped store does nothing ([orElse]).
  Future<T> _serial<T>(Future<T> Function() op, T orElse) {
    final next = _queue.then<T>((_) => _live ? op() : Future<T>.value(orElse));
    _queue = next.then((_) {}, onError: (Object _) {});
    return next;
  }

  Future<String> _path(String rel) async =>
      '${(await _owner._root()).path}/$_key/$rel'.replaceAll('/', Platform.pathSeparator);

  Future<File> _noteFile(String id) async => File(await _path('notes/${_segment(id)}.json'));

  @override
  Future<LocalTree?> readTree() =>
      _serial(() async => LocalTree.fromJson(await _readJson(File(await _path('tree.json')))), null);

  @override
  Future<void> writeTree(LocalTree tree) => _serial(() async {
        await _owner._ensureRoot();
        await _writeAll({File(await _path('tree.json')): jsonEncode(tree.toJson())});
      }, null);

  @override
  Future<Note?> readNote(String id) => _serial(() => _readNote(id), null);

  Future<Note?> _readNote(String id) async {
    final j = await _readJson(await _noteFile(id));
    if (j is! Map<String, dynamic>) return null;
    try {
      return Note.fromJson(j);
    } catch (_) {
      return null;
    }
  }

  Future<void> _writeNotes(List<Note> notes) async {
    if (notes.isEmpty) return;
    await _owner._ensureRoot();
    await _writeAll({for (final n in notes) await _noteFile(n.id): jsonEncode(n.toJson())});
  }

  @override
  Future<void> writeNotes(List<Note> notes) => _serial(() => _writeNotes(notes), null);

  @override
  Future<List<Note>> writeNewerNotes(List<Note> notes) => _serial(() async {
        final newer = [
          for (final n in notes)
            if (((await _readNote(n.id))?.version ?? -1) < n.version) n,
        ];
        await _writeNotes(newer);
        return newer;
      }, const <Note>[]);

  @override
  Future<void> deleteNotes(List<String> ids) => _serial(() async {
        for (final id in ids) {
          final f = await _noteFile(id);
          if (await f.exists()) await f.delete();
        }
      }, null);

  @override
  Future<List<OutboxEntry>> readOutbox() => _serial(_readOutbox, const <OutboxEntry>[]);

  Future<List<OutboxEntry>> _readOutbox() async {
    final j = await _readJson(File(await _path('outbox.json')));
    if (j is! List) return const <OutboxEntry>[];
    return [for (final e in j) ?OutboxEntry.fromJson(e)];
  }

  Future<void> _writeOutbox(List<OutboxEntry> entries) async {
    await _owner._ensureRoot();
    await _writeAll({File(await _path('outbox.json')): jsonEncode([for (final e in entries) e.toJson()])});
  }

  @override
  Future<void> writeOutbox(List<OutboxEntry> entries) => _serial(() => _writeOutbox(entries), null);

  @override
  Future<List<OutboxEntry>> updateOutbox(List<OutboxEntry>? Function(List<OutboxEntry> current) change) =>
      _serial(() async {
        final current = await _readOutbox();
        final next = change([...current]);
        if (next == null) return current;
        await _writeOutbox(next);
        return List<OutboxEntry>.unmodifiable(next);
      }, const <OutboxEntry>[]);

  /* ── M11b attachments: offline_folders.json and files/<id> ── */

  @override
  Future<Set<String>> readOfflineFolders() => _serial(() async {
        final j = await _readJson(File(await _path('offline_folders.json')));
        return j is List ? {for (final f in j) if (f is String) f} : <String>{};
      }, <String>{});

  @override
  Future<void> writeOfflineFolders(Set<String> folders) => _serial(() async {
        await _owner._ensureRoot();
        await _writeAll({File(await _path('offline_folders.json')): jsonEncode([...folders]..sort())});
      }, null);

  static const _partial = '.part';

  /// Attachments being written now (their temp files are not leftovers).
  final _writing = <String>{};

  @override
  Future<Map<String, String>> heldFiles() => _serial(() async {
        final dir = Directory(await _path('files'));
        if (!await dir.exists()) return <String, String>{};
        final out = <String, String>{};
        await for (final f in dir.list()) {
          if (f is! File) continue;
          final name = f.path.substring(f.path.lastIndexOf(Platform.pathSeparator) + 1);
          if (name.endsWith(_partial)) {
            // Left by a download that never finished (the app was killed).
            final id = Uri.decodeComponent(name.substring(0, name.length - _partial.length));
            if (!_writing.contains(id)) await f.delete();
            continue;
          }
          out[Uri.decodeComponent(name)] = f.path;
        }
        return out;
      }, <String, String>{});

  @override
  Future<String?> writeFile(String fileId, Stream<List<int>> bytes) async {
    if (!_live || !_writing.add(fileId)) return _discard(bytes);
    File? tmp;
    try {
      // The download runs outside the vault's queue (it may take minutes); only the rename
      // goes through it, so a wipe meanwhile keeps nothing.
      await _owner._ensureRoot();
      final target = File(await _path('files/${_segment(fileId)}'));
      final part = tmp = File('${target.path}$_partial');
      if (!_live) return await _discard(bytes);
      await part.parent.create(recursive: true);
      if (await part.exists()) await part.delete();
      await part.create(exclusive: true);
      await _chmod('600', [part.path]);
      final out = await part.open(mode: FileMode.writeOnly);
      try {
        await for (final chunk in bytes) {
          await out.writeFrom(chunk);
        }
        await out.flush();
      } finally {
        await out.close();
      }
      final path = await _serial<String?>(() async {
        await part.rename(target.path);
        return target.path;
      }, null);
      return path;
    } finally {
      _writing.remove(fileId);
      final t = tmp;
      if (t != null) {
        try {
          if (await t.exists()) await t.delete();
        } catch (_) {
          // the directory is gone (wiped): nothing left to clean
        }
      }
    }
  }

  /// Gives up on a download that will not be kept: cancelling the stream releases whoever
  /// produces it (an HTTP response, a controller waiting on close), which never listening
  /// would leave hanging.
  Future<String?> _discard(Stream<List<int>> bytes) async {
    await bytes.listen(null).cancel();
    return null;
  }

  @override
  Future<void> deleteFiles(Iterable<String> ids) {
    final list = [...ids];
    return _serial(() async {
      for (final id in list) {
        final f = File(await _path('files/${_segment(id)}'));
        if (await f.exists()) await f.delete();
      }
    }, null);
  }
}
