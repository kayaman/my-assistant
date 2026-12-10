// The offline sync engine for one vault (M10; rules in the "M10" section of
// packages/core/src/api.ts). Pure Dart, independent of widgets, tested with fakeAsync.
//
// - Pull: GET tree with If-None-Match; every note whose version differs from the local copy
//   (or isn't held) is fetched through notes-batch (in chunks of maxBatchNotes, asking again
//   for `deferred`); local notes gone from the tree are dropped unless the outbox still has
//   them. Polls every [VaultSync.pollInterval] while active, at once on activation.
// - Push: offline writes go to the outbox (saves coalesced per note: first baseVersion,
//   last body; creates under a temp id; M11a moves, deletes and folders). Replayed before
//   each pull in phases (spec "Replay" of M11a): folders made, text, deletes, renames,
//   creates, folders removed. A text save is a PUT with If-Match baseVersion, and a 409
//   leaves the text waiting for the user (the conflict flow), never overwriting anything;
//   a create or move that meets path_taken retries as "<name> 2.md", "<name> 3.md"...
// - Online/offline comes from request failures (no connectivity plugin): a network error
//   means offline, and the engine retries with backoff (5 s doubling to a minute) until a
//   request gets through.
import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:http/http.dart' as http;

import '../api/api.dart';
import '../api/models.dart';
import '../core/paths.dart';
import '../core/tree.dart' show allFolders;
import 'attachment_sync.dart';
import 'offline_store.dart';
import 'outbox.dart';
import 'outbox_rules.dart';

/// The request never got an answer: no network, DNS, TLS, a dropped connection, a timeout.
bool isNetworkError(Object e) => e is IOException || e is TimeoutException || e is http.ClientException;

class SyncStatus {
  const SyncStatus({
    this.online = true,
    this.syncing = false,
    this.pending = 0,
    this.conflicts = 0,
    this.failed = 0,
    this.lastSynced,
    this.error,
    this.downloading = 0,
    this.moving,
  });

  /// M12: the folder this device is moving (its job is running), or null.
  final String? moving;

  /// M11b: attachments still downloading for offline use.
  final int downloading;

  /// False after a request failed for lack of network, until one gets through again.
  final bool online;

  /// A sync run (replay + pull) is in progress.
  final bool syncing;

  /// Outbox entries, including conflicts waiting for the user.
  final int pending;

  /// Of [pending], the conflicts waiting for the user (not replayed until resolved).
  final int conflicts;

  /// Of [pending], the entries the server refused for good (never replayed; the user
  /// copies or discards them).
  final int failed;
  final DateTime? lastSynced;

  /// The last non-network failure (server error, a refused replay), if any.
  final Object? error;
}

/// A save of a note whose earlier offline text the server refused for good: nothing joins
/// that text; the user copies or discards it first ([VaultSync.discardFailed]).
class NoteSyncFailed implements Exception {
  const NoteSyncFailed(this.failure);
  final SyncFailure failure;
  @override
  String toString() => 'NoteSyncFailed(${failure.status} ${failure.code})';
}

sealed class SyncEvent {
  const SyncEvent();
}

/// A newer server copy of a note held locally arrived (another device edited it).
class NoteChanged extends SyncEvent {
  const NoteChanged(this.note);
  final Note note;
}

/// A queued save reached the server: [meta] is the new version, [body] the text saved.
class NoteSaved extends SyncEvent {
  const NoteSaved(this.noteId, this.meta, this.body);
  final String noteId;
  final NoteMeta meta;
  final String body;
}

/// A queued save met a newer server version. The local text waits in the outbox until the
/// user resolves it (see [VaultSync.conflictFor]).
class NoteConflict extends SyncEvent {
  const NoteConflict(this.noteId, this.local, this.server);
  final String noteId;
  final String local;
  final Note server;
}

/// A note known under [oldId] (a temp id, or a note deleted on the server while edited
/// offline) now exists on the server as [note].
class NoteRemapped extends SyncEvent {
  const NoteRemapped(this.oldId, this.note);
  final String oldId;
  final Note note;
}

/// A note held locally is no longer in the vault.
class NoteGone extends SyncEvent {
  const NoteGone(this.noteId);
  final String noteId;
}

/// A replayed delete met a newer version made elsewhere: the note was kept, as [note].
class NoteKept extends SyncEvent {
  const NoteKept(this.note);
  final Note note;
}

/// A replayed rename or move went through: the note is now at [path] ([requested] unless
/// that was taken and a numbered name was used).
class NoteMoved extends SyncEvent {
  const NoteMoved(this.noteId, this.path, this.requested);
  final String noteId;
  final String path;
  final String requested;
}

/// Text saved offline for a note deleted on the server meanwhile was kept as a new note
/// (also reported as [NoteRemapped] for the editors).
class NoteRecreated extends SyncEvent {
  const NoteRecreated(this.oldId, this.note);
  final String oldId;
  final Note note;
}

const _retryBase = Duration(seconds: 5);
const _retryMax = Duration(minutes: 1);

/// The base path of a note whose path is not known (an entry written before M11a whose
/// note isn't held).
const recoveredPath = 'Recovered note.md';

/// How long a note made offline and then deleted can still be taken back (R11), in ms.
const undoGraceMs = 10000;

/// How many `<name> N.md` names a replayed create tries.
const _maxCreateAttempts = 50;

/// `<name> N.md` next to [path].
String numberedPath(String path, int n) {
  final dot = path.toLowerCase().endsWith('.md') ? path.length - 3 : path.length;
  return '${path.substring(0, dot)} $n${path.substring(dot)}';
}

class VaultSync {
  VaultSync({
    required this.api,
    required this.store,
    required this.vaultId,
    this.pollInterval = const Duration(seconds: 30),
    DateTime Function()? now,
    OpenDownload? openDownload,
  })  : _now = now ?? DateTime.now,
        attachments = AttachmentSync(api: api, store: store, vaultId: vaultId, openDownload: openDownload) {
    _attachmentStates = attachments.states.listen((_) => _emitStatus());
  }

  /// M11b: the attachments this device keeps offline (per folder).
  final AttachmentSync attachments;
  late final StreamSubscription<AttachmentState> _attachmentStates;

  final NotesApi api;
  final VaultStore store;
  final String vaultId;
  final Duration pollInterval;
  final DateTime Function() _now;

  final _statuses = StreamController<SyncStatus>.broadcast();
  final _events = StreamController<SyncEvent>.broadcast();
  final _trees = StreamController<Tree>.broadcast();

  LocalTree? _local;
  List<OutboxEntry> _outbox = [];

  /// temp id (or a re-created note's old id) -> the note the server made for it.
  final _created = <String, Note>{};

  Future<void>? _opened;
  Future<void>? _running;
  bool _again = false;
  Timer? _timer;
  bool _active = false;
  bool _stopped = false;
  bool _disposed = false;
  int _failures = 0;

  bool _online = true;
  bool _syncing = false;
  DateTime? _lastSynced;
  Object? _error;
  Object? _lastCycleError;
  final _random = Random();

  /// Notes whose replayed DELETE is on the way (too late for [undoTrash]).
  final _deleting = <String>{};
  int _tempSeq = 0;

  SyncStatus get status => SyncStatus(
        online: _online,
        syncing: _syncing,
        pending: _outbox.length,
        conflicts: _outbox.where((e) => e is SaveEntry && e.conflict != null && e.failure == null).length,
        failed: _outbox.where((e) => e.failure != null).length,
        lastSynced: _lastSynced,
        error: _error,
        downloading: attachments.state.downloading,
        moving: _movingFolder,
      );

  Stream<SyncStatus> get statuses => _statuses.stream;
  Stream<SyncEvent> get events => _events.stream;

  /// The local view of the tree changed (pull, create, rename seen in a save).
  Stream<Tree> get trees => _trees.stream;

  /// The local view: the server tree as last seen with the outbox on top (spec "Local
  /// view" of M11a): notes created offline added, renamed or moved ones at their new path,
  /// deleted ones hidden, folders made or removed offline added (with their ancestors) or
  /// removed. Changes the server refused for good are not applied, except creates (held
  /// only here). The held tree keeps the server's paths; polls replace it and the overlay
  /// applies again. Null before anything is held.
  Tree? get tree {
    final local = _local?.tree;
    if (_outbox.isEmpty) return local;
    if (local == null && !_outbox.any((e) => e is CreateEntry)) return null;
    var notes = [...?local?.notes];
    var folders = [...?local?.folders];
    final hidden = <String>{};
    final moved = <String, String>{};
    for (final e in _outbox) {
      switch (e) {
        case CreateEntry():
          // A recreate (a real id) may still be listed: the create stands in for it.
          notes.removeWhere((n) => n.id == e.tempId);
          if (!e.deleted) notes.add(_tempMeta(e));
        case _ when e.failure != null:
          break;
        case SaveEntry(:final deleted, :final path):
          if (deleted) {
            hidden.add(e.noteId);
          } else if (path != null) {
            moved[e.noteId] = path;
          }
        case FolderEntry(op: FolderOp.mkdir):
          for (final f in [...ancestorFolders(e.path), e.path]) {
            folders = _withFolder(folders, f);
          }
        case FolderEntry():
          folders = [for (final f in folders) if (pathKey(f) != pathKey(e.path)) f];
      }
    }
    notes = [
      for (final n in notes)
        if (!hidden.contains(n.id)) moved.containsKey(n.id) ? _movedMeta(n, moved[n.id]!) : n,
    ];
    for (final n in notes) {
      for (final f in ancestorFolders(n.path)) {
        folders = _withFolder(folders, f);
      }
    }
    folders.sort();
    return local?.withEntries(folders: folders, notes: notes) ?? Tree(folders: folders, notes: notes);
  }

  /// Adds [f] unless a folder differing only in case is there (the server keeps that one).
  static List<String> _withFolder(List<String> folders, String f) =>
      folders.any((x) => pathKey(x) == pathKey(f)) ? folders : [...folders, f];

  static NoteMeta _movedMeta(NoteMeta n, String path) => NoteMeta(
        id: n.id,
        path: path,
        title: titleFromPath(path),
        tags: n.tags,
        version: n.version,
        updatedAt: n.updatedAt,
        updatedBy: n.updatedBy,
        publicToken: n.publicToken,
      );

  /// Load what the store holds. Safe to call more than once.
  Future<void> open() => _opened ??= _load();

  Future<void> _load() async {
    _local = await store.readTree();
    _outbox = [...await store.readOutbox()];
    await attachments.open();
    await _fillBasePaths();
    _emitStatus();
    final t = tree;
    if (t != null) _emitTree(t);
  }

  /// A save written before M11a has no basePath: take it from the local tree (else
  /// [recoveredPath]), and store the outbox back once.
  Future<void> _fillBasePaths() async {
    if (!_outbox.any((e) => e is SaveEntry && e.basePath.isEmpty)) return;
    String pathOf(String id) => _local?.tree.notes.where((n) => n.id == id).firstOrNull?.path ?? recoveredPath;
    await _update((list) => [
          for (final e in list) e is SaveEntry && e.basePath.isEmpty ? e.copyWith(basePath: pathOf(e.noteId)) : e,
        ]);
  }

  /// Poll while [active] (the app is in the foreground); becoming active syncs at once.
  void setActive(bool active) {
    if (_disposed) return;
    _active = active;
    if (active) {
      _stopped = false;
      unawaited(syncNow());
    } else {
      _timer?.cancel();
      _timer = null;
    }
  }

  bool get isDisposed => _disposed;

  void dispose() {
    _disposed = true;
    _timer?.cancel();
    unawaited(_attachmentStates.cancel());
    attachments.dispose();
    _statuses.close();
    _events.close();
    _trees.close();
  }

  /* ── reads ── */

  /// The tree, from the local copy when one is held; otherwise after a first sync (which
  /// fails when the server can't be reached).
  Future<Tree> localTree() async {
    await open();
    if (tree == null) await syncNow();
    final t = tree;
    if (t != null) return t;
    throw _lastCycleError ?? StateError('no tree');
  }

  /// The note's id on the server, once a create or re-create has gone through.
  String resolveId(String id) => _created[id]?.id ?? id;

  /// Local first: the held copy with any waiting text on top (body, at the waiting
  /// entry's base version); fetched from the server when not held.
  Future<Note> readNote(String noteId) async {
    await open();
    final id = resolveId(noteId);
    final create = _createFor(id);
    if (create != null) return _tempNote(create);
    var note = await store.readNote(id);
    if (note == null) {
      try {
        note = await api.getNote(vaultId, id);
      } catch (e) {
        if (isNetworkError(e)) _wentOffline();
        rethrow;
      }
      await _keep([note]);
    }
    final save = _saveFor(id);
    if (save == null) return note;
    // A pending rename shows (a refused one doesn't: the server keeps the old path).
    final path = save.failure == null ? save.path : null;
    if (path != null) note = _noteOf(_movedMeta(note, path), note.body);
    final b = save.body;
    if (save.conflict == null && b != null) return note.withBody(b, version: save.baseVersion);
    return note;
  }

  /// A replayed save that met a newer version and waits for the user.
  ({String local, Note server})? conflictFor(String noteId) {
    final s = _saveFor(resolveId(noteId));
    final c = s?.conflict;
    return s == null || c == null ? null : (local: s.body ?? '', server: c);
  }

  /// The note has text that hasn't reached the server.
  bool hasPending(String noteId) => _outbox.any((e) => e.noteId == resolveId(noteId));

  /// The note has unsent text (deleting it would discard that text).
  bool hasUnsentText(String noteId) {
    final id = resolveId(noteId);
    return _outbox.any((e) =>
        e.failure == null &&
        e.noteId == id &&
        switch (e) {
          SaveEntry(:final body) => body != null,
          CreateEntry(:final body) => body.isNotEmpty,
          FolderEntry() => false,
        });
  }

  /// Rename, move and delete wait until the note's refused or conflicting change is
  /// resolved (one record per note).
  bool isBlocked(String noteId) => failureFor(noteId) != null || conflictFor(noteId) != null;

  /// Folder changes the server refused for good (shown to the user, who discards them).
  List<FolderEntry> failedFolders() => [
        for (final e in _outbox)
          if (e is FolderEntry && e.failure != null) e,
      ];

  /// Drop the refused folder change(s) at [path] (any case).
  Future<void> discardFailedFolder(String path) async {
    await open();
    final key = pathKey(path);
    await _update((list) {
      final before = list.length;
      list.removeWhere((e) => e is FolderEntry && e.failure != null && pathKey(e.path) == key);
      return list.length == before ? null : list;
    });
    _emitCurrentTree();
  }

  /// Text the server refused for good: why, the text, and whether it was a new note.
  ({SyncFailure failure, String body, bool isCreate})? failureFor(String noteId) {
    final id = resolveId(noteId);
    final e = _outbox.where((e) => e is! FolderEntry && e.noteId == id && e.failure != null).firstOrNull;
    if (e == null) return null;
    return switch (e) {
      SaveEntry(:final body) => (failure: e.failure!, body: body ?? '', isCreate: false),
      CreateEntry(:final body) => (failure: e.failure!, body: body, isCreate: true),
      FolderEntry() => null,
    };
  }

  /// Drop text the server refused for good (the user copied it or gave up on it); the
  /// note is the server's copy again (a refused new note is gone).
  /// `discardFailed('')` drops folder changes the server refused for good.
  Future<void> discardFailed(String noteId) async {
    final id = resolveId(noteId);
    await _update((list) {
      final before = list.length;
      list.removeWhere((e) => e.noteId == id && e.failure != null);
      return list.length == before ? null : list;
    });
    final t = tree;
    if (t != null) _emitTree(t);
  }

  /* ── writes ── */

  /// Save [body] over [version]. Online: a PUT (Saved or Conflict). Without a network, or
  /// while the note already has text waiting, the text joins the outbox and the result is
  /// [Saved] at the version the waiting entry is based on.
  Future<WriteResult> save(String noteId, int version, String body) async {
    await open();
    final id = resolveId(noteId);
    final made = _created[noteId];
    if (made != null && version == 0) version = _local?.have[id] ?? made.version;

    // Text already waiting for this note: this joins it (never text the server refused).
    WriteResult? joined;
    SyncFailure? refused;
    await _update((list) {
      refused = list.where((e) => e.noteId == id && e.failure != null).firstOrNull?.failure;
      if (refused != null) return null;
      final ci = list.indexWhere((e) => e is CreateEntry && e.tempId == id);
      if (ci >= 0) {
        final c = list[ci] as CreateEntry;
        list[ci] = c.copyWith(body: body);
        joined = Saved(_tempMeta(c));
        return list;
      }
      final si = list.indexWhere((e) => e is SaveEntry && e.noteId == id);
      if (si < 0) return null;
      final s = list[si] as SaveEntry;
      if (s.conflict == null) {
        list[si] = s.copyWith(body: body);
        joined = Saved(_metaFor(id, s.baseVersion));
      } else {
        // Saving over a waiting conflict is the user resolving it (keep mine / merge),
        // against the server's version. A pending move or delete stays, the text joins it;
        // a pending move gives way to a rename made elsewhere.
        final server = s.conflict!;
        final renamedThere = server.path != s.basePath && s.basePath != recoveredPath;
        final rest = s.copyWith(clearConflict: true, clearPath: renamedThere);
        if (rest.path == null && !rest.deleted) {
          list.removeAt(si);
        } else {
          list[si] = rest.copyWith(baseVersion: version, basePath: server.path, body: body);
          joined = Saved(_metaFor(id, version));
        }
      }
      return list;
    });
    final r = refused;
    if (r != null) throw NoteSyncFailed(r);
    final j = joined;
    if (j != null) {
      _kick();
      return j;
    }
    if (isTempId(id)) throw NotFoundException(404, 'not_found');

    if (_online) {
      try {
        final r = await api.saveNote(vaultId, id, version, body);
        if (r is Saved) await _keepSaved(r.meta, body);
        return r;
      } catch (e) {
        if (!isNetworkError(e)) rethrow;
        _wentOffline();
      }
    }
    var base = version;
    final basePath = await _serverPath(id);
    await _update((list) {
      final si = list.indexWhere((e) => e is SaveEntry && e.noteId == id && e.conflict == null && e.failure == null);
      if (si >= 0) {
        // Another save of this note queued meanwhile: coalesce (first base, last body).
        final s = list[si] as SaveEntry;
        base = s.baseVersion;
        list[si] = s.copyWith(body: body);
      } else {
        list.add(SaveEntry(noteId: id, baseVersion: version, basePath: basePath, body: body));
      }
      return list;
    });
    return Saved(_metaFor(id, base));
  }

  /// Create a note. Online: POST (path_taken is passed on). Without a network it is made
  /// locally under a temp id and created on the server later.
  Future<Note> create(String path, {String? body}) async {
    await open();
    if (_online) {
      try {
        final n = await api.createNote(vaultId, path, body: body);
        await _keepCreated(n);
        return n;
      } catch (e) {
        if (!isNetworkError(e)) rethrow;
        _wentOffline();
      }
    }
    if (tree?.notes.any((n) => pathKey(n.path) == pathKey(path)) ?? false) {
      throw PathTakenException(409, 'path_taken');
    }
    final entry = CreateEntry(tempId: _newTempId(), path: path, body: body ?? '');
    await _update((list) => list..add(entry));
    final t = tree;
    if (t != null) _emitTree(t);
    return _tempNote(entry);
  }

  /// Rename or move a note to [path]. Online with nothing queued for it: a PUT with the
  /// held text (Saved, Conflict, or PathTakenException from the server). Otherwise (or
  /// when the network drops) queued: [Saved] at the new path, at once in [tree]. A path
  /// another note has in the local view is refused (PathTakenException); a case-only
  /// rename of the note itself is a real rename. Throws [InvalidPathException] for a path
  /// that can't be a note, and a [StateError] while the note is [isBlocked]. A direct move
  /// passes on the server's NotFoundException.
  Future<WriteResult> move(String noteId, int version, String path) async {
    await open();
    final id = resolveId(noteId);
    _refuseBlocked(id);
    final p = normalizePath(path);
    if (!isNotePath(p)) throw const InvalidPathException();
    version = _versionOf(noteId, id, version);
    if (tree?.notes.any((n) => n.id != id && n.id != noteId && pathKey(n.path) == pathKey(p)) ?? false) {
      throw PathTakenException(409, 'path_taken');
    }
    if (_online && !isTempId(id) && !hasPending(id)) {
      try {
        var held = await store.readNote(id);
        if (held == null || held.version != version) {
          // The held copy is not the version the caller moves: never send its old text.
          held = await api.getNote(vaultId, id);
          if (held.version != version) {
            await _keep([held]);
            return Conflict(held);
          }
        }
        final r = await api.saveNote(vaultId, id, version, held.body, path: p);
        _markOnline();
        switch (r) {
          case Saved(:final meta):
            await _keepSaved(meta, held.body);
          case Conflict(:final current):
            await _keep([current]);
          case Deleted():
            break;
        }
        return r;
      } catch (e) {
        if (!isNetworkError(e)) rethrow;
        _wentOffline();
      }
    }
    final basePath = await _serverPath(id);
    await _update((list) => withMove(list, id, baseVersion: version, basePath: basePath, path: p));
    _queued();
    final c = _createFor(id);
    if (c != null) return Saved(_tempMeta(c));
    return Saved(_metaFor(id, _saveFor(id)?.baseVersion ?? version));
  }

  /// Delete a note (to the server's trash). Online with nothing queued for it: a DELETE
  /// over [version] ([Deleted], or [Conflict] when it changed since). Otherwise queued and
  /// hidden from [tree] until sent ([undoTrash] takes it back): [Deleted]. A [StateError]
  /// while the note is [isBlocked].
  Future<WriteResult> trash(String noteId, int version) async {
    await open();
    final id = resolveId(noteId);
    _refuseBlocked(id);
    version = _versionOf(noteId, id, version);
    if (_online && !isTempId(id) && !hasPending(id)) {
      try {
        WriteResult r;
        try {
          r = await api.deleteNote(vaultId, id, version: version);
        } on NotFoundException {
          r = const Deleted(); // already gone
        }
        _markOnline();
        switch (r) {
          case Conflict(:final current):
            await _putInTree(current);
          case Deleted():
            await _gone(id);
          case Saved():
            break;
        }
        return r;
      } catch (e) {
        if (!isNetworkError(e)) rethrow;
        _wentOffline();
      }
    }
    final basePath = await _serverPath(id);
    await _update((list) => withDelete(list, id,
        baseVersion: version, basePath: basePath, now: _now().millisecondsSinceEpoch));
    _queued();
    return const Deleted();
  }

  /// Take back a queued delete: the note returns with its unsent text. False when there
  /// was none, or when its DELETE is being sent.
  Future<bool> undoTrash(String noteId) async {
    await open();
    final id = resolveId(noteId);
    var found = false;
    await _update((list) {
      // Its DELETE is on the way: too late to take back here (restore it from the trash).
      // Checked in the outbox step, so a replay can't start sending in between.
      if (_deleting.contains(id)) return null;
      final e = list.where((e) => e is! FolderEntry && e.noteId == id).firstOrNull;
      found = switch (e) {
        SaveEntry(:final deleted) || CreateEntry(:final deleted) => deleted,
        _ => false,
      };
      return found ? withoutDelete(list, id) : null;
    });
    if (found) _queued();
    return found;
  }

  /// Make a folder (and its ancestors). Online with nothing queued in the vault: on the
  /// server at once (false). Otherwise queued, shown in [tree] at once (true).
  Future<bool> createFolder(String path) async {
    await open();
    final p = normalizePath(path);
    if (isNotePath(p)) throw const InvalidPathException();
    if (_online && !_anythingQueued) {
      try {
        final made = await api.createFolder(vaultId, p);
        _markOnline();
        await _patchFolders((folders) {
          for (final f in [...ancestorFolders(made), made]) {
            folders = _withFolder(folders, f);
          }
          return folders..sort();
        });
        return false;
      } catch (e) {
        if (!isNetworkError(e)) rethrow;
        _wentOffline();
      }
    }
    await _update((list) => withFolder(list, FolderOp.mkdir, p));
    _queued();
    return true;
  }

  /// Remove an empty folder. Online with nothing queued in the vault: on the server at once
  /// (false; its 409 folder_not_empty is passed on). Otherwise queued (true), refused with
  /// ApiException(409, 'folder_not_empty') when the local view has anything inside it.
  Future<bool> deleteFolder(String path) async {
    await open();
    final p = normalizePath(path);
    if (isNotePath(p)) throw const InvalidPathException();
    if (_online && !_anythingQueued) {
      try {
        try {
          await api.deleteFolder(vaultId, p);
        } on NotFoundException {
          // already gone
        }
        _markOnline();
        await _patchFolders((folders) => [for (final f in folders) if (pathKey(f) != pathKey(p)) f]);
        return false;
      } catch (e) {
        if (!isNetworkError(e)) rethrow;
        _wentOffline();
      }
    }
    final t = tree;
    final prefix = '${pathKey(p)}/';
    if ((t?.notes.any((n) => pathKey(n.path).startsWith(prefix)) ?? false) ||
        (t?.folders.any((f) => pathKey(f).startsWith(prefix)) ?? false)) {
      throw ApiException(409, 'folder_not_empty');
    }
    await _update((list) => withFolder(list, FolderOp.rmdir, p));
    _queued();
    return true;
  }

  void _refuseBlocked(String id) {
    if (isBlocked(id)) throw StateError("Resolve this note's unsent change first");
  }

  /// A note created here is known by version 0 until the create answers: its real version.
  int _versionOf(String noteId, String id, int version) {
    final made = _created[noteId];
    return made != null && version == 0 ? _local?.have[id] ?? made.version : version;
  }

  /// Anything unsent (not refused) is queued: folder changes then wait their phase.
  bool get _anythingQueued => _outbox.any((e) => e.failure == null);

  /// The note's path on the server (the base of a queued move or delete): the held tree's,
  /// else the held note's, else [recoveredPath].
  Future<String> _serverPath(String id) async {
    final listed = _local?.tree.notes.where((n) => n.id == id).firstOrNull?.path;
    if (listed != null && listed.isNotEmpty) return listed;
    final held = (await store.readNote(id))?.path;
    return held == null || held.isEmpty ? recoveredPath : held;
  }

  /// After queueing: show the tree (the status went out with the outbox) and send if online.
  void _queued() {
    _emitCurrentTree();
    _kick();
  }

  void _emitCurrentTree() {
    final t = tree;
    if (t != null) _emitTree(t);
  }

  /// The held tree's folders changed by a folder made or removed here online.
  Future<void> _patchFolders(List<String> Function(List<String> folders) change) async {
    final local = _local ?? const LocalTree(tree: Tree(folders: [], notes: []), etag: null, have: {});
    _local = LocalTree(
      tree: local.tree.withEntries(folders: change([...local.tree.folders])),
      etag: local.etag,
      have: local.have,
    );
    await store.writeTree(_local!);
    _emitCurrentTree();
  }

  /// M11b: "Keep attachments offline" for [folder] ('' = the whole vault) on this device.
  /// Turning it on downloads at once (when the tree lists files); off deletes the copies.
  Future<void> setOfflineFolder(String folder, bool on) async {
    await open();
    final t = _local?.tree;
    await attachments.setOffline(folder, on, t != null && t.filesListed ? t.files : null);
  }

  /// M12: the folder being moved by [moveFolder], or null.
  String? _movingFolder;

  /// M12: move folder [from] (with everything under it) to [to] on the server; online
  /// only. Sends what waits in the outbox first, starts the job and polls it every
  /// [interval] until it finishes. Done: the folders kept offline follow, then a sync
  /// shows the new tree. A failed move is resumed by calling this again with the same
  /// [from] and [to]. Returns the finished job (done or failed); a refused start
  /// (PathTakenException, NotFoundException 'folder_not_found', ApiException
  /// 'invalid_path' / 'job_running') or a lost network is thrown. [SyncStatus.moving] is
  /// set meanwhile.
  Future<Job> moveFolder(String from, String to, {Duration interval = const Duration(seconds: 2)}) async {
    await open();
    await syncNow();
    if (!_online) throw const SocketException('offline');
    _movingFolder = from;
    _emitStatus();
    var finished = false;
    try {
      var job = await api.moveFolder(vaultId, from, to);
      while (!job.status.finished) {
        await Future<void>.delayed(interval);
        if (_disposed) return job;
        job = await api.job(vaultId, job.id);
      }
      if (job.status == JobStatus.done) {
        await attachments.remapFolders(job.from ?? from, job.to ?? to, keepOld: (job.stats?.skipped ?? 0) > 0);
      }
      finished = true;
      return job;
    } finally {
      _movingFolder = null;
      _emitStatus();
      // Whatever happened, the server's tree is the one to show.
      if (finished && !_disposed) await syncNow();
    }
  }

  /// Take theirs: forget the local text of a waiting conflict.
  Future<void> dropConflict(String noteId) async {
    final id = resolveId(noteId);
    await _update((list) {
      final before = list.length;
      list.removeWhere((e) => e is SaveEntry && e.noteId == id && e.conflict != null);
      return list.length == before ? null : list;
    });
  }

  /* ── sync runs ── */

  /// Replay the outbox, then pull. Calls during a run share it (plus one follow-up run).
  Future<void> syncNow() {
    _pullWanted = true;
    return _request();
  }

  /// Send the outbox only, no pull (a vault that isn't open: only the open one follows
  /// the server's tree). Shares a run in progress like [syncNow].
  Future<void> replayNow() => _request();

  /// The next run pulls too.
  bool _pullWanted = false;

  Future<void> _request() {
    if (_disposed) return Future.value();
    final running = _running;
    if (running != null) {
      _again = true;
      return running;
    }
    final f = _run();
    _running = f;
    return f;
  }

  /// Polling (the open vault, app in the foreground).
  bool get isActive => _active;

  Future<void> _run() async {
    try {
      do {
        _again = false;
        final pull = _pullWanted;
        _pullWanted = false;
        await _cycle(pull: pull);
      } while (_again && !_disposed && _lastCycleError == null);
    } finally {
      _running = null;
      _scheduleNext();
    }
  }

  void _kick() {
    if (_online && !_disposed) unawaited(syncNow());
  }

  Future<void> _cycle({required bool pull}) async {
    await open();
    if (_disposed) return;
    _syncing = true;
    _emitStatus();
    try {
      final replayError = await _replay();
      var changed = false;
      if (pull) {
        final r = await api.treeSince(vaultId, ifNoneMatch: _local?.etag);
        if (r is TreeChanged) {
          // Merged into the local copy as it is now (after the await), not replacing it.
          _local = _merge(r.tree, r.etag);
          changed = true;
        }
        if (_local != null) {
          await _pullBodies();
          changed = await _dropGone() || changed;
          await store.writeTree(_local!);
        }
        _lastSynced = _now();
      }
      // A replay that sent nothing proves nothing about the network.
      if (pull || _online) {
        _online = true;
        _failures = 0;
      }
      _error = replayError;
      _lastCycleError = null;
      if (changed && tree != null) _emitTree(tree!);
      // M11b: bring the attachments kept offline in line with the tree, in the background.
      final held = _local?.tree;
      // A failure (the device's storage) is tried again after the next sync.
      if (pull && held != null && held.filesListed) {
        unawaited(attachments
            .reconcile(held.files, folders: allFolders(tree ?? held), moving: _movingFolder)
            .catchError((Object _) {}));
      }
    } on UnauthorizedException catch (e) {
      // The session is gone; the auth flow takes over. No more polling until reactivated.
      _stopped = true;
      _lastCycleError = e;
    } catch (e) {
      _lastCycleError = e;
      _failures++;
      if (isNetworkError(e)) {
        _online = false;
      } else {
        _error = e;
      }
    } finally {
      _syncing = false;
      _emitStatus();
    }
  }

  void _scheduleNext() {
    _timer?.cancel();
    _timer = null;
    if (!_active || _disposed || _stopped) return;
    var delay = pollInterval;
    if (_failures > 0) {
      final backoff = _retryBase * (1 << min(_failures - 1, 10));
      delay = backoff > _retryMax ? _retryMax : backoff;
    }
    _timer = Timer(delay, () => unawaited(syncNow()));
  }

  /// A request got an answer: the server is reachable (shown at once, mid-run).
  void _markOnline() {
    if (_online) return;
    _online = true;
    _emitStatus();
  }

  /// A request outside a sync run found no network: go offline and retry with backoff.
  void _wentOffline() {
    final was = _online;
    _online = false;
    if (was) {
      _failures = max(_failures, 1);
      _emitStatus();
      if (_running == null) _scheduleNext();
    }
  }

  /* ── replay ── */

  /// Sends the outbox in phases ([nextToReplay]): folders made, text of existing notes,
  /// deletes, renames and moves, notes created, folders removed; queue order within a
  /// phase. Network errors end the run (rethrown). A refusal for good (see [_finalRefusal])
  /// marks the entry failed, kept but never sent again; other refusals (server errors)
  /// leave it waiting for the next run. A server error (5xx) while folders, text or
  /// deletes are sent (phases 1-3) stops the replay there: renames must not go before
  /// the text they would relink. Otherwise the rest goes. The refusal is returned.
  Future<Object?> _replay() async {
    // The stored outbox is the truth (another engine may have changed it).
    _outbox = [...await store.readOutbox()];
    // Notes created and deleted offline: never sent, dropped once Undo's grace period is
    // over (R11); until then they wait (phase 0), so Undo still finds them.
    final now = _now().millisecondsSinceEpoch;
    bool expired(OutboxEntry e) =>
        e is CreateEntry && e.deleted && (e.deletedAt == null || now - e.deletedAt! >= undoGraceMs);
    if (_outbox.any(expired)) {
      await _update((list) => list..removeWhere(expired));
      final t = tree;
      if (t != null) _emitTree(t);
    }
    Object? refused;
    final skip = <String>{};
    final skipFolders = <String>{};
    while (!_disposed) {
      final entry = nextToReplay(
          [for (final e in _outbox) if (e is! FolderEntry || !skipFolders.contains(_folderKey(e))) e], skip);
      if (entry == null) break;
      try {
        final done = switch (entry) {
          FolderEntry() => _replayFolder(entry),
          CreateEntry() => _replayCreate(entry).then((_) => true),
          SaveEntry(deleted: true) => _replayDelete(entry).then((_) => true),
          SaveEntry(:final body, :final conflict) when body != null && conflict == null =>
            _replaySave(entry).then((_) => true),
          SaveEntry() => _replayMove(entry),
        };
        if (!await done) skip.add(entry.noteId);
      } catch (e) {
        if (isNetworkError(e) || e is UnauthorizedException) rethrow;
        refused = e;
        // Server trouble before the renames: the rest waits for the next run.
        if (e is ApiException && e.status >= 500 && phaseOf(entry) <= 3) break;
        if (entry is FolderEntry) {
          skipFolders.add(_folderKey(entry));
        } else {
          skip.add(entry.noteId);
        }
        final failure = _finalRefusal(e, entry);
        if (failure != null) {
          await _update((list) {
            final i = _indexOfEntry(list, entry);
            if (i < 0) return null;
            list[i] = switch (list[i]) {
              final SaveEntry s => s.copyWith(failure: failure),
              final CreateEntry c => c.copyWith(failure: failure),
              final FolderEntry f => f.copyWith(failure: failure),
            };
            return list;
          });
        }
      }
    }
    return refused;
  }

  static String _folderKey(FolderEntry f) => '${f.op.name}:${pathKey(f.path)}';

  /// Where [entry]'s record is in [list] now (by note id, or by op and path for a folder).
  static int _indexOfEntry(List<OutboxEntry> list, OutboxEntry entry) => switch (entry) {
        FolderEntry() => list.indexWhere((x) => x is FolderEntry && _folderKey(x) == _folderKey(entry)),
        _ => list.indexWhere((x) => x.runtimeType == entry.runtimeType && x.noteId == entry.noteId),
      };

  /// A refusal that sending again can't change: invalid (400), not allowed (403), too
  /// large (413), a new note whose vault is gone (404), no free name left (409, for a
  /// create or a move). For a folder, 404 and 409 are not failures (the folder is already
  /// as wanted, or someone filled it): [_replayFolder] takes them as done.
  static SyncFailure? _finalRefusal(Object e, OutboxEntry entry) {
    if (e is! ApiException) return null;
    final permanent = switch (e.status) {
      400 || 403 || 413 => true,
      404 => entry is CreateEntry,
      409 => entry is CreateEntry || (entry is SaveEntry && e is PathTakenException),
      _ => false,
    };
    return permanent ? SyncFailure(e.status, e.code) : null;
  }

  static int _saveAt(List<OutboxEntry> list, String noteId) =>
      list.indexWhere((e) => e is SaveEntry && e.noteId == noteId);

  Future<void> _replaySave(SaveEntry entry) async {
    final sent = entry.body!; // only entries with text are replayed (phase 2)
    final WriteResult r;
    try {
      r = await api.saveNote(vaultId, entry.noteId, entry.baseVersion, sent);
      _markOnline();
    } on NotFoundException {
      // Deleted on the server while edited here: keep the text as a new note at the path it
      // is meant to have rather than lose it (unless it was deleted here too meanwhile).
      var gone = false;
      // Looked up after the await: the outbox may have moved (entries dropped, text typed).
      await _update((list) {
        final i = _saveAt(list, entry.noteId);
        if (i < 0) return null;
        final cur = list[i] as SaveEntry;
        if (cur.deleted) {
          gone = true;
          list.removeAt(i);
          return list;
        }
        final path = cur.path ?? cur.basePath;
        list[i] = CreateEntry(tempId: entry.noteId, path: path.isEmpty ? recoveredPath : path, body: cur.body ?? sent);
        return list;
      });
      if (gone) await _gone(entry.noteId);
      return;
    }
    switch (r) {
      case Saved(:final meta):
        await _update((list) {
          final i = _saveAt(list, entry.noteId);
          if (i < 0) return null;
          final cur = list[i] as SaveEntry;
          // Typed meanwhile: the rest goes next, over the version just made. A pending move
          // or delete stays, over that version too.
          final rest = cur.conflict == null && cur.body != entry.body
              ? cur.copyWith(baseVersion: meta.version)
              : cur.copyWith(baseVersion: meta.version, clearBody: true, clearConflict: true);
          if (rest.body == null && rest.path == null && !rest.deleted) {
            list.removeAt(i);
          } else {
            list[i] = rest;
          }
          return list;
        });
        await _keepSaved(meta, sent);
        _emit(NoteSaved(entry.noteId, meta, sent));
      case Conflict(:final current):
        var local = sent;
        await _update((list) {
          final i = _saveAt(list, entry.noteId);
          final cur = i < 0 ? null : list[i] as SaveEntry;
          local = cur?.body ?? sent;
          final waiting = SaveEntry(
            noteId: entry.noteId,
            baseVersion: cur?.baseVersion ?? entry.baseVersion,
            basePath: cur?.basePath ?? entry.basePath,
            body: local,
            // The text waits for the user; a pending move or delete is not held back.
            path: cur?.path,
            deleted: cur?.deleted ?? false,
            conflict: current,
          );
          if (i >= 0) {
            list[i] = waiting;
          } else {
            list.add(waiting);
          }
          return list;
        });
        await _keep([current]);
        _emit(NoteConflict(entry.noteId, local, current));
      case Deleted():
        throw StateError('save answered Deleted');
    }
  }

  /// Phase 3: DELETE over the base version. Gone (or already gone) -> done; changed
  /// elsewhere since -> not deleted: the server's note is kept and the user told.
  Future<void> _replayDelete(SaveEntry entry) async {
    final id = entry.noteId;
    WriteResult r;
    // In one outbox step: still deleted (not taken back meanwhile)? Then it is being sent,
    // and [undoTrash] can no longer take it back.
    var still = false;
    await _update((list) {
      final i = _saveAt(list, id);
      still = i >= 0 && (list[i] as SaveEntry).deleted;
      if (still) _deleting.add(id);
      return null;
    });
    if (!still) return;
    try {
      r = await api.deleteNote(vaultId, id, version: entry.baseVersion);
      _markOnline();
    } on NotFoundException {
      _markOnline();
      r = const Deleted();
    } finally {
      _deleting.remove(id);
    }
    // Looked up after the await: text typed (or a delete taken back) meanwhile is kept,
    // no longer deleted, over its own base (a deleted note's text comes back as a new note).
    var kept = false;
    await _update((list) {
      final i = _saveAt(list, id);
      if (i < 0) return null;
      final cur = list[i] as SaveEntry;
      final rest = cur.copyWith(deleted: false);
      if ((!cur.deleted || cur.body != entry.body) && !_isBare(rest)) {
        kept = true;
        list[i] = rest;
      } else {
        list.removeAt(i);
      }
      return list;
    });
    switch (r) {
      case Deleted():
        if (!kept) await _gone(id);
      case Conflict(:final current):
        await _putInTree(current);
        if (!kept) _emit(NoteKept(current));
      case Saved():
        throw StateError('delete answered Saved');
    }
  }

  /// Phase 4: PUT the note's current text with the new path. Returns false when the note
  /// is to wait for the next run.
  ///
  /// - path_taken -> `<name> 2.md`, `<name> 3.md`...
  /// - version conflict -> a rename made elsewhere wins (our move is dropped); otherwise
  ///   one retry over the current note; a second conflict rebases the record for the
  ///   next run.
  /// - 404 -> the move is dropped.
  /// A record whose text waits on a conflict (R2) moves the server's note as its conflict
  /// shows it, and keeps waiting with that note renamed.
  Future<bool> _replayMove(SaveEntry entry) async {
    final id = entry.noteId;
    final requested = entry.path!;
    final waiting = entry.conflict;
    // The fallback base path says nothing about where the note was: never "renamed there".
    final pathKnown = entry.basePath != recoveredPath;
    var knownPath = waiting?.path ?? entry.basePath;
    if (waiting != null && pathKnown && waiting.path != entry.basePath) {
      await _dropMove(id, waiting);
      return true;
    }
    int version;
    String body;
    if (waiting != null) {
      (version, body) = (waiting.version, waiting.body);
    } else {
      var held = await store.readNote(id);
      if (held == null || held.version < entry.baseVersion) held = await _getNote(id);
      if (held == null) {
        await _dropMove(id, null);
        return true;
      }
      (version, body) = (entry.baseVersion, held.body);
    }
    var retried = false;
    var n = 1;
    while (true) {
      final path = n == 1 ? requested : numberedPath(requested, n);
      final WriteResult r;
      try {
        r = await api.saveNote(vaultId, id, version, body, path: path);
        _markOnline();
      } on PathTakenException {
        if (++n > _maxCreateAttempts) rethrow;
        continue;
      } on NotFoundException {
        _markOnline();
        await _dropMove(id, null);
        return true;
      }
      switch (r) {
        case Saved(:final meta):
          await _ackMove(entry, meta, body, rebaseText: !retried);
          if (retried && waiting == null) {
            // Text typed here waits to be sent: the editor keeps it, not the server's.
            if (_saveFor(id)?.body == null) _emit(NoteChanged(_noteOf(meta, body)));
          } else if (waiting == null) {
            _emit(NoteSaved(id, meta, body));
          }
          _emit(NoteMoved(id, meta.path, requested));
          return true;
        case Conflict(:final current):
          if (pathKnown && current.path != knownPath) {
            // Renamed elsewhere since: the newer intent wins, nothing is lost.
            await _dropMove(id, waiting == null ? null : current);
            if (waiting == null) {
              await _putInTree(current);
              _emit(NoteChanged(current));
            }
            return true;
          }
          if (!retried) {
            // Only the text changed elsewhere: no text is at stake in a move.
            retried = true;
            (version, body) = (current.version, current.body);
            knownPath = current.path;
            n = 1;
            continue;
          }
          await _update((list) {
            final i = _saveAt(list, id);
            if (i < 0) return null;
            final cur = list[i] as SaveEntry;
            list[i] = cur.conflict != null
                ? cur.copyWith(conflict: current)
                // Text typed or a delete queued meanwhile stays on its own base (it
                // conflicts, as it should: never trash or overwrite a newer note).
                : cur.body != null || cur.deleted
                    ? cur
                    : cur.copyWith(baseVersion: current.version, basePath: current.path);
            return list;
          });
          return false;
        case Deleted():
          throw StateError('save answered Deleted');
      }
    }
  }

  Future<Note?> _getNote(String id) async {
    try {
      final n = await api.getNote(vaultId, id);
      _markOnline();
      return n;
    } on NotFoundException {
      _markOnline();
      return null;
    }
  }

  /// The move of [id] won't happen: its path is cleared (the record goes when nothing else
  /// is left). A waiting conflict takes [server] as the server's note when given.
  Future<void> _dropMove(String id, Note? server) => _update((list) {
        final i = _saveAt(list, id);
        if (i < 0) return null;
        final cur = list[i] as SaveEntry;
        final rest = cur.copyWith(clearPath: true, conflict: cur.conflict == null ? null : server);
        if (_isBare(rest)) {
          list.removeAt(i);
        } else {
          list[i] = rest;
        }
        return list;
      });

  static bool _isBare(SaveEntry s) => s.body == null && s.path == null && !s.deleted && s.conflict == null;

  /// The move went through as [meta] with [body]: the record's path is done, its base is the
  /// new version (text typed or a delete queued meanwhile too, unless [rebaseText] is
  /// false: they were made over an older note than the one just moved). A waiting conflict
  /// now shows the moved note.
  Future<void> _ackMove(SaveEntry entry, NoteMeta meta, String body, {required bool rebaseText}) async {
    await _update((list) {
      final i = _saveAt(list, entry.noteId);
      if (i < 0) return null;
      final cur = list[i] as SaveEntry;
      final moved = cur.path == entry.path || cur.path == meta.path;
      SaveEntry rest;
      if (cur.conflict != null) {
        rest = cur.copyWith(clearPath: moved, conflict: _noteOf(meta, body));
      } else {
        rest = cur.copyWith(basePath: meta.path, clearPath: moved);
        // Text or a delete queued over the old base stays on it after a retry (the
        // server changed in between: it must conflict, not overwrite or trash).
        if ((cur.body == null && !cur.deleted) || rebaseText) rest = rest.copyWith(baseVersion: meta.version);
      }
      if (_isBare(rest)) {
        list.removeAt(i);
      } else {
        list[i] = rest;
      }
      return list;
    });
    await _keepSaved(meta, body);
  }

  /// Phases 1 and 6: make or remove a folder. Returns false when it is to wait for the
  /// next run. 404 and 409 are done: the folder is already as wanted, or (rmdir) someone
  /// filled it, and the next poll shows the folder as the server has it.
  Future<bool> _replayFolder(FolderEntry entry) async {
    try {
      if (entry.op == FolderOp.mkdir) {
        await api.createFolder(vaultId, entry.path);
      } else {
        await api.deleteFolder(vaultId, entry.path);
      }
    } on ApiException catch (e) {
      if (e.status != 404 && e.status != 409) rethrow;
    }
    _markOnline();
    await _update((list) {
      final i = _indexOfEntry(list, entry);
      if (i < 0) return null;
      list.removeAt(i);
      return list;
    });
    return true;
  }

  Future<void> _replayCreate(CreateEntry entry) async {
    Note? made;
    for (var n = 1; made == null; n++) {
      final path = n == 1 ? entry.path : numberedPath(entry.path, n);
      try {
        made = await api.createNote(vaultId, path, body: entry.body);
        _markOnline();
      } on PathTakenException {
        if (n >= _maxCreateAttempts) rethrow;
      }
    }
    final created = made;
    _created[entry.tempId] = created;
    await _update((list) {
      final i = list.indexWhere((e) => e is CreateEntry && e.tempId == entry.tempId);
      if (i < 0) return null;
      final cur = list[i] as CreateEntry;
      // Typed, moved or deleted while the POST was out: that follows over the new note.
      final rest = SaveEntry(
        noteId: created.id,
        baseVersion: created.version,
        basePath: created.path,
        body: cur.body != entry.body ? cur.body : null,
        path: cur.path != entry.path && cur.path != created.path ? cur.path : null,
        deleted: cur.deleted,
      );
      if (_isBare(rest)) {
        list.removeAt(i);
      } else {
        list[i] = rest;
      }
      return list;
    });
    final recreated = !isTempId(entry.tempId);
    if (recreated) await _forget([entry.tempId]);
    await _keepCreated(created);
    _emit(NoteRemapped(entry.tempId, created));
    if (recreated) _emit(NoteRecreated(entry.tempId, created));
  }

  /* ── pull ── */

  Future<void> _pullBodies() async {
    final local = _local!;
    var want = [for (final n in local.tree.notes) if (local.have[n.id] != n.version) n.id];
    while (want.isNotEmpty && !_disposed) {
      final chunk = want.take(maxBatchNotes).toList();
      final res = await api.notesBatch(vaultId, chunk);
      // The local copy as it is now: saves, creates and pulls may have landed during the
      // request. Only what is newer than held is written, nothing else is touched.
      final newer = await store.writeNewerNotes(res.notes);
      final have = Map.of(_local!.have);
      for (final n in newer) {
        if ((have[n.id] ?? -1) >= n.version) continue;
        final had = have.containsKey(n.id);
        have[n.id] = n.version;
        if (had) _emit(NoteChanged(n));
      }
      for (final id in res.missing) {
        // Ours from a moment ago may not be visible to the batch yet.
        if (!_isRecent(id)) have.remove(id);
      }
      _local = LocalTree(tree: _local!.tree, etag: _local!.etag, have: have);
      await store.writeTree(_local!);
      final rest = want.skip(chunk.length).toList();
      final deferred = res.deferred.where(chunk.contains).toList();
      // No progress at all (shouldn't happen: the server always returns one): stop here
      // and try again on the next run.
      if (res.notes.isEmpty && res.missing.isEmpty) break;
      want = [...deferred, ...rest];
    }
  }

  /// The server tree is eventually consistent: a note created or saved here a moment ago
  /// may be missing from it, or listed at an older version, for a while.
  static const recentWindow = Duration(minutes: 2);

  /// noteId -> when our own create/save of it reached the server.
  final _recent = <String, DateTime>{};

  bool _isRecent(String id) {
    final at = _recent[id];
    return at != null && _now().difference(at) < recentWindow;
  }

  /// [server] merged into the local copy: a note held at a newer version than the server
  /// lists keeps ours (versions only grow), and one created or saved here within
  /// [recentWindow] stays even when the tree doesn't list it yet. While anything of ours
  /// is kept, the ETag isn't, so the next poll asks for the whole tree again.
  LocalTree _merge(Tree server, String? etag) {
    _recent.removeWhere((_, at) => _now().difference(at) >= recentWindow);
    final local = _local;
    if (local == null) return LocalTree(tree: server, etag: etag, have: const {});
    final mine = {for (final n in local.tree.notes) n.id: n};
    var kept = false;
    final notes = <NoteMeta>[];
    final listed = <String>{};
    for (final n in server.notes) {
      listed.add(n.id);
      final m = mine[n.id];
      if (m != null && m.version > n.version) {
        notes.add(m);
        kept = true;
      } else {
        notes.add(n);
      }
    }
    for (final m in local.tree.notes) {
      if (!listed.contains(m.id) && _isRecent(m.id)) {
        notes.add(m);
        kept = true;
      }
    }
    // (Folders of kept notes come from their paths.)
    return LocalTree(
      tree: kept ? server.withEntries(notes: notes) : server,
      etag: kept ? null : etag,
      have: local.have,
    );
  }

  /// Drops held notes that left the tree, unless the outbox still has them.
  Future<bool> _dropGone() async {
    final local = _local!;
    final inTree = {for (final n in local.tree.notes) n.id};
    final waiting = {for (final e in _outbox) e.noteId};
    final gone = [for (final id in local.have.keys) if (!inTree.contains(id) && !waiting.contains(id)) id];
    if (gone.isEmpty) return false;
    await _forget(gone);
    for (final id in gone) {
      _emit(NoteGone(id));
    }
    return true;
  }

  /* ── local copy ── */

  /// Hold [notes] as the server's current copies.
  Future<void> _keep(List<Note> notes) async {
    final newer = await store.writeNewerNotes(notes);
    final local = _local;
    if (local == null) return;
    final have = {...local.have};
    for (final n in newer) {
      if ((have[n.id] ?? -1) < n.version) have[n.id] = n.version;
    }
    _local = LocalTree(tree: local.tree, etag: local.etag, have: have);
    await store.writeTree(_local!);
  }

  /// The note is no longer on the server: drop the local copy and its tree entry, and say so.
  Future<void> _gone(String id) async {
    await _forget([id]);
    final local = _local;
    if (local != null && local.tree.notes.any((n) => n.id == id)) {
      _local = LocalTree(
        tree: local.tree.withEntries(notes: [for (final n in local.tree.notes) if (n.id != id) n]),
        etag: local.etag,
        have: local.have,
      );
      await store.writeTree(_local!);
      final t = tree;
      if (t != null) _emitTree(t);
    }
    _emit(NoteGone(id));
  }

  Future<void> _forget(List<String> ids) async {
    await store.deleteNotes(ids);
    final local = _local;
    if (local == null) return;
    _local = LocalTree(
      tree: local.tree,
      etag: local.etag,
      have: {...local.have}..removeWhere((k, _) => ids.contains(k)),
    );
    await store.writeTree(_local!);
  }

  /// Our own save went through: hold that text and version, and put the meta in the tree
  /// so the next pull doesn't fetch it back.
  Future<void> _keepSaved(NoteMeta meta, String body) => _putInTree(_noteOf(meta, body));

  static Note _noteOf(NoteMeta meta, String body) => Note(
        id: meta.id,
        path: meta.path,
        title: meta.title,
        tags: meta.tags,
        version: meta.version,
        updatedAt: meta.updatedAt,
        updatedBy: meta.updatedBy,
        publicToken: meta.publicToken,
        body: body,
      );

  Future<void> _keepCreated(Note note) => _putInTree(note);

  Future<void> _putInTree(Note note) async {
    _recent[note.id] = _now();
    await store.writeNotes([note]);
    final local = _local ?? const LocalTree(tree: Tree(folders: [], notes: []), etag: null, have: {});
    final old = local.tree.notes.where((n) => n.id == note.id).firstOrNull;
    final meta = NoteMeta(
      id: note.id,
      path: note.path,
      title: note.title,
      tags: note.tags,
      version: note.version,
      updatedAt: note.updatedAt,
      updatedBy: note.updatedBy,
      publicToken: note.publicToken,
    );
    final notes = old == null
        ? [...local.tree.notes, meta]
        : [for (final n in local.tree.notes) n.id == note.id ? meta : n];
    _local = LocalTree(
      tree: local.tree.withEntries(notes: notes),
      etag: local.etag,
      have: {...local.have, note.id: note.version},
    );
    await store.writeTree(_local!);
    final shown = old == null || old.path != meta.path || old.tags.join('\n') != meta.tags.join('\n');
    if (shown && tree != null) _emitTree(tree!);
  }

  /// Changes the outbox where it is stored, as one read-modify-write in the vault's queue
  /// ([change] returns the new list, or null for no change), and takes the result as this
  /// engine's copy. Never writes a snapshot of its own: another engine on the same store
  /// (one still shutting down) must not lose entries or bring back finished ones.
  Future<void> _update(List<OutboxEntry>? Function(List<OutboxEntry> list) change) async {
    _outbox = [...await store.updateOutbox(change)];
    _emitStatus();
  }

  CreateEntry? _createFor(String id) =>
      _outbox.whereType<CreateEntry>().where((e) => e.tempId == id).firstOrNull;

  SaveEntry? _saveFor(String id) => _outbox.whereType<SaveEntry>().where((e) => e.noteId == id).firstOrNull;

  String _newTempId() =>
      '$tempIdPrefix${_now().microsecondsSinceEpoch.toRadixString(36)}-${_tempSeq++}-${_random.nextInt(1 << 30).toRadixString(36)}';

  NoteMeta _tempMeta(CreateEntry e) => NoteMeta(
        id: e.tempId,
        path: e.path,
        title: titleFromPath(e.path),
        tags: const [],
        version: 0,
        updatedAt: '',
        updatedBy: '',
      );

  Note _tempNote(CreateEntry e) {
    final m = _tempMeta(e);
    return Note(
      id: m.id,
      path: m.path,
      title: m.title,
      tags: m.tags,
      version: 0,
      updatedAt: '',
      updatedBy: '',
      body: e.body,
    );
  }

  NoteMeta _metaFor(String id, int version) {
    final m = tree?.notes.where((n) => n.id == id).firstOrNull;
    return NoteMeta(
      id: id,
      path: m?.path ?? '',
      title: m?.title ?? '',
      tags: m?.tags ?? const [],
      version: version,
      updatedAt: m?.updatedAt ?? '',
      updatedBy: m?.updatedBy ?? '',
      publicToken: m?.publicToken,
    );
  }

  void _emit(SyncEvent e) {
    if (!_disposed) _events.add(e);
  }

  void _emitTree(Tree t) {
    if (!_disposed) _trees.add(t);
  }

  void _emitStatus() {
    if (!_disposed) _statuses.add(status);
  }
}
