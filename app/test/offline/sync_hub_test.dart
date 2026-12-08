// One sync engine per (user, vault) for the session: the engine outlives the workspace
// that opened it and goes away on sign-out.
import 'dart:async';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/outbox.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/offline/sync_hub.dart';
import 'package:notes_app/providers.dart';

class MockApi extends Mock implements NotesApi {}

const v1 = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

void main() {
  late MockApi api;
  late MemoryOfflineStorage storage;
  late ProviderContainer container;

  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    when(() => api.me()).thenAnswer((_) async => const Me(userId: 'u1', email: 'a@b', name: 'A', vaults: [v1]));
    container = ProviderContainer(
      overrides: [apiProvider.overrideWithValue(api), offlineStorageProvider.overrideWithValue(storage)],
      retry: (_, _) => null,
    );
  });
  tearDown(() => container.dispose());

  Future<VaultSync?> engineOnce(String vaultId) async {
    final sub = container.listen(vaultSyncProvider(vaultId), (_, _) {});
    final e = sub.read();
    sub.close();
    await Future<void>.delayed(Duration.zero); // let auto-dispose run
    return e;
  }

  test('the engine of a vault stays the same after the workspace lets go of it', () async {
    await container.read(meProvider.future);
    final first = await engineOnce('v1');
    final second = await engineOnce('v1');
    expect(first, isNotNull);
    expect(identical(first, second), isTrue);
    expect(first!.isDisposed, isFalse);
    expect(identical(await engineOnce('v2'), first), isFalse);
  });

  test('ending the session disposes the engines; a new session gets new ones', () async {
    await container.read(meProvider.future);
    final first = (await engineOnce('v1'))!;
    container.read(syncSessionProvider.notifier).signedOut();
    expect(await engineOnce('v1'), isNull);
    expect(first.isDisposed, isTrue);
    container.read(syncSessionProvider.notifier).signedIn('a@b');
    final next = await engineOnce('v1');
    expect(next, isNotNull);
    expect(identical(next, first), isFalse);
  });

  group('replaying every vault (only the open one polls)', () {
    const saveA = SaveEntry(noteId: 'a1', baseVersion: 1, body: 'in v2');
    const saveB = SaveEntry(noteId: 'b1', baseVersion: 4, body: 'in v3');
    const offline = SocketException('offline');

    late SyncHub hub;
    setUp(() {
      when(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')))
          .thenAnswer((_) async => const TreeNotModified());
      when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')))
          .thenAnswer((inv) async => Saved(NoteMeta(
                id: inv.positionalArguments[1] as String,
                path: 'x.md',
                title: 'x',
                tags: const [],
                version: (inv.positionalArguments[2] as int) + 1,
                updatedAt: '',
                updatedBy: '',
              )));
    });

    void seed(FakeAsync async) {
      storage.vault('u1', 'v2').writeOutbox(const [saveA]);
      storage.vault('u1', 'v3').writeOutbox(const [saveB]); // not in /me: still replayed
      async.flushMicrotasks();
      hub = SyncHub(api: api, storage: storage, userId: 'u1');
    }

    test('replays the outbox of every vault that has one, without pulling or polling them', () {
      fakeAsync((async) {
        seed(async);
        final counts = <Map<String, int>>[];
        hub.pendingCounts.listen(counts.add);
        unawaited(hub.replayAll());
        async.flushMicrotasks();
        verify(() => api.saveNote('v2', 'a1', 1, 'in v2')).called(1);
        verify(() => api.saveNote('v3', 'b1', 4, 'in v3')).called(1);
        expect(hub.pending, isEmpty);
        expect(counts.last, isEmpty);
        async.elapse(const Duration(minutes: 5));
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
        hub.dispose();
      });
    });

    test('offline: counts what waits per vault, retries with backoff while resumed, not while paused', () {
      fakeAsync((async) {
        when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path'))).thenThrow(offline);
        seed(async);
        unawaited(hub.replayAll());
        async.flushMicrotasks();
        expect(hub.pending, {'v2': 1, 'v3': 1});
        clearInteractions(api);
        async.elapse(const Duration(seconds: 5));
        verify(() => api.saveNote('v2', 'a1', 1, 'in v2')).called(1);
        hub.setResumed(false);
        clearInteractions(api);
        async.elapse(const Duration(minutes: 5));
        verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));
        // Back in the foreground: at once.
        hub.setResumed(true);
        async.flushMicrotasks();
        verify(() => api.saveNote('v2', 'a1', 1, 'in v2')).called(1);
        hub.dispose();
        async.elapse(const Duration(minutes: 5));
      });
    });

    test('when the open vault gets through again, the others replay at once', () {
      fakeAsync((async) {
        when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path'))).thenThrow(offline);
        when(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
        seed(async);
        hub.setResumed(false); // no retry timer in the way
        final open = hub.engine('v1')..setActive(true);
        unawaited(hub.replayAll());
        async.flushMicrotasks();
        expect(open.status.online, isFalse);
        clearInteractions(api);
        when(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')))
            .thenAnswer((_) async => const TreeNotModified());
        when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')))
            .thenAnswer((_) async => const Saved(NoteMeta(id: 'a1', path: 'x.md', title: 'x', tags: [], version: 2, updatedAt: '', updatedBy: '')));
        async.elapse(const Duration(seconds: 5)); // the open vault's own retry
        verify(() => api.saveNote('v2', 'a1', 1, 'in v2')).called(1);
        verify(() => api.saveNote('v3', 'b1', 4, 'in v3')).called(1);
        expect(hub.pending, isEmpty);
        hub.dispose();
      });
    });
  });

  test('a signed-in user other than the one /me (still) names gets no engine', () async {
    await container.read(meProvider.future);
    container.read(syncSessionProvider.notifier).signedOut();
    container.read(syncSessionProvider.notifier).signedIn('bob@b');
    expect(await engineOnce('v1'), isNull);
  });
}
