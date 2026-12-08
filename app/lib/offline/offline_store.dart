// The local copy of each vault for offline-first reads and writes (M10). Files under the
// app support dir:
//   offline/me.json                       the last /me (to start the app offline)
//   offline/<userId>/<vaultId>/tree.json  the server tree, its ETag, and which note
//                                         versions are held locally
//   offline/<userId>/<vaultId>/notes/<id>.json   one note (server copy) each
//   offline/<userId>/<vaultId>/outbox.json       offline writes waiting for the server
// Every write is atomic (temp file + rename) and 0600 (the root dir 0700) on Linux/macOS,
// like the session file; operations on one vault run one at a time. Everything is wiped on
// sign-out and on account deletion.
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
  Future<void> deleteNotes(List<String> ids);
  Future<List<OutboxEntry>> readOutbox();
  Future<void> writeOutbox(List<OutboxEntry> entries);
}

/// All local copies on this device.
abstract interface class OfflineStorage {
  VaultStore vault(String userId, String vaultId);
  Future<Me?> readMe();
  Future<void> writeMe(Me me);

  /// Delete everything. Stores handed out before keep working as no-ops (an engine that
  /// is still shutting down must not write anything back).
  Future<void> wipe();
}

/* ── in memory (tests) ── */

class MemoryOfflineStorage implements OfflineStorage {
  final _vaults = <String, _MemoryVault>{};
  Me? _me;
  int _generation = 0;
  int wipes = 0;

  @override
  VaultStore vault(String userId, String vaultId) =>
      _vaults.putIfAbsent('$userId/$vaultId', () => _MemoryVault(this, _generation));

  @override
  Future<Me?> readMe() async => _me;

  @override
  Future<void> writeMe(Me me) async => _me = me;

  @override
  Future<void> wipe() async {
    wipes++;
    _generation++;
    _vaults.clear();
    _me = null;
  }
}

class _MemoryVault implements VaultStore {
  _MemoryVault(this._owner, this._generation);
  final MemoryOfflineStorage _owner;
  final int _generation;
  LocalTree? _tree;
  final _notes = <String, Note>{};
  List<OutboxEntry> _outbox = const [];

  bool get _live => _owner._generation == _generation;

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
  Future<void> deleteNotes(List<String> ids) async {
    if (_live) ids.forEach(_notes.remove);
  }

  @override
  Future<List<OutboxEntry>> readOutbox() async => _live ? _outbox : const [];

  @override
  Future<void> writeOutbox(List<OutboxEntry> entries) async {
    if (_live) _outbox = List.unmodifiable(entries);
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
    if (open != null && open.generation == _generation) return open;
    return _open[key] = _FileVault(this, key, _generation);
  }

  Future<File> _meFile() async => File('${(await _root()).path}${Platform.pathSeparator}me.json');

  @override
  Future<Me?> readMe() => _serial(() async {
        final j = await _readJson(await _meFile());
        if (j is! Map<String, dynamic>) return null;
        try {
          return Me.fromJson(j);
        } catch (_) {
          return null;
        }
      });

  @override
  Future<void> writeMe(Me me) {
    final gen = _generation;
    return _serial(() async {
      if (gen != _generation) return;
      await _ensureRoot();
      await _writeAll({await _meFile(): jsonEncode(me.toJson())});
    });
  }

  @override
  Future<void> wipe() {
    _generation++;
    final closing = _open.values.toList();
    _open.clear();
    return _serial(() async {
      // Let writes already running finish, so nothing lands after the delete.
      for (final v in closing) {
        await v._queue;
      }
      final root = await _root();
      if (await root.exists()) await root.delete(recursive: true);
    });
  }
}

class _FileVault implements VaultStore {
  _FileVault(this._owner, this._key, this.generation);
  final FileOfflineStorage _owner;
  final String _key;
  final int generation;
  Future<void> _queue = Future.value();

  bool get _live => _owner._generation == generation;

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
  Future<Note?> readNote(String id) => _serial(() async {
        final j = await _readJson(await _noteFile(id));
        if (j is! Map<String, dynamic>) return null;
        try {
          return Note.fromJson(j);
        } catch (_) {
          return null;
        }
      }, null);

  @override
  Future<void> writeNotes(List<Note> notes) => _serial(() async {
        if (notes.isEmpty) return;
        await _owner._ensureRoot();
        await _writeAll({for (final n in notes) await _noteFile(n.id): jsonEncode(n.toJson())});
      }, null);

  @override
  Future<void> deleteNotes(List<String> ids) => _serial(() async {
        for (final id in ids) {
          final f = await _noteFile(id);
          if (await f.exists()) await f.delete();
        }
      }, null);

  @override
  Future<List<OutboxEntry>> readOutbox() => _serial(() async {
        final j = await _readJson(File(await _path('outbox.json')));
        if (j is! List) return const <OutboxEntry>[];
        return [for (final e in j) ?OutboxEntry.fromJson(e)];
      }, const <OutboxEntry>[]);

  @override
  Future<void> writeOutbox(List<OutboxEntry> entries) => _serial(() async {
        await _owner._ensureRoot();
        await _writeAll({File(await _path('outbox.json')): jsonEncode([for (final e in entries) e.toJson()])});
      }, null);
}
