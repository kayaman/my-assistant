// M11b: attachments kept offline per folder, per device (design: "Offline" in
// docs/superpowers/specs/2026-12-09-m11b-folder-attachments-design.md).
//
// The user marks folders ('' = the whole vault, subfolders included) "Keep attachments
// offline"; the set lives in the vault's offline store and goes with it on sign-out. After
// each tree sync the vault's engine hands over the tree's files: the wanted set is every
// file under an offline folder. Missing ones are downloaded by id (a fresh signed URL each,
// [concurrency] at a time, streamed to disk); a failed one waits for the next sync. Local
// files no longer wanted, or no longer in the tree, are deleted. Files never change under
// an id, so a held file is never fetched again.
import 'dart:async';

import 'package:http/http.dart' as http;

import '../api/api.dart';
import '../api/models.dart';
import '../core/paths.dart';
import 'offline_store.dart';
import 'sync_engine.dart' show isNetworkError;

/// Opens the bytes behind a signed download URL.
typedef OpenDownload = Future<Stream<List<int>>> Function(Uri url);

/// A download URL answered with something other than 200.
class DownloadFailed implements Exception {
  const DownloadFailed(this.status);
  final int status;
  @override
  String toString() => 'DownloadFailed($status)';
}

http.Client? _client;

/// GET [url] with a shared client: 30 s to the response, then at most 60 s between chunks.
Future<Stream<List<int>>> httpDownload(Uri url) async {
  final client = _client ??= http.Client();
  final res = await client.send(http.Request('GET', url)).timeout(const Duration(seconds: 30));
  if (res.statusCode != 200) {
    await res.stream.drain<void>().catchError((Object _) {});
    throw DownloadFailed(res.statusCode);
  }
  return res.stream.timeout(const Duration(seconds: 60));
}

/// Whether a file in [fileFolder] is under the offline folder [folder] ('' = all).
bool underFolder(String fileFolder, String folder) {
  if (folder.isEmpty) return true;
  final f = fileFolder.toLowerCase();
  final p = folder.toLowerCase();
  return f == p || f.startsWith('$p/');
}

/// Total size of the files under [folder] (subfolders included).
int folderSize(Iterable<TreeFile> files, String folder) =>
    files.where((f) => underFolder(f.folder, folder)).fold(0, (a, f) => a + f.size);

class AttachmentState {
  const AttachmentState({this.folders = const {}, this.held = const {}, this.downloading = 0});

  /// The folders kept offline on this device.
  final Set<String> folders;

  /// fileId -> local path of the attachments held.
  final Map<String, String> held;

  /// Files still to download in this round (waiting or running).
  final int downloading;

  /// Whether [folder] is kept offline, itself or through a parent (or the vault root).
  bool keeps(String folder) => folders.any((f) => underFolder(folder, f));

  /// Whether [folder] itself was marked (it can be turned off there).
  bool marked(String folder) => folders.any((f) => f.toLowerCase() == folder.toLowerCase());
}

class AttachmentSync {
  AttachmentSync({
    required this.api,
    required this.store,
    required this.vaultId,
    OpenDownload? openDownload,
    this.concurrency = 2,
  }) : _openDownload = openDownload ?? httpDownload;

  final NotesApi api;
  final VaultStore store;
  final String vaultId;
  final int concurrency;
  final OpenDownload _openDownload;

  final _states = StreamController<AttachmentState>.broadcast();
  Set<String> _folders = {};
  Map<String, String> _held = {};
  List<TreeFile>? _files;
  final _queue = <TreeFile>[];
  final _active = <String>{};
  bool _disposed = false;
  Future<void>? _opened;

  AttachmentState get state =>
      AttachmentState(folders: {..._folders}, held: {..._held}, downloading: _queue.length + _active.length);

  /// Every change of [state].
  Stream<AttachmentState> get states => _states.stream;

  Future<void> open() => _opened ??= () async {
        _folders = await store.readOfflineFolders();
        _held = await store.heldFiles();
        _emit();
      }();

  bool _wanted(TreeFile f) => _folders.any((p) => underFolder(f.folder, p));

  /// Turn "Keep attachments offline" on or off for [folder], then apply it to [files] (the
  /// tree's, when it lists them).
  Future<void> setOffline(String folder, bool on, List<TreeFile>? files) async {
    await open();
    final key = folder.toLowerCase();
    _folders = {
      for (final f in _folders)
        if (f.toLowerCase() != key) f,
      if (on) folder,
    };
    await store.writeOfflineFolders(_folders);
    _emit();
    final known = files ?? _files;
    if (known != null) await reconcile(known);
  }

  /// M12: this device moved folder [from] to [to]; the folders kept offline under it follow.
  /// With [keepOld] (items stayed behind, their names taken at [to]) the old ones stay too,
  /// until their folders are gone.
  Future<void> remapFolders(String from, String to, {bool keepOld = false}) async {
    await open();
    final next = {if (keepOld) ..._folders, for (final f in _folders) remapPath(f, from, to)};
    if (next.length == _folders.length && next.containsAll(_folders)) return;
    _folders = next;
    await store.writeOfflineFolders(_folders);
    _emit();
  }

  /// The tree's files after a sync: download what is wanted and missing, delete the rest.
  /// With [folders] (every folder of the vault), folders kept offline that are no longer
  /// there (moved or deleted elsewhere, M12) are forgotten, except under [moving] (a move
  /// this device is running: they are remapped when it is done).
  Future<void> reconcile(List<TreeFile> files, {Iterable<String>? folders, String? moving}) async {
    await open();
    if (_disposed) return;
    _files = files;
    if (folders != null) {
      final known = {for (final f in folders) pathKey(f)};
      final gone = {
        for (final f in _folders)
          if (f.isNotEmpty && !known.contains(pathKey(f)) && (moving == null || !isUnderFolder(f, moving))) f,
      };
      if (gone.isNotEmpty) {
        _folders = _folders.difference(gone);
        await store.writeOfflineFolders(_folders);
        if (_disposed) return;
      }
    }
    final wanted = {for (final f in files) if (_wanted(f)) f.id: f};
    final drop = [for (final id in _held.keys) if (!wanted.containsKey(id)) id];
    if (drop.isNotEmpty) {
      await store.deleteFiles(drop);
      for (final id in drop) {
        _held.remove(id);
      }
    }
    _queue
      ..clear()
      ..addAll([
        for (final f in wanted.values)
          if (!_held.containsKey(f.id) && !_active.contains(f.id)) f,
      ]);
    _emit();
    _pump();
  }

  void _pump() {
    while (!_disposed && _active.length < concurrency && _queue.isNotEmpty) {
      final f = _queue.removeAt(0);
      _active.add(f.id);
      unawaited(_download(f).whenComplete(() {
        _active.remove(f.id);
        _emit();
        _pump();
      }));
    }
  }

  Future<void> _download(TreeFile f) async {
    try {
      final url = await api.fileUrl(vaultId, f.id);
      if (_disposed) return;
      final path = await store.writeFile(f.id, await _openDownload(url));
      if (path == null || _disposed) return;
      final still = _files?.where((x) => x.id == f.id).firstOrNull;
      if (still != null && _wanted(still)) {
        _held[f.id] = path;
      } else {
        await store.deleteFiles([f.id]);
      }
    } catch (e) {
      // Tried again after the next sync. Without a network the rest of the round would
      // fail the same way.
      if (!_disposed && isNetworkError(e)) _queue.clear();
    }
  }

  void _emit() {
    if (!_disposed) _states.add(state);
  }

  void dispose() {
    _disposed = true;
    _queue.clear();
    unawaited(_states.close());
  }
}
