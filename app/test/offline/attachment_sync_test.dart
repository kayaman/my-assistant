// M11b: attachments kept offline per folder, driven through the vault's sync engine.
import 'dart:async';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/attachment_sync.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/sync_engine.dart';

class MockApi extends Mock implements NotesApi {}

TreeFile tf(String id, String folder, {String name = 'a.png', int size = 10}) =>
    TreeFile(id: id, name: name, folder: folder, size: size, contentType: 'image/png');

late MockApi api;
late MemoryOfflineStorage storage;
late VaultStore store;
var serverFiles = <TreeFile>[];
var listed = true;
var etagN = 0;

/// url path -> completer of the next download of it; when absent the download is immediate.
final gates = <String, Completer<void>>{};
final downloads = <String>[];
final failNext = <String, Object>{};

Future<Stream<List<int>>> fakeDownload(Uri url) async {
  final id = url.pathSegments.last;
  downloads.add(id);
  final fail = failNext.remove(id);
  if (fail != null) throw fail;
  final gate = gates[id];
  if (gate != null) await gate.future;
  return Stream.value([1, 2, 3]);
}

void stub() {
  when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((_) async {
    etagN++;
    return TreeChanged(Tree(folders: const [], notes: const [], files: serverFiles, filesListed: listed), '"e$etagN"');
  });
  when(() => api.notesBatch('v1', any())).thenAnswer((_) async => const NotesBatchRes(notes: [], missing: [], deferred: []));
  var n = 0;
  when(() => api.fileUrl('v1', any())).thenAnswer((inv) async {
    n++;
    return Uri.parse('https://s3.test/sig$n/${inv.positionalArguments[1]}');
  });
}

VaultSync engine() => VaultSync(api: api, store: store, vaultId: 'v1', openDownload: fakeDownload);

void sync(FakeAsync async, VaultSync e) {
  unawaited(e.syncNow());
  async.flushMicrotasks();
}

Set<String> held(FakeAsync async) {
  Map<String, String>? h;
  store.heldFiles().then((x) => h = x);
  async.flushMicrotasks();
  return h!.keys.toSet();
}

void pin(FakeAsync async, VaultSync e, String folder, [bool on = true]) {
  unawaited(e.setOfflineFolder(folder, on));
  async.flushMicrotasks();
}

void main() {
  setUpAll(() => registerFallbackValue(<String>[]));
  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    store = storage.vault('u1', 'v1');
    serverFiles = [];
    listed = true;
    gates.clear();
    downloads.clear();
    failNext.clear();
    stub();
  });

  test('underFolder: the folder itself and its subfolders, case-insensitively; root = all', () {
    expect(underFolder('Trip', 'Trip'), isTrue);
    expect(underFolder('trip/Day 1', 'Trip'), isTrue);
    expect(underFolder('Trips', 'Trip'), isFalse);
    expect(underFolder('', 'Trip'), isFalse);
    expect(underFolder('', ''), isTrue);
    expect(underFolder('Work/x', ''), isTrue);
  });

  test('a pinned folder: its files (subfolders too) are downloaded after a sync, nothing else', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip'), tf('f2', 'Trip/Day 1'), tf('f3', 'Work'), tf('f4', '')];
      final e = engine();
      e.open();
      sync(async, e);
      expect(downloads, isEmpty);
      pin(async, e, 'Trip');
      expect(held(async), {'f1', 'f2'});
      // A fresh signed URL each.
      verify(() => api.fileUrl('v1', 'f1')).called(1);
      verify(() => api.fileUrl('v1', 'f2')).called(1);
      expect(e.attachments.state.folders, {'Trip'});
      expect(e.attachments.state.held.keys.toSet(), {'f1', 'f2'});
      expect(e.status.downloading, 0);
      e.dispose();
    });
  });

  test('the vault root pinned keeps everything', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip'), tf('f4', '')];
      final e = engine();
      e.open();
      sync(async, e);
      pin(async, e, '');
      expect(held(async), {'f1', 'f4'});
      e.dispose();
    });
  });

  test('two at a time; the sync status counts what is left', () {
    fakeAsync((async) {
      serverFiles = [for (var i = 1; i <= 4; i++) tf('f$i', 'Trip')];
      for (var i = 1; i <= 4; i++) {
        gates['f$i'] = Completer<void>();
      }
      final e = engine();
      final statuses = <SyncStatus>[];
      e.statuses.listen(statuses.add);
      e.open();
      sync(async, e);
      pin(async, e, 'Trip');
      expect(downloads, ['f1', 'f2']);
      expect(e.status.downloading, 4);
      gates['f1']!.complete();
      async.flushMicrotasks();
      expect(downloads, ['f1', 'f2', 'f3']);
      expect(e.status.downloading, 3);
      for (final id in ['f2', 'f3', 'f4']) {
        gates[id]!.complete();
        async.flushMicrotasks();
      }
      expect(e.status.downloading, 0);
      expect(held(async), {'f1', 'f2', 'f3', 'f4'});
      expect(statuses.map((s) => s.downloading), containsAllInOrder([4, 3, 2, 1, 0]));
      e.dispose();
    });
  });

  test('a failed download is tried again on the next sync', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip'), tf('f2', 'Trip')];
      failNext['f1'] = const SocketException('no network');
      final e = engine();
      e.open();
      sync(async, e);
      pin(async, e, 'Trip');
      expect(held(async), isNot(contains('f1')));
      sync(async, e);
      expect(held(async), {'f1', 'f2'});
      e.dispose();
    });
  });

  test('unpinning, a file leaving the tree or moving out delete the local copy', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip'), tf('f2', 'Trip'), tf('f3', 'Trip/Sub')];
      final e = engine();
      e.open();
      sync(async, e);
      pin(async, e, 'Trip');
      expect(held(async), {'f1', 'f2', 'f3'});
      serverFiles = [tf('f2', 'Work'), tf('f3', 'Trip/Sub')];
      sync(async, e);
      expect(held(async), {'f3'});
      pin(async, e, 'Trip', false);
      expect(held(async), isEmpty);
      expect(e.attachments.state.folders, isEmpty);
      e.dispose();
    });
  });

  test('a tree without files (pre-M11b server) neither downloads nor deletes', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip')];
      final e = engine();
      e.open();
      sync(async, e);
      pin(async, e, 'Trip');
      expect(held(async), {'f1'});
      listed = false;
      sync(async, e);
      expect(held(async), {'f1'});
      e.dispose();
    });
  });

  test('the offline folders and held files are read back by the next engine (another session)', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip')];
      final e = engine();
      e.open();
      sync(async, e);
      pin(async, e, 'Trip');
      e.dispose();
      final again = engine();
      again.open();
      async.flushMicrotasks();
      expect(again.attachments.state.folders, {'Trip'});
      expect(again.attachments.state.held.keys, ['f1']);
      again.dispose();
    });
  });

  test('a file under a pinned folder that becomes unwanted mid-download is not kept', () {
    fakeAsync((async) {
      serverFiles = [tf('f1', 'Trip')];
      gates['f1'] = Completer<void>();
      final e = engine();
      e.open();
      sync(async, e);
      pin(async, e, 'Trip');
      pin(async, e, 'Trip', false);
      gates['f1']!.complete();
      async.flushMicrotasks();
      expect(held(async), isEmpty);
      expect(e.status.downloading, 0);
      e.dispose();
    });
  });

  test('folderSize sums the files under a folder', () {
    final files = [tf('f1', 'Trip', size: 5), tf('f2', 'Trip/Sub', size: 7), tf('f3', 'Work', size: 100)];
    expect(folderSize(files, 'Trip'), 12);
    expect(folderSize(files, ''), 112);
    expect(folderSize(files, 'Nope'), 0);
  });
}
