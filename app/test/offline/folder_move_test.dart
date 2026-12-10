// M12: a folder move through the vault's sync engine (outbox first, job polled, folders
// kept offline remapped), and pins whose folder vanished elsewhere dropped on the next pull.
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/sync_engine.dart';

class MockApi extends Mock implements NotesApi {}

const plan =
    NoteMeta(id: 'n1', path: 'A/Old/Plan.md', title: 'Plan', tags: [], version: 1, updatedAt: '', updatedBy: '');

Job job(JobStatus status, {String? error}) => Job(
    id: 'j1', kind: 'move', status: status, createdAt: '', from: 'A/Old', to: 'B/Old', error: error);

late MockApi api;
late VaultStore store;
var serverTree = const Tree(folders: ['A', 'A/Old', 'A/Old/sub', 'Other', 'B'], notes: [plan], filesListed: true);
final calls = <String>[];

VaultSync engine() => VaultSync(api: api, store: store, vaultId: 'v1', openDownload: (_) async => const Stream.empty());

Future<Set<String>> pins() => store.readOfflineFolders();

void main() {
  setUpAll(() => registerFallbackValue(<String>[]));

  setUp(() {
    api = MockApi();
    store = MemoryOfflineStorage().vault('u1', 'v1');
    calls.clear();
    serverTree = const Tree(folders: ['A', 'A/Old', 'A/Old/sub', 'Other', 'B'], notes: [plan], filesListed: true);
    var etag = 0;
    when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((_) async {
      calls.add('tree');
      return TreeChanged(serverTree, '"e${++etag}"');
    });
    when(() => api.notesBatch('v1', any()))
        .thenAnswer((_) async => const NotesBatchRes(notes: [], missing: [], deferred: []));
  });

  Future<VaultSync> ready() async {
    final e = engine();
    await e.open();
    await e.syncNow();
    for (final f in ['A/Old', 'A/Old/sub', 'Other', '']) {
      await e.setOfflineFolder(f, true);
    }
    calls.clear();
    return e;
  }

  void moveSucceeds({List<JobStatus> then = const [JobStatus.running, JobStatus.done]}) {
    when(() => api.moveFolder('v1', 'A/Old', 'B/Old')).thenAnswer((_) async {
      calls.add('move');
      return job(JobStatus.queued);
    });
    final queue = [...then];
    when(() => api.job('v1', 'j1')).thenAnswer((_) async {
      calls.add('poll');
      final s = queue.removeAt(0);
      if (s == JobStatus.done) {
        serverTree = const Tree(
            folders: ['A', 'B', 'B/Old', 'B/Old/sub', 'Other'],
            notes: [
              NoteMeta(id: 'n1', path: 'B/Old/Plan.md', title: 'Plan', tags: [], version: 2, updatedAt: '', updatedBy: '')
            ],
            filesListed: true);
      }
      return job(s, error: s == JobStatus.failed ? 'timeout' : null);
    });
  }

  test('sends the outbox first, polls the job, remaps the folders kept offline, then syncs', () async {
    final e = await ready();
    moveSucceeds();
    final statuses = <SyncStatus>[];
    final sub = e.statuses.listen(statuses.add);
    final done = await e.moveFolder('A/Old', 'B/Old', interval: Duration.zero);
    expect(done.status, JobStatus.done);
    expect(calls, ['tree', 'move', 'poll', 'poll', 'tree']);
    expect(await pins(), {'B/Old', 'B/Old/sub', 'Other', ''});
    expect(e.attachments.state.folders, {'B/Old', 'B/Old/sub', 'Other', ''});
    expect(statuses.any((s) => s.moving == 'A/Old'), isTrue);
    expect(e.status.moving, isNull);
    expect(e.tree!.notes.single.path, 'B/Old/Plan.md');
    await sub.cancel();
    e.dispose();
  });

  test('done with items skipped: the old folder stays kept offline too, until it is gone', () async {
    final e = await ready();
    when(() => api.moveFolder('v1', 'A/Old', 'B/Old')).thenAnswer((_) async => job(JobStatus.queued));
    when(() => api.job('v1', 'j1')).thenAnswer((_) async {
      serverTree = const Tree(
          folders: ['A', 'A/Old', 'B', 'B/Old', 'B/Old/sub', 'Other'], notes: [plan], filesListed: true);
      return Job(
          id: 'j1',
          kind: 'move',
          status: JobStatus.done,
          createdAt: '',
          from: 'A/Old',
          to: 'B/Old',
          stats: const JobStats(notes: 0, files: 0, skipped: 1, renamed: 0));
    });
    await e.moveFolder('A/Old', 'B/Old', interval: Duration.zero);
    await Future<void>.delayed(Duration.zero);
    // A/Old/sub is gone on the server; A/Old still holds the note that stayed.
    expect(await pins(), {'A/Old', 'B/Old', 'B/Old/sub', 'Other', ''});
    e.dispose();
  });

  test('a failed job leaves the pins alone and says why', () async {
    final e = await ready();
    moveSucceeds(then: const [JobStatus.failed]);
    final done = await e.moveFolder('A/Old', 'B/Old', interval: Duration.zero);
    expect(done.status, JobStatus.failed);
    expect(done.error, 'timeout');
    expect(await pins(), {'A/Old', 'A/Old/sub', 'Other', ''});
    expect(e.status.moving, isNull);
    e.dispose();
  });

  test('a refused start (path_taken) is passed on; nothing changes', () async {
    final e = await ready();
    when(() => api.moveFolder('v1', 'A/Old', 'B/Old')).thenThrow(PathTakenException(409, 'path_taken'));
    await expectLater(e.moveFolder('A/Old', 'B/Old', interval: Duration.zero), throwsA(isA<PathTakenException>()));
    expect(await pins(), {'A/Old', 'A/Old/sub', 'Other', ''});
    expect(e.status.moving, isNull);
    e.dispose();
  });

  test('a pull while the move runs keeps the pins under the folder being moved', () async {
    final e = await ready();
    final release = Completer<void>();
    when(() => api.moveFolder('v1', 'A/Old', 'B/Old')).thenAnswer((_) async => job(JobStatus.queued));
    var polls = 0;
    when(() => api.job('v1', 'j1')).thenAnswer((_) async {
      if (++polls == 1) {
        // The server already removed the old folders; the client hasn't seen "done" yet.
        serverTree = const Tree(folders: ['A', 'B', 'B/Old', 'B/Old/sub', 'Other'], notes: [], filesListed: true);
        await e.syncNow();
        await Future<void>.delayed(Duration.zero);
        expect(await pins(), {'A/Old', 'A/Old/sub', 'Other', ''});
        await release.future;
      }
      return job(JobStatus.done);
    });
    final moving = e.moveFolder('A/Old', 'B/Old', interval: Duration.zero);
    await Future<void>.delayed(Duration.zero);
    release.complete();
    await moving;
    expect(await pins(), {'B/Old', 'B/Old/sub', 'Other', ''});
    e.dispose();
  });

  test('another device moved the folder: pins whose folder vanished are dropped; the root stays', () async {
    final e = await ready();
    serverTree = const Tree(folders: ['A', 'B', 'B/Old', 'Other'], notes: [], filesListed: true);
    await e.syncNow();
    await Future<void>.delayed(Duration.zero);
    expect(await pins(), {'Other', ''});
    expect(e.attachments.state.folders, {'Other', ''});
    e.dispose();
  });

  test('a pinned folder only implied by a note path is not dropped', () async {
    final e = await ready();
    serverTree = const Tree(folders: ['Other'], notes: [plan], filesListed: true);
    await e.syncNow();
    await Future<void>.delayed(Duration.zero);
    expect(await pins(), {'A/Old', 'Other', ''});
    e.dispose();
  });
}
