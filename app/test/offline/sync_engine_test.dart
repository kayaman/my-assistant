// The offline sync engine (M10 client sync rules), driven by fakeAsync and a mocked API.
import 'dart:async';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/paths.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/outbox.dart';
import 'package:notes_app/offline/outbox_rules.dart';
import 'package:notes_app/offline/sync_engine.dart';

class MockApi extends Mock implements NotesApi {}

NoteMeta meta(String id, {int version = 1, String? path}) => NoteMeta(
      id: id,
      path: path ?? '$id.md',
      title: (path ?? '$id.md').split('/').last.replaceAll('.md', ''),
      tags: const [],
      version: version,
      updatedAt: '',
      updatedBy: '',
    );

Note note(String id, {int version = 1, String body = 'body', String? path}) {
  final m = meta(id, version: version, path: path);
  return Note(
    id: m.id,
    path: m.path,
    title: m.title,
    tags: m.tags,
    version: m.version,
    updatedAt: '',
    updatedBy: '',
    body: body,
  );
}

Tree tree(List<NoteMeta> notes, {List<String> folders = const []}) => Tree(folders: folders, notes: notes);

/// A store whose next [updateOutbox] (once armed) waits for [release]: interleaves an
/// engine's read-modify-write with what runs meanwhile.
class GatedStore implements VaultStore {
  GatedStore(this.inner);
  final VaultStore inner;
  Completer<void>? _gate;
  Completer<void>? _held;

  void arm() => _gate = _held = Completer<void>();
  void release() => _held?.complete();

  @override
  Future<List<OutboxEntry>> updateOutbox(List<OutboxEntry>? Function(List<OutboxEntry> current) change) async {
    final g = _gate;
    _gate = null;
    if (g != null) await g.future;
    return inner.updateOutbox(change);
  }

  @override
  Future<LocalTree?> readTree() => inner.readTree();
  @override
  Future<void> writeTree(LocalTree tree) => inner.writeTree(tree);
  @override
  Future<Note?> readNote(String id) => inner.readNote(id);
  @override
  Future<void> writeNotes(List<Note> notes) => inner.writeNotes(notes);
  @override
  Future<List<Note>> writeNewerNotes(List<Note> notes) => inner.writeNewerNotes(notes);
  @override
  Future<void> deleteNotes(List<String> ids) => inner.deleteNotes(ids);
  @override
  Future<List<OutboxEntry>> readOutbox() => inner.readOutbox();
  @override
  Future<void> writeOutbox(List<OutboxEntry> entries) => inner.writeOutbox(entries);
  @override
  Future<Set<String>> readOfflineFolders() => inner.readOfflineFolders();
  @override
  Future<void> writeOfflineFolders(Set<String> folders) => inner.writeOfflineFolders(folders);
  @override
  Future<Map<String, String>> heldFiles() => inner.heldFiles();
  @override
  Future<String?> writeFile(String fileId, Stream<List<int>> bytes) => inner.writeFile(fileId, bytes);
  @override
  Future<void> deleteFiles(Iterable<String> ids) => inner.deleteFiles(ids);
}

late MockApi api;
late MemoryOfflineStorage storage;
late VaultStore store;

/// Server state the stubs answer from.
var serverTree = tree([]);
var serverEtag = '"e0"';
final serverBodies = <String, Note>{};

void stubServer() {
  when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((inv) async {
    final sent = inv.namedArguments[#ifNoneMatch] as String?;
    if (sent == serverEtag) return const TreeNotModified();
    return TreeChanged(serverTree, serverEtag);
  });
  when(() => api.notesBatch('v1', any())).thenAnswer((inv) async {
    final ids = inv.positionalArguments[1] as List<String>;
    return NotesBatchRes(
      notes: [for (final id in ids) ?serverBodies[id]],
      missing: [for (final id in ids) if (!serverBodies.containsKey(id)) id],
      deferred: const [],
    );
  });
}

void setServer(List<Note> notes, {String etag = '"e1"'}) {
  serverTree = tree([for (final n in notes) meta(n.id, version: n.version, path: n.path)]);
  serverEtag = etag;
  serverBodies
    ..clear()
    ..addAll({for (final n in notes) n.id: n});
}

VaultSync engine({Duration poll = const Duration(seconds: 30)}) =>
    VaultSync(api: api, store: store, vaultId: 'v1', pollInterval: poll);

/// Opens [e] and lets everything queued run.
void open(FakeAsync async, VaultSync e) {
  e.open();
  async.flushMicrotasks();
}

const offline = SocketException('no network');

/// The outbox as stored now.
List<OutboxEntry> stored(FakeAsync async) {
  List<OutboxEntry>? box;
  store.readOutbox().then((b) => box = b);
  async.flushMicrotasks();
  return box!;
}

/// Puts [entries] in the store's outbox (as if queued before this engine started).
void seed(FakeAsync async, List<OutboxEntry> entries) {
  store.writeOutbox(entries);
  async.flushMicrotasks();
}

void main() {
  setUpAll(() {
    registerFallbackValue(<String>[]);
  });

  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    store = storage.vault('u1', 'v1');
    serverTree = tree([]);
    serverEtag = '"e0"';
    serverBodies.clear();
    stubServer();
  });

  group('isNetworkError', () {
    test('socket, timeout and client errors are network errors; API errors are not', () {
      expect(isNetworkError(const SocketException('x')), isTrue);
      expect(isNetworkError(TimeoutException('x')), isTrue);
      expect(isNetworkError(http.ClientException('x')), isTrue);
      expect(isNetworkError(const HandshakeException('x')), isTrue);
      expect(isNetworkError(ApiException(500, 'boom')), isFalse);
      expect(isNetworkError(StateError('x')), isFalse);
    });
  });

  group('pull', () {
    test('first sync downloads the tree and every body, then serves them locally', () {
      fakeAsync((async) {
        setServer([note('n1', body: 'one', version: 2), note('n2', body: 'two')]);
        final e = engine();
        final trees = <Tree>[];
        e.trees.listen(trees.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.treeSince('v1', ifNoneMatch: null)).called(1);
        verify(() => api.notesBatch('v1', ['n1', 'n2'])).called(1);
        expect(e.tree!.notes.map((n) => n.id), ['n1', 'n2']);
        expect(trees, isNotEmpty);
        expect(e.status.online, isTrue);
        expect(e.status.lastSynced, isNotNull);
        Note? got;
        e.readNote('n1').then((n) => got = n);
        async.flushMicrotasks();
        expect(got!.body, 'one');
        expect(got!.version, 2);
        verifyNever(() => api.getNote(any(), any()));
        e.dispose();
      });
    });

    test('later polls send If-None-Match; a 304 fetches nothing', () {
      fakeAsync((async) {
        setServer([note('n1')]);
        final e = engine();
        open(async, e);
        e.setActive(true);
        async.flushMicrotasks();
        clearInteractions(api);
        async.elapse(const Duration(seconds: 30));
        verify(() => api.treeSince('v1', ifNoneMatch: '"e1"')).called(1);
        verifyNever(() => api.notesBatch(any(), any()));
        e.dispose();
      });
    });

    test('only notes whose version changed are fetched; the open note hears about it', () {
      fakeAsync((async) {
        setServer([note('n1', body: 'a'), note('n2', body: 'b')]);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        clearInteractions(api);
        setServer([note('n1', body: 'a'), note('n2', body: 'b2', version: 2)], etag: '"e2"');
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.notesBatch('v1', ['n2'])).called(1);
        final changed = events.whereType<NoteChanged>().toList();
        expect(changed.map((c) => (c.note.id, c.note.body)), [('n2', 'b2')]);
        e.dispose();
      });
    });

    test('bodies are asked for in batches of maxBatchNotes, and deferred ids again', () {
      fakeAsync((async) {
        setServer([for (var i = 0; i < 150; i++) note('n$i')]);
        var first = true;
        when(() => api.notesBatch('v1', any())).thenAnswer((inv) async {
          final ids = inv.positionalArguments[1] as List<String>;
          if (first) {
            // The response budget ran out after one note.
            first = false;
            return NotesBatchRes(notes: [serverBodies[ids.first]!], missing: const [], deferred: ids.sublist(1));
          }
          return NotesBatchRes(notes: [for (final id in ids) serverBodies[id]!], missing: const [], deferred: const []);
        });
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        final calls = verify(() => api.notesBatch('v1', captureAny())).captured.cast<List<String>>();
        expect(calls.every((c) => c.length <= maxBatchNotes), isTrue);
        expect(calls.first, hasLength(100));
        expect(calls.expand((c) => c).toSet(), hasLength(150));
        Note? last;
        e.readNote('n149').then((n) => last = n);
        async.flushMicrotasks();
        expect(last, isNotNull);
        e.dispose();
      });
    });

    test('notes gone from the tree are dropped, unless the outbox still has them', () {
      fakeAsync((async) {
        setServer([note('n1'), note('n2'), note('n3')]);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        // An offline edit to n2 is waiting.
        when(() => api.saveNote('v1', 'n2', 1, 'mine')).thenThrow(offline);
        unawaited(e.save('n2', 1, 'mine'));
        async.flushMicrotasks();
        setServer([note('n3')], etag: '"e2"');
        // Back online, the replay of n2 fails differently later; keep it waiting here.
        when(() => api.saveNote('v1', 'n2', 1, 'mine')).thenThrow(ApiException(503, 'busy'));
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(e.tree!.notes.map((n) => n.id), ['n3']);
        Note? n1;
        Note? n2;
        e.readNote('n1').then<void>((n) {
          n1 = n;
        }, onError: (Object _) {});
        e.readNote('n2').then((n) => n2 = n);
        when(() => api.getNote('v1', 'n1')).thenThrow(NotFoundException(404, 'not_found'));
        async.flushMicrotasks();
        expect(n1, isNull);
        expect(n2!.body, 'mine');
        expect(events.whereType<NoteGone>().map((g) => g.noteId), ['n1']);
        e.dispose();
      });
    });

    test('a pull right after a create keeps the new note (the server tree lags behind)', () {
      fakeAsync((async) {
        setServer([note('n1')]);
        final clock = async.getClock(DateTime.utc(2026, 12, 8));
        final e = VaultSync(api: api, store: store, vaultId: 'v1', now: clock.now);
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.createNote('v1', 'New.md', body: 'fresh'))
            .thenAnswer((_) async => note('r1', path: 'New.md', body: 'fresh'));
        unawaited(e.create('New.md', body: 'fresh'));
        async.flushMicrotasks();
        // The tree (eventually consistent) changed, but doesn't list r1 yet.
        setServer([note('n1', version: 2)], etag: '"e2"');
        clearInteractions(api);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(e.tree!.notes.map((n) => n.id), containsAll(['n1', 'r1']));
        expect(events.whereType<NoteGone>(), isEmpty);
        Note? r1;
        e.readNote('r1').then((n) => r1 = n);
        async.flushMicrotasks();
        expect(r1!.body, 'fresh');
        verifyNever(() => api.getNote(any(), any()));

        // Still missing from the tree two minutes later: gone after all.
        async.elapse(const Duration(minutes: 3));
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(e.tree!.notes.map((n) => n.id), ['n1']);
        expect(events.whereType<NoteGone>().map((g) => g.noteId), ['r1']);
        e.dispose();
      });
    });

    test('a body batch answered with an older version than saved meanwhile changes nothing back', () {
      fakeAsync((async) {
        setServer([note('n1', version: 4, body: 'four')]);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        // Another device made v5; the batch fetching it is slow.
        setServer([note('n1', version: 5, body: 'five')], etag: '"e2"');
        final batch = Completer<NotesBatchRes>();
        when(() => api.notesBatch('v1', ['n1'])).thenAnswer((_) => batch.future);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        // Meanwhile: our save over v5 makes v6, and a new note is created.
        when(() => api.saveNote('v1', 'n1', 5, 'six')).thenAnswer((_) async => Saved(meta('n1', version: 6)));
        unawaited(e.save('n1', 5, 'six'));
        when(() => api.createNote('v1', 'New.md', body: null)).thenAnswer((_) async => note('r1', path: 'New.md'));
        unawaited(e.create('New.md'));
        async.flushMicrotasks();
        batch.complete(NotesBatchRes(notes: [note('n1', version: 5, body: 'five')], missing: const [], deferred: const []));
        async.flushMicrotasks();
        expect(e.tree!.notes.map((n) => (n.id, n.version)), containsAll([('n1', 6), ('r1', 1)]));
        Note? n1;
        e.readNote('n1').then((n) => n1 = n);
        async.flushMicrotasks();
        expect((n1!.version, n1!.body), (6, 'six'));
        expect(events.whereType<NoteChanged>(), isEmpty);
        LocalTree? held;
        store.readTree().then((t) => held = t);
        async.flushMicrotasks();
        expect(held!.have['n1'], 6);
        expect(held!.tree.notes.map((n) => n.id), contains('r1'));
        e.dispose();
      });
    });

    test('a tree request answered before our save keeps the saved version', () {
      fakeAsync((async) {
        setServer([note('n1', version: 5, body: 'five')]);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        // The tree request is in flight while a save makes version 6.
        final tree = Completer<TreeFetch>();
        when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((_) => tree.future);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 5, 'six')).thenAnswer((_) async => Saved(meta('n1', version: 6)));
        unawaited(e.save('n1', 5, 'six'));
        async.flushMicrotasks();
        clearInteractions(api);
        tree.complete(TreeChanged(Tree(folders: const [], notes: [meta('n1', version: 5)]), '"e2"'));
        async.flushMicrotasks();
        expect(e.tree!.notes.single.version, 6);
        verifyNever(() => api.notesBatch(any(), any()));
        Note? n1;
        e.readNote('n1').then((n) => n1 = n);
        async.flushMicrotasks();
        expect((n1!.version, n1!.body), (6, 'six'));
        e.dispose();
      });
    });
  });

  group('online / offline', () {
    test('polls every 30 s while active, not while inactive; activating syncs at once', () {
      fakeAsync((async) {
        setServer([note('n1')]);
        final e = engine();
        open(async, e);
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
        e.setActive(true);
        async.flushMicrotasks();
        verify(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        async.elapse(const Duration(seconds: 29));
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
        async.elapse(const Duration(seconds: 1));
        verify(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        e.setActive(false);
        async.elapse(const Duration(minutes: 5));
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
        e.setActive(true); // resume
        async.flushMicrotasks();
        verify(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        e.dispose();
        async.elapse(const Duration(minutes: 5));
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
      });
    });

    test('network failures go offline and retry with backoff; success goes online again', () {
      fakeAsync((async) {
        when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
        final e = engine();
        final statuses = <SyncStatus>[];
        e.statuses.listen(statuses.add);
        open(async, e);
        e.setActive(true);
        async.flushMicrotasks();
        expect(e.status.online, isFalse);
        verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        // 5 s, then 10 s, then 20 s...
        async.elapse(const Duration(seconds: 5));
        verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        async.elapse(const Duration(seconds: 9));
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
        async.elapse(const Duration(seconds: 1));
        verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        // ...capped at a minute.
        async.elapse(const Duration(minutes: 10));
        final n = verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).callCount;
        expect(n, inInclusiveRange(9, 11));
        stubServer();
        setServer([note('n1')]);
        async.elapse(const Duration(seconds: 60));
        expect(e.status.online, isTrue);
        expect(statuses.any((s) => !s.online), isTrue);
        // Back to the normal 30 s poll.
        clearInteractions(api);
        async.elapse(const Duration(seconds: 30));
        verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        e.dispose();
      });
    });

    test('server errors back off but do not mean offline', () {
      fakeAsync((async) {
        when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(ApiException(503, 'x'));
        final e = engine();
        open(async, e);
        e.setActive(true);
        async.flushMicrotasks();
        expect(e.status.online, isTrue);
        expect(e.status.error, isA<ApiException>());
        clearInteractions(api);
        async.elapse(const Duration(seconds: 5));
        verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        e.dispose();
      });
    });

    test('concurrent syncNow calls share one run', () {
      fakeAsync((async) {
        setServer([note('n1')]);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        unawaited(e.syncNow());
        unawaited(e.syncNow());
        async.flushMicrotasks();
        // One run, plus at most one follow-up for calls made while it ran.
        final n = verify(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch'))).callCount;
        expect(n, lessThanOrEqualTo(2));
        e.dispose();
      });
    });

    test('an unauthorized poll stops polling', () {
      fakeAsync((async) {
        when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(UnauthorizedException());
        final e = engine();
        open(async, e);
        e.setActive(true);
        async.flushMicrotasks();
        clearInteractions(api);
        async.elapse(const Duration(minutes: 5));
        verifyNever(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')));
        e.dispose();
      });
    });
  });

  group('saves', () {
    setUp(() {
      setServer([note('n1', version: 3, body: 'server')]);
    });

    test('online: PUT with If-Match, the local copy follows', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', 3, 'new')).thenAnswer((_) async => Saved(meta('n1', version: 4)));
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        WriteResult? r;
        e.save('n1', 3, 'new').then((x) => r = x);
        async.flushMicrotasks();
        expect((r as Saved).meta.version, 4);
        expect(e.status.pending, 0);
        Note? local;
        e.readNote('n1').then((n) => local = n);
        async.flushMicrotasks();
        expect((local!.body, local!.version), ('new', 4));
        e.dispose();
      });
    });

    test('online conflict comes back as a Conflict result', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', 3, 'new'))
            .thenAnswer((_) async => Conflict(note('n1', version: 5, body: 'theirs')));
        final e = engine();
        open(async, e);
        WriteResult? r;
        e.save('n1', 3, 'new').then((x) => r = x);
        async.flushMicrotasks();
        expect((r as Conflict).current.body, 'theirs');
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('a network failure queues the save: Saved at the same version, offline, 1 waiting', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', 3, 'new')).thenThrow(offline);
        final e = engine();
        open(async, e);
        WriteResult? r;
        e.save('n1', 3, 'new').then((x) => r = x);
        async.flushMicrotasks();
        expect((r as Saved).meta.version, 3);
        expect(e.status.online, isFalse);
        expect(e.status.pending, 1);
        expect(e.hasPending('n1'), isTrue);
        List<OutboxEntry>? box;
        store.readOutbox().then((b) => box = b);
        async.flushMicrotasks();
        final s = box!.single as SaveEntry;
        expect((s.noteId, s.baseVersion, s.body), ('n1', 3, 'new'));
        e.dispose();
      });
    });

    test('offline saves coalesce (first base, last body) and replay as one PUT', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', any(), any())).thenThrow(offline);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        unawaited(e.save('n1', 3, 'one'));
        async.flushMicrotasks();
        unawaited(e.save('n1', 3, 'two'));
        unawaited(e.save('n1', 3, 'three'));
        async.flushMicrotasks();
        expect(e.status.pending, 1);
        verify(() => api.saveNote('v1', 'n1', 3, 'one')).called(1);
        // Offline: the later saves never hit the network.
        verifyNever(() => api.saveNote('v1', 'n1', 3, 'two'));
        Note? local;
        e.readNote('n1').then((n) => local = n);
        async.flushMicrotasks();
        expect((local!.body, local!.version), ('three', 3));

        when(() => api.saveNote('v1', 'n1', 3, 'three')).thenAnswer((_) async => Saved(meta('n1', version: 4)));
        setServer([note('n1', version: 4, body: 'three')], etag: '"e2"');
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'n1', 3, 'three')).called(1);
        expect(e.status.pending, 0);
        expect(e.status.online, isTrue);
        final saved = events.whereType<NoteSaved>().single;
        expect((saved.noteId, saved.meta.version, saved.body), ('n1', 4, 'three'));
        e.dispose();
      });
    });

    test('while a note has a waiting entry, saves join it even when online', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', 3, 'one')).thenThrow(offline);
        final e = engine();
        open(async, e);
        unawaited(e.save('n1', 3, 'one'));
        async.flushMicrotasks();
        final put = Completer<WriteResult>();
        when(() => api.saveNote('v1', 'n1', 3, 'one')).thenAnswer((_) => put.future);
        unawaited(e.syncNow()); // replay starts, PUT 'one' in flight
        async.flushMicrotasks();
        WriteResult? r;
        e.save('n1', 3, 'two').then((x) => r = x); // typed meanwhile
        async.flushMicrotasks();
        expect((r as Saved).meta.version, 3);
        when(() => api.saveNote('v1', 'n1', 4, 'two')).thenAnswer((_) async => Saved(meta('n1', version: 5)));
        put.complete(Saved(meta('n1', version: 4)));
        async.flushMicrotasks();
        // The rest goes out against the version the first PUT produced.
        verify(() => api.saveNote('v1', 'n1', 4, 'two')).called(1);
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('a replayed save that gets through means online at once, mid-run', () {
      fakeAsync((async) {
        setServer([note('n1', version: 3), note('n2', version: 1)]);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.saveNote('v1', any(), any(), any())).thenThrow(offline);
        unawaited(e.save('n1', 3, 'a'));
        async.flushMicrotasks();
        unawaited(e.save('n2', 1, 'b'));
        async.flushMicrotasks();
        expect(e.status.online, isFalse);
        final slow = Completer<WriteResult>();
        when(() => api.saveNote('v1', 'n1', 3, 'a')).thenAnswer((_) async => Saved(meta('n1', version: 4)));
        when(() => api.saveNote('v1', 'n2', 1, 'b')).thenAnswer((_) => slow.future);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(e.status.online, isTrue);
        expect(e.status.syncing, isTrue);
        expect(e.status.pending, 1);
        slow.complete(Saved(meta('n2', version: 2)));
        async.flushMicrotasks();
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('a 409 on replay becomes a waiting conflict; it is never overwritten or replayed', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenThrow(offline);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.save('n1', 3, 'mine'));
        async.flushMicrotasks();
        final theirs = note('n1', version: 6, body: 'theirs');
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenAnswer((_) async => Conflict(theirs));
        setServer([theirs], etag: '"e2"');
        unawaited(e.syncNow());
        async.flushMicrotasks();
        final c = events.whereType<NoteConflict>().single;
        expect((c.noteId, c.local, c.server.version), ('n1', 'mine', 6));
        expect(e.conflictFor('n1')!.local, 'mine');
        expect(e.conflictFor('n1')!.server.body, 'theirs');
        expect(e.status.pending, 1);
        expect(e.status.conflicts, 1);
        clearInteractions(api);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verifyNever(() => api.saveNote(any(), any(), any(), any()));

        // Keep mine: a save with the server's version replaces the waiting conflict.
        when(() => api.saveNote('v1', 'n1', 6, 'mine')).thenAnswer((_) async => Saved(meta('n1', version: 7)));
        unawaited(e.save('n1', 6, 'mine'));
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'n1', 6, 'mine')).called(1);
        expect(e.conflictFor('n1'), isNull);
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('take theirs drops the waiting conflict', () {
      fakeAsync((async) {
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenThrow(offline);
        final e = engine();
        open(async, e);
        unawaited(e.save('n1', 3, 'mine'));
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 3, 'mine'))
            .thenAnswer((_) async => Conflict(note('n1', version: 6, body: 'theirs')));
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(e.conflictFor('n1'), isNotNull);
        unawaited(e.dropConflict('n1'));
        async.flushMicrotasks();
        expect(e.conflictFor('n1'), isNull);
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('a save replayed onto a note deleted meanwhile is kept as a new note', () {
      fakeAsync((async) {
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenThrow(offline);
        unawaited(e.save('n1', 3, 'mine'));
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenThrow(NotFoundException(404, 'not_found'));
        when(() => api.createNote('v1', 'n1.md', body: 'mine'))
            .thenAnswer((_) async => note('r1', version: 1, body: 'mine'));
        setServer([], etag: '"e2"');
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.createNote('v1', 'n1.md', body: 'mine')).called(1);
        final remap = events.whereType<NoteRemapped>().single;
        expect((remap.oldId, remap.note.id), ('n1', 'r1'));
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('a deleted-meanwhile save keeps the right entry and the latest text when the outbox moves during the PUT', () {
      fakeAsync((async) {
        setServer([note('n0'), note('n1', version: 3)]);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        // n0: a conflict waiting for the user (skipped by replay); n1: an offline save.
        when(() => api.saveNote('v1', any(), any(), any())).thenThrow(offline);
        unawaited(e.save('n0', 1, 'zero'));
        async.flushMicrotasks();
        unawaited(e.save('n1', 3, 'mine'));
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n0', 1, 'zero')).thenAnswer((_) async => Conflict(note('n0', version: 2)));
        final put = Completer<WriteResult>();
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenAnswer((_) => put.future);
        when(() => api.createNote('v1', any(), body: any(named: 'body')))
            .thenAnswer((inv) async => note('r1', body: inv.namedArguments[#body] as String));
        setServer([note('n0', version: 2)], etag: '"e2"');
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(e.conflictFor('n0'), isNotNull);
        // While n1's PUT is out: the n0 conflict is dropped and more is typed.
        unawaited(e.dropConflict('n0'));
        unawaited(e.save('n1', 3, 'mine, more'));
        async.flushMicrotasks();
        put.completeError(NotFoundException(404, 'not_found'));
        async.flushMicrotasks();
        verify(() => api.createNote('v1', 'n1.md', body: 'mine, more')).called(1);
        expect(e.status.pending, 0);
        expect(e.status.error, isNull);
        e.dispose();
      });
    });

    test('other API errors keep the entry waiting and let later entries go', () {
      fakeAsync((async) {
        setServer([note('n1', version: 3), note('n2', version: 1)]);
        when(() => api.saveNote('v1', any(), any(), any())).thenThrow(offline);
        final e = engine();
        open(async, e);
        unawaited(e.save('n1', 3, 'a'));
        async.flushMicrotasks();
        unawaited(e.save('n2', 1, 'b'));
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 3, 'a')).thenThrow(ForbiddenException(403, 'forbidden'));
        when(() => api.saveNote('v1', 'n2', 1, 'b')).thenAnswer((_) async => Saved(meta('n2', version: 2)));
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'n2', 1, 'b')).called(1);
        expect(e.status.pending, 1);
        expect(e.hasPending('n1'), isTrue);
        expect(e.status.error, isA<ForbiddenException>());
        e.dispose();
      });
    });
  });

  group('refused for good (400/403/413)', () {
    VaultSync queued(FakeAsync async, Object refusal) {
      setServer([note('n1', version: 3, body: 'server')]);
      final e = engine();
      open(async, e);
      unawaited(e.syncNow());
      async.flushMicrotasks();
      when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenThrow(offline);
      unawaited(e.save('n1', 3, 'mine'));
      async.flushMicrotasks();
      when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenThrow(refusal);
      unawaited(e.syncNow());
      async.flushMicrotasks();
      return e;
    }

    for (final (status, refusal) in [
      (403, ForbiddenException(403, 'forbidden')),
      (400, ApiException(400, 'invalid_body')),
      (413, ApiException(413, 'too_large')),
    ]) {
      test('$status: the entry is marked failed, kept on disk, and never retried', () {
        fakeAsync((async) {
          final e = queued(async, refusal);
          expect(e.status.failed, 1);
          expect(e.status.pending, 1);
          final f = e.failureFor('n1')!;
          expect((f.failure.status, f.body, f.isCreate), (status, 'mine', false));
          List<OutboxEntry>? stored;
          store.readOutbox().then((o) => stored = o);
          async.flushMicrotasks();
          expect((stored!.single as SaveEntry).failure!.status, status);
          clearInteractions(api);
          unawaited(e.syncNow());
          async.elapse(const Duration(minutes: 2));
          verifyNever(() => api.saveNote(any(), any(), any(), any()));
          e.dispose();
        });
      });
    }

    test('new edits never join a failed entry', () {
      fakeAsync((async) {
        final e = queued(async, ForbiddenException(403, 'forbidden'));
        Object? err;
        e.save('n1', 3, 'more').then<void>((_) {}, onError: (Object x) => err = x);
        async.flushMicrotasks();
        expect(err, isA<NoteSyncFailed>());
        expect(e.failureFor('n1')!.body, 'mine');
        e.dispose();
      });
    });

    test('discard drops the entry; the note reads as the server copy again', () {
      fakeAsync((async) {
        final e = queued(async, ApiException(413, 'too_large'));
        unawaited(e.discardFailed('n1'));
        async.flushMicrotasks();
        expect(e.failureFor('n1'), isNull);
        expect(e.status.pending, 0);
        expect(e.status.failed, 0);
        Note? n;
        e.readNote('n1').then((x) => n = x);
        async.flushMicrotasks();
        expect(n!.body, 'server');
        e.dispose();
      });
    });

    test('server errors (5xx) are retried on the next run', () {
      fakeAsync((async) {
        final e = queued(async, ApiException(503, 'busy'));
        expect(e.status.failed, 0);
        clearInteractions(api);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'n1', 3, 'mine')).called(1);
        e.dispose();
      });
    });

    test('a create refused for good is marked failed too', () {
      fakeAsync((async) {
        final e = engine();
        open(async, e);
        when(() => api.createNote('v1', 'New.md', body: 'x')).thenThrow(offline);
        unawaited(e.create('New.md', body: 'x'));
        async.flushMicrotasks();
        final temp = e.tree!.notes.single.id;
        when(() => api.createNote('v1', 'New.md', body: 'x')).thenThrow(ForbiddenException(403, 'forbidden'));
        unawaited(e.syncNow());
        async.flushMicrotasks();
        final f = e.failureFor(temp)!;
        expect((f.isCreate, f.body), (true, 'x'));
        unawaited(e.discardFailed(temp));
        async.flushMicrotasks();
        expect(e.tree?.notes ?? const [], isEmpty);
        e.dispose();
      });
    });
  });

  group('creates', () {
    test('online: POST at once', () {
      fakeAsync((async) {
        when(() => api.createNote('v1', 'New.md', body: 'x')).thenAnswer((_) async => note('r1', path: 'New.md', body: 'x'));
        final e = engine();
        open(async, e);
        Note? n;
        e.create('New.md', body: 'x').then((x) => n = x);
        async.flushMicrotasks();
        expect(n!.id, 'r1');
        expect(e.tree!.notes.map((m) => m.id), contains('r1'));
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('online path_taken is passed on', () {
      fakeAsync((async) {
        when(() => api.createNote('v1', 'New.md', body: null)).thenThrow(PathTakenException(409, 'path_taken'));
        final e = engine();
        open(async, e);
        Object? err;
        e.create('New.md').then<void>((_) {}, onError: (Object x) {
          err = x;
        });
        async.flushMicrotasks();
        expect(err, isA<PathTakenException>());
        e.dispose();
      });
    });

    test('offline: a temp note appears in the tree, edits join the create, replay remaps', () {
      fakeAsync((async) {
        setServer([note('n1')]);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.createNote('v1', 'Journal/Day.md', body: 'start')).thenThrow(offline);
        Note? temp;
        e.create('Journal/Day.md', body: 'start').then((x) => temp = x);
        async.flushMicrotasks();
        expect(isTempId(temp!.id), isTrue);
        expect(temp!.path, 'Journal/Day.md');
        expect(e.tree!.notes.map((n) => n.path), contains('Journal/Day.md'));
        expect(e.status.pending, 1);

        // Edits to the temp note go into the create.
        WriteResult? r;
        e.save(temp!.id, temp!.version, 'start and more').then((x) => r = x);
        async.flushMicrotasks();
        expect(r, isA<Saved>());
        expect(e.status.pending, 1);
        Note? read;
        e.readNote(temp!.id).then((n) => read = n);
        async.flushMicrotasks();
        expect(read!.body, 'start and more');

        // Back online: the name was taken meanwhile, twice.
        when(() => api.createNote('v1', 'Journal/Day.md', body: 'start and more'))
            .thenThrow(PathTakenException(409, 'path_taken'));
        when(() => api.createNote('v1', 'Journal/Day 2.md', body: 'start and more'))
            .thenThrow(PathTakenException(409, 'path_taken'));
        when(() => api.createNote('v1', 'Journal/Day 3.md', body: 'start and more'))
            .thenAnswer((_) async => note('r9', path: 'Journal/Day 3.md', body: 'start and more'));
        unawaited(e.syncNow());
        async.flushMicrotasks();
        verify(() => api.createNote('v1', 'Journal/Day 3.md', body: 'start and more')).called(1);
        final remap = events.whereType<NoteRemapped>().single;
        expect((remap.oldId, remap.note.id, remap.note.path), (temp!.id, 'r9', 'Journal/Day 3.md'));
        expect(e.status.pending, 0);
        expect(e.resolveId(temp!.id), 'r9');

        // A late save under the temp id lands on the real note.
        when(() => api.saveNote('v1', 'r9', 1, 'late')).thenAnswer((_) async => Saved(meta('r9', version: 2)));
        unawaited(e.save(temp!.id, 0, 'late'));
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'r9', 1, 'late')).called(1);
        e.dispose();
      });
    });

    test('an edit typed while the create is in flight is saved right after it', () {
      fakeAsync((async) {
        when(() => api.createNote('v1', 'A.md', body: '')).thenThrow(offline);
        final e = engine();
        open(async, e);
        Note? temp;
        e.create('A.md', body: '').then((x) => temp = x);
        async.flushMicrotasks();
        final post = Completer<Note>();
        when(() => api.createNote('v1', 'A.md', body: '')).thenAnswer((_) => post.future);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        unawaited(e.save(temp!.id, 0, 'typed'));
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'r1', 1, 'typed')).thenAnswer((_) async => Saved(meta('r1', version: 2)));
        post.complete(note('r1', path: 'A.md', body: ''));
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'r1', 1, 'typed')).called(1);
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('offline: a path already in the local tree is taken', () {
      fakeAsync((async) {
        setServer([note('n1', path: 'Taken.md')]);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.createNote('v1', any(), body: any(named: 'body'))).thenThrow(offline);
        Object? err;
        e.create('taken.md').then<void>((_) {}, onError: (Object x) {
          err = x;
        });
        async.flushMicrotasks();
        expect(err, isA<PathTakenException>());
        e.dispose();
      });
    });

    test('text of existing notes replays before notes created offline (phases)', () {
      fakeAsync((async) {
        setServer([note('n1', version: 2)]);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        when(() => api.createNote('v1', any(), body: any(named: 'body'))).thenThrow(offline);
        when(() => api.saveNote('v1', any(), any(), any())).thenThrow(offline);
        unawaited(e.create('B.md', body: 'b'));
        async.flushMicrotasks();
        unawaited(e.save('n1', 2, 'x'));
        async.flushMicrotasks();
        final order = <String>[];
        when(() => api.createNote('v1', 'B.md', body: 'b')).thenAnswer((_) async {
          order.add('create');
          return note('r1', path: 'B.md', body: 'b');
        });
        when(() => api.saveNote('v1', 'n1', 2, 'x')).thenAnswer((_) async {
          order.add('save');
          return Saved(meta('n1', version: 3));
        });
        unawaited(e.syncNow());
        async.flushMicrotasks();
        expect(order, ['save', 'create']);
        e.dispose();
      });
    });
  });

  group('records keep basePath, path and deleted (F1 fixes)', () {
    setUp(() {
      setServer([note('n1', version: 3, body: 'server')]);
      // Follow-up sends end the run (no network), so each test sees the state it set up.
      when(() => api.saveNote('v1', 'n1', any(), any(), path: 'Moved.md')).thenThrow(offline);
      when(() => api.deleteNote('v1', 'n1', version: any(named: 'version'))).thenThrow(offline);
    });

    test('a save queued over a create that just posted has the created path as basePath', () {
      fakeAsync((async) {
        when(() => api.createNote('v1', 'A.md', body: '')).thenThrow(offline);
        final e = engine();
        open(async, e);
        Note? temp;
        e.create('A.md', body: '').then((x) => temp = x);
        async.flushMicrotasks();
        final post = Completer<Note>();
        when(() => api.createNote('v1', 'A.md', body: '')).thenAnswer((_) => post.future);
        when(() => api.saveNote('v1', 'r1', 1, 'typed')).thenThrow(offline);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        unawaited(e.save(temp!.id, 0, 'typed'));
        async.flushMicrotasks();
        post.complete(note('r1', path: 'A.md', body: ''));
        async.flushMicrotasks();
        final s = stored(async).single as SaveEntry;
        expect((s.noteId, s.basePath, s.body), ('r1', 'A.md', 'typed'));
        e.dispose();
      });
    });

    test('an offline save of a note not in the tree takes its stored path, else Recovered note.md', () {
      fakeAsync((async) {
        store.writeNotes([note('n9', path: 'Q/n9.md')]);
        async.flushMicrotasks();
        when(() => api.saveNote('v1', any(), any(), any())).thenThrow(offline);
        final e = engine();
        open(async, e);
        unawaited(e.save('n9', 1, 'x'));
        async.flushMicrotasks();
        unawaited(e.save('n8', 1, 'y'));
        async.flushMicrotasks();
        final box = stored(async).cast<SaveEntry>();
        expect([for (final s in box) (s.noteId, s.basePath)], [('n9', 'Q/n9.md'), ('n8', 'Recovered note.md')]);
        e.dispose();
      });
    });

    test('a replayed save that conflicts keeps its pending path', () {
      fakeAsync((async) {
        seed(async, [const SaveEntry(noteId: 'n1', baseVersion: 3, basePath: 'n1.md', body: 'mine', path: 'Moved.md')]);
        final theirs = note('n1', version: 6, body: 'theirs');
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenAnswer((_) async => Conflict(theirs));
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        final s = stored(async).single as SaveEntry;
        expect((s.body, s.path, s.conflict?.version), ('mine', 'Moved.md', 6));
        e.dispose();
      });
    });

    test('a replayed save that conflicts keeps a delete made while it was sent', () {
      fakeAsync((async) {
        seed(async, [const SaveEntry(noteId: 'n1', baseVersion: 3, basePath: 'n1.md', body: 'mine')]);
        final put = Completer<WriteResult>();
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenAnswer((_) => put.future);
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        store.updateOutbox((l) => [for (final x in l) (x as SaveEntry).copyWith(deleted: true)]);
        async.flushMicrotasks();
        put.complete(Conflict(note('n1', version: 6, body: 'theirs')));
        async.flushMicrotasks();
        final s = stored(async).single as SaveEntry;
        expect((s.deleted, s.conflict?.version), (true, 6));
        e.dispose();
      });
    });

    test('a replayed save that gets through keeps a pending path, rebased on the new version', () {
      fakeAsync((async) {
        seed(async, [const SaveEntry(noteId: 'n1', baseVersion: 3, basePath: 'n1.md', body: 'mine', path: 'Moved.md')]);
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenAnswer((_) async => Saved(meta('n1', version: 4)));
        final e = engine();
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        final s = stored(async).single as SaveEntry;
        expect((s.body, s.path, s.baseVersion, s.basePath), (null, 'Moved.md', 4, 'n1.md'));
        e.dispose();
      });
    });

    test('a 404 on a record deleted while it was sent is gone, not recreated', () {
      fakeAsync((async) {
        seed(async, [const SaveEntry(noteId: 'n1', baseVersion: 3, basePath: 'n1.md', body: 'mine')]);
        final put = Completer<WriteResult>();
        when(() => api.saveNote('v1', 'n1', 3, 'mine')).thenAnswer((_) => put.future);
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        store.updateOutbox((l) => [for (final x in l) (x as SaveEntry).copyWith(deleted: true)]);
        async.flushMicrotasks();
        put.completeError(NotFoundException(404, 'not_found'));
        async.flushMicrotasks();
        verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
        expect(stored(async), isEmpty);
        expect(events.whereType<NoteGone>().single.noteId, 'n1');
        e.dispose();
      });
    });

    test('keep mine over a waiting conflict keeps its pending path', () {
      fakeAsync((async) {
        final theirs = note('n1', version: 6, body: 'theirs');
        seed(async, [
          SaveEntry(noteId: 'n1', baseVersion: 3, basePath: 'n1.md', body: 'mine', path: 'Moved.md', conflict: theirs),
        ]);
        when(() => api.saveNote('v1', 'n1', 6, 'mine')).thenThrow(offline);
        final e = engine();
        open(async, e);
        unawaited(e.save('n1', 6, 'mine'));
        async.flushMicrotasks();
        final s = stored(async).single as SaveEntry;
        expect((s.body, s.path, s.baseVersion, s.conflict), ('mine', 'Moved.md', 6, null));
        e.dispose();
      });
    });
  });

  group('structure replay', () {
    setUp(() {
      setServer([note('a', version: 3, body: 'a-body', path: 'A.md'), note('b', version: 2, body: 'b-body', path: 'B.md')]);
    });

    /// An engine holding the server's notes.
    VaultSync started(FakeAsync async, [List<SyncEvent>? events]) {
      final e = engine();
      if (events != null) e.events.listen(events.add);
      open(async, e);
      unawaited(e.syncNow());
      async.flushMicrotasks();
      return e;
    }

    void sync(FakeAsync async, VaultSync e) {
      unawaited(e.syncNow());
      async.flushMicrotasks();
    }

    Note? held(FakeAsync async, VaultSync e, String id) {
      Note? n;
      e.readNote(id).then((x) => n = x);
      async.flushMicrotasks();
      return n;
    }

    group('a delete or text queued while a move is sent keeps its base (F2 fix)', () {
      Future<void> queueDelete() => store.updateOutbox((l) => withDelete(l, 'a', baseVersion: 3, basePath: 'A.md'));
      Future<void> queueText() => store.updateOutbox(
          (l) => [for (final x in l) x is SaveEntry && x.noteId == 'a' ? x.copyWith(body: 'mine') : x]);
      final theirs4 = note('a', version: 4, body: 'theirs', path: 'A.md');

      void firstMoveConflicts(Future<void> Function() queue) {
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md')).thenAnswer((_) async {
          await queue();
          return Conflict(theirs4);
        });
      }

      test('delete queued meanwhile, retried move goes through: the delete stays on the old base', () {
        fakeAsync((async) {
          final events = <SyncEvent>[];
          final e = started(async, events);
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
          firstMoveConflicts(queueDelete);
          when(() => api.saveNote('v1', 'a', 4, 'theirs', path: 'A2.md'))
              .thenAnswer((_) async => Saved(meta('a', version: 5, path: 'A2.md')));
          final kept = note('a', version: 5, body: 'theirs', path: 'A2.md');
          when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) async => Conflict(kept));
          sync(async, e);
          sync(async, e);
          verify(() => api.deleteNote('v1', 'a', version: 3)).called(1);
          verifyNever(() => api.deleteNote('v1', 'a', version: 5));
          expect(events.whereType<NoteKept>().single.note.version, 5);
          expect(stored(async), isEmpty);
          e.dispose();
        });
      });

      test('delete queued meanwhile, move conflicts twice: the delete stays on the old base', () {
        fakeAsync((async) {
          final events = <SyncEvent>[];
          final e = started(async, events);
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
          firstMoveConflicts(queueDelete);
          final theirs5 = note('a', version: 5, body: 'theirs 2', path: 'A.md');
          when(() => api.saveNote('v1', 'a', 4, 'theirs', path: 'A2.md')).thenAnswer((_) async => Conflict(theirs5));
          sync(async, e);
          final s = stored(async).single as SaveEntry;
          expect((s.baseVersion, s.deleted), (3, true));
          when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) async => Conflict(theirs5));
          sync(async, e);
          verify(() => api.deleteNote('v1', 'a', version: 3)).called(1);
          verifyNever(() => api.deleteNote('v1', 'a', version: 5));
          expect(events.whereType<NoteKept>().single.note.version, 5);
          expect(stored(async), isEmpty);
          e.dispose();
        });
      });

      test('text typed meanwhile, retried move goes through: the text conflicts, never overwrites', () {
        fakeAsync((async) {
          final events = <SyncEvent>[];
          final e = started(async, events);
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
          firstMoveConflicts(queueText);
          when(() => api.saveNote('v1', 'a', 4, 'theirs', path: 'A2.md'))
              .thenAnswer((_) async => Saved(meta('a', version: 5, path: 'A2.md')));
          final current = note('a', version: 5, body: 'theirs', path: 'A2.md');
          when(() => api.saveNote('v1', 'a', 3, 'mine')).thenAnswer((_) async => Conflict(current));
          sync(async, e);
          sync(async, e);
          verify(() => api.saveNote('v1', 'a', 3, 'mine')).called(1);
          verifyNever(() => api.saveNote('v1', 'a', 5, 'mine'));
          expect(events.whereType<NoteConflict>().single.local, 'mine');
          expect(e.conflictFor('a')!.local, 'mine');
          // The editor holds unsent text: it isn't told the server's text replaced it.
          expect(events.whereType<NoteChanged>(), isEmpty);
          e.dispose();
        });
      });

      test('text typed meanwhile, move conflicts twice: the text conflicts, never overwrites', () {
        fakeAsync((async) {
          final events = <SyncEvent>[];
          final e = started(async, events);
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
          firstMoveConflicts(queueText);
          final theirs5 = note('a', version: 5, body: 'theirs 2', path: 'A.md');
          when(() => api.saveNote('v1', 'a', 4, 'theirs', path: 'A2.md')).thenAnswer((_) async => Conflict(theirs5));
          sync(async, e);
          final s = stored(async).single as SaveEntry;
          expect((s.baseVersion, s.body), (3, 'mine'));
          when(() => api.saveNote('v1', 'a', 3, 'mine')).thenAnswer((_) async => Conflict(theirs5));
          // Its move then goes on with the text waiting (moving the server's note).
          when(() => api.saveNote('v1', 'a', 5, 'theirs 2', path: 'A2.md'))
              .thenAnswer((_) async => Saved(meta('a', version: 6, path: 'A2.md')));
          sync(async, e);
          verify(() => api.saveNote('v1', 'a', 3, 'mine')).called(1);
          verifyNever(() => api.saveNote('v1', 'a', 5, 'mine'));
          expect(events.whereType<NoteConflict>().single.local, 'mine');
          expect(e.conflictFor('a')!.local, 'mine');
          e.dispose();
        });
      });

      for (final viaGet in [false, true]) {
        test('a 404 in phase 4 (${viaGet ? 'fetching the note' : 'the PUT'}) means online', () {
          fakeAsync((async) {
            final e = started(async);
            // A base newer than held makes the move fetch the note first.
            seed(async, [SaveEntry(noteId: 'a', baseVersion: viaGet ? 9 : 3, basePath: 'A.md', path: 'A2.md')]);
            when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
            sync(async, e);
            expect(e.status.online, isFalse);
            when(() => api.getNote('v1', 'a')).thenThrow(NotFoundException(404, 'not_found'));
            when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md'))
                .thenThrow(NotFoundException(404, 'not_found'));
            unawaited(e.replayNow()); // no pull: only the answered request says online
            async.flushMicrotasks();
            expect(e.status.online, isTrue);
            expect(stored(async), isEmpty);
            e.dispose();
          });
        });
      }
    });

    test('own rename replays after the text of a note linking to it', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [
          const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md'),
          const SaveEntry(noteId: 'b', baseVersion: 2, basePath: 'B.md', body: 'see [[A]]'),
        ]);
        final order = <String>[];
        when(() => api.saveNote('v1', 'b', 2, 'see [[A]]')).thenAnswer((_) async {
          order.add('b text');
          return Saved(meta('b', version: 3, path: 'B.md'));
        });
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md')).thenAnswer((_) async {
          order.add('a move');
          return Saved(meta('a', version: 4, path: 'A2.md'));
        });
        sync(async, e);
        expect(order, ['b text', 'a move']);
        expect(stored(async), isEmpty);
        final m = events.whereType<NoteMoved>().single;
        expect((m.noteId, m.path, m.requested), ('a', 'A2.md', 'A2.md'));
        e.dispose();
      });
    });

    test('delete of a note changed elsewhere keeps it and emits kept', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', deleted: true)]);
        final theirs = note('a', version: 5, body: 'theirs', path: 'A.md');
        when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) async => Conflict(theirs));
        sync(async, e);
        expect(stored(async), isEmpty);
        expect(events.whereType<NoteKept>().single.note.version, 5);
        expect(events.whereType<NoteGone>(), isEmpty);
        expect(held(async, e, 'a')!.body, 'theirs');
        e.dispose();
      });
    });

    test('delete of a note already gone is done', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [
          const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', deleted: true),
          const SaveEntry(noteId: 'b', baseVersion: 2, basePath: 'B.md', deleted: true, body: 'unsent'),
        ]);
        when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) async => const Deleted());
        when(() => api.deleteNote('v1', 'b', version: 2)).thenThrow(NotFoundException(404, 'not_found'));
        setServer([], etag: '"e2"');
        sync(async, e);
        expect(stored(async), isEmpty);
        expect(events.whereType<NoteGone>().map((g) => g.noteId).toSet(), {'a', 'b'});
        expect(e.tree!.notes, isEmpty);
        Note? local;
        store.readNote('a').then((n) => local = n);
        async.flushMicrotasks();
        expect(local, isNull);
        e.dispose();
      });
    });

    group('undo and text while a delete is being sent (F3 fix)', () {
      test('undo while the DELETE is out returns false; the delete goes through', () {
        fakeAsync((async) {
          final events = <SyncEvent>[];
          final e = started(async, events);
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', deleted: true)]);
          final out = Completer<WriteResult>();
          when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) => out.future);
          unawaited(e.syncNow());
          async.flushMicrotasks();
          verify(() => api.deleteNote('v1', 'a', version: 3)).called(1);
          bool? undone;
          e.undoTrash('a').then((x) => undone = x);
          async.flushMicrotasks();
          expect(undone, isFalse);
          out.complete(const Deleted());
          async.flushMicrotasks();
          expect(stored(async), isEmpty);
          expect(events.whereType<NoteGone>().single.noteId, 'a');
          e.dispose();
        });
      });

      test('undo can\'t slip between the delete check and the send (round A)', () {
        fakeAsync((async) {
          final gated = GatedStore(store);
          final events = <SyncEvent>[];
          final e = VaultSync(api: api, store: gated, vaultId: 'v1');
          e.events.listen(events.add);
          open(async, e);
          unawaited(e.syncNow());
          async.flushMicrotasks();
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', deleted: true)]);
          final out = Completer<WriteResult>();
          when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) => out.future);
          // Undo checks, then its write waits; the replay runs meanwhile.
          gated.arm();
          bool? undone;
          e.undoTrash('a').then((x) => undone = x);
          async.flushMicrotasks();
          unawaited(e.syncNow());
          async.flushMicrotasks();
          gated.release();
          async.flushMicrotasks();
          out.complete(const Deleted());
          async.flushMicrotasks();
          final sent = verify(() => api.deleteNote('v1', 'a', version: 3)).callCount;
          expect(undone, isNotNull);
          if (undone!) {
            // Taken back: nothing was sent, the note stays.
            expect(sent, 0);
            expect(events.whereType<NoteGone>(), isEmpty);
          } else {
            expect(sent, 1);
            expect(events.whereType<NoteGone>().single.noteId, 'a');
          }
          // Either way, never both "undone" and gone.
          expect(undone! && events.whereType<NoteGone>().isNotEmpty, isFalse);
          e.dispose();
        });
      });

      test('text typed while the DELETE is out survives (kept as a new note)', () {
        fakeAsync((async) {
          final events = <SyncEvent>[];
          final e = started(async, events);
          seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', deleted: true)]);
          final out = Completer<WriteResult>();
          when(() => api.deleteNote('v1', 'a', version: 3)).thenAnswer((_) => out.future);
          when(() => api.saveNote('v1', 'a', 3, 'typed')).thenThrow(NotFoundException(404, 'not_found'));
          final made = note('r1', body: 'typed', path: 'A.md');
          when(() => api.createNote('v1', 'A.md', body: 'typed')).thenAnswer((_) async => made);
          unawaited(e.syncNow());
          async.flushMicrotasks();
          e.save('a', 3, 'typed');
          async.flushMicrotasks();
          out.complete(const Deleted());
          async.flushMicrotasks();
          verify(() => api.createNote('v1', 'A.md', body: 'typed')).called(1);
          expect(events.whereType<NoteGone>(), isEmpty);
          expect(stored(async), isEmpty);
          e.dispose();
        });
      });
    });

    test('rename to a taken path is numbered and emits moved with requested', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'x.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'x.md')).thenThrow(PathTakenException(409, 'path_taken'));
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'x 2.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 4, path: 'x 2.md')));
        sync(async, e);
        final m = events.whereType<NoteMoved>().single;
        expect((m.path, m.requested), ('x 2.md', 'x.md'));
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('rename conflicting with a rename elsewhere drops ours', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md'))
            .thenAnswer((_) async => Conflict(note('a', version: 4, body: 'a-body', path: 'Other.md')));
        sync(async, e);
        expect(stored(async), isEmpty);
        verify(() => api.saveNote('v1', 'a', any(), any(), path: any(named: 'path'))).called(1);
        expect(events.whereType<NoteMoved>(), isEmpty);
        expect(held(async, e, 'a')!.path, 'Other.md');
        e.dispose();
      });
    });

    test('rename conflicting with an edit elsewhere retries on the current version', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md'))
            .thenAnswer((_) async => Conflict(note('a', version: 4, body: 'theirs', path: 'A.md')));
        when(() => api.saveNote('v1', 'a', 4, 'theirs', path: 'A2.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 5, path: 'A2.md')));
        sync(async, e);
        expect(stored(async), isEmpty);
        final n = held(async, e, 'a')!;
        expect((n.body, n.path, n.version), ('theirs', 'A2.md', 5));
        e.dispose();
      });
    });

    test('a rename conflicting twice is rebased and left for the next run', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md'))
            .thenAnswer((_) async => Conflict(note('a', version: 4, body: 'theirs', path: 'A.md')));
        when(() => api.saveNote('v1', 'a', 4, 'theirs', path: 'A2.md'))
            .thenAnswer((_) async => Conflict(note('a', version: 5, body: 'again', path: 'A.md')));
        sync(async, e);
        verify(() => api.saveNote('v1', 'a', any(), any(), path: any(named: 'path'))).called(2);
        final s = stored(async).single as SaveEntry;
        expect((s.baseVersion, s.basePath, s.path, s.conflict), (5, 'A.md', 'A2.md', null));
        e.dispose();
      });
    });

    test('a rename whose record has the fallback base path retries on the current version (R6)', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: recoveredPath, path: 'A2.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md'))
            .thenAnswer((_) async => Conflict(note('a', version: 4, body: 'a-body', path: 'A.md')));
        when(() => api.saveNote('v1', 'a', 4, 'a-body', path: 'A2.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 5, path: 'A2.md')));
        sync(async, e);
        verify(() => api.saveNote('v1', 'a', 4, 'a-body', path: 'A2.md')).called(1);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('a rename of a note gone from the server is dropped', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md')).thenThrow(NotFoundException(404, 'not_found'));
        sync(async, e);
        expect(stored(async), isEmpty);
        expect(e.status.error, isNull);
        e.dispose();
      });
    });

    test('edit + rename of one note sends two PUTs, text first', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', body: 'mine', path: 'A2.md')]);
        final order = <String>[];
        when(() => api.saveNote('v1', 'a', 3, 'mine')).thenAnswer((_) async {
          order.add('text');
          return Saved(meta('a', version: 4, path: 'A.md'));
        });
        when(() => api.saveNote('v1', 'a', 4, 'mine', path: 'A2.md')).thenAnswer((_) async {
          order.add('move');
          return Saved(meta('a', version: 5, path: 'A2.md'));
        });
        sync(async, e);
        expect(order, ['text', 'move']);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('rename replays while its text waits on a conflict', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', body: 'mine', path: 'A2.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'mine'))
            .thenAnswer((_) async => Conflict(note('a', version: 6, body: 'theirs', path: 'A.md')));
        when(() => api.saveNote('v1', 'a', 6, 'theirs', path: 'A2.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 7, path: 'A2.md')));
        sync(async, e);
        verify(() => api.saveNote('v1', 'a', 6, 'theirs', path: 'A2.md')).called(1);
        final s = stored(async).single as SaveEntry;
        expect((s.body, s.path, s.conflict?.version, s.conflict?.path, s.conflict?.body),
            ('mine', null, 7, 'A2.md', 'theirs'));
        expect(e.conflictFor('a')!.server.version, 7);
        // Keep mine over the renamed note: no second conflict.
        when(() => api.saveNote('v1', 'a', 7, 'mine')).thenAnswer((_) async => Saved(meta('a', version: 8, path: 'A2.md')));
        unawaited(e.save('a', 7, 'mine'));
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'a', 7, 'mine')).called(1);
        expect(e.status.pending, 0);
        e.dispose();
      });
    });

    test('a waiting conflict renamed elsewhere drops our rename and keeps the text waiting', () {
      fakeAsync((async) {
        final e = started(async);
        final theirs = note('a', version: 6, body: 'theirs', path: 'Other.md');
        seed(async, [
          SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', body: 'mine', path: 'A2.md', conflict: theirs),
        ]);
        sync(async, e);
        verifyNever(() => api.saveNote('v1', 'a', any(), any(), path: any(named: 'path')));
        final s = stored(async).single as SaveEntry;
        expect((s.body, s.path, s.conflict?.version), ('mine', null, 6));
        e.dispose();
      });
    });

    test('create renamed offline posts once at the final path', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async,
            withMove(const [CreateEntry(tempId: 'local:1', path: 'first.md', body: 'c')], 'local:1',
                baseVersion: 0, basePath: '', path: 'final.md'));
        when(() => api.createNote('v1', 'final.md', body: 'c'))
            .thenAnswer((_) async => note('r1', path: 'final.md', body: 'c'));
        sync(async, e);
        verify(() => api.createNote('v1', 'final.md', body: 'c')).called(1);
        verifyNever(() => api.createNote('v1', 'first.md', body: any(named: 'body')));
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('created then deleted offline sends nothing', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const CreateEntry(tempId: 'local:1', path: 'c.md', body: 'c', deleted: true)]);
        sync(async, e);
        verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('a note made and deleted offline waits out the undo grace period, then is dropped (R11)', () {
      fakeAsync((async) {
        var clock = DateTime.fromMillisecondsSinceEpoch(1000000);
        final e = VaultSync(api: api, store: store, vaultId: 'v1', now: () => clock);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        seed(async, [CreateEntry(tempId: 'local:1', path: 'c.md', body: 'c', deleted: true, deletedAt: 1000000)]);
        // A replay inside the grace period: kept, so Undo still finds it.
        clock = clock.add(const Duration(milliseconds: undoGraceMs - 1));
        sync(async, e);
        expect((stored(async).single as CreateEntry).deleted, isTrue);
        // Past it: dropped, never sent.
        clock = clock.add(const Duration(milliseconds: 1));
        sync(async, e);
        expect(stored(async), isEmpty);
        verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
        e.dispose();
      });
    });

    test('undo of a note made offline after a replay inside the grace period brings it back', () {
      fakeAsync((async) {
        var clock = DateTime.fromMillisecondsSinceEpoch(5000000);
        final e = VaultSync(api: api, store: store, vaultId: 'v1', now: () => clock);
        open(async, e);
        unawaited(e.syncNow());
        async.flushMicrotasks();
        seed(async, [const CreateEntry(tempId: 'local:1', path: 'c.md', body: 'c')]);
        // Offline: the create waits.
        when(() => api.createNote(any(), any(), body: any(named: 'body'))).thenThrow(offline);
        unawaited(e.trash('local:1', 0));
        async.flushMicrotasks();
        expect((stored(async).single as CreateEntry).deletedAt, 5000000);
        clock = clock.add(const Duration(seconds: 5));
        sync(async, e);
        bool? undone;
        e.undoTrash('local:1').then((x) => undone = x);
        async.flushMicrotasks();
        expect(undone, isTrue);
        final back = stored(async).single as CreateEntry;
        expect((back.deleted, back.deletedAt, back.body), (false, null, 'c'));
        e.dispose();
      });
    });

    test('mkdir then a create inside it: folder POST comes first', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [
          const CreateEntry(tempId: 'local:1', path: 'F/n.md', body: 'x'),
          const FolderEntry(op: FolderOp.mkdir, path: 'F'),
        ]);
        final order = <String>[];
        when(() => api.createFolder('v1', 'F')).thenAnswer((_) async {
          order.add('mkdir');
          return 'F';
        });
        when(() => api.createNote('v1', 'F/n.md', body: 'x')).thenAnswer((_) async {
          order.add('post');
          return note('r1', path: 'F/n.md', body: 'x');
        });
        sync(async, e);
        expect(order, ['mkdir', 'post']);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('rmdir of a folder someone filled is dropped quietly', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [
          const FolderEntry(op: FolderOp.rmdir, path: 'F'),
          const FolderEntry(op: FolderOp.rmdir, path: 'G'),
          const FolderEntry(op: FolderOp.mkdir, path: 'H'),
        ]);
        when(() => api.deleteFolder('v1', 'F')).thenThrow(ApiException(409, 'folder_not_empty'));
        when(() => api.deleteFolder('v1', 'G')).thenThrow(NotFoundException(404, 'not_found'));
        when(() => api.createFolder('v1', 'H')).thenThrow(ApiException(409, 'path_taken'));
        sync(async, e);
        expect(stored(async), isEmpty);
        expect((e.status.error, e.status.failed), (null, 0));
        e.dispose();
      });
    });

    test('folder entries refused for good are marked failed; server errors wait for the next run', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [
          const FolderEntry(op: FolderOp.mkdir, path: 'F'),
          const FolderEntry(op: FolderOp.rmdir, path: 'G'),
          const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', body: 'x', failure: SyncFailure(403, 'forbidden')),
        ]);
        when(() => api.createFolder('v1', 'F')).thenThrow(ForbiddenException(403, 'forbidden'));
        when(() => api.deleteFolder('v1', 'G')).thenThrow(ApiException(503, 'unavailable'));
        sync(async, e);
        verify(() => api.createFolder('v1', 'F')).called(1);
        verify(() => api.deleteFolder('v1', 'G')).called(1);
        var box = stored(async);
        expect((box[0] as FolderEntry).failure?.status, 403);
        expect((box[1] as FolderEntry).failure, isNull);
        expect(e.status.failed, 2);
        expect(e.failureFor('a')!.body, 'x');
        expect(e.failureFor(''), isNull);
        unawaited(e.discardFailed('a'));
        async.flushMicrotasks();
        box = stored(async);
        expect(box.length, 2);
        sync(async, e);
        verifyNever(() => api.createFolder('v1', 'F'));
        verify(() => api.deleteFolder('v1', 'G')).called(1);
        unawaited(e.discardFailed(''));
        async.flushMicrotasks();
        expect(stored(async).single, isA<FolderEntry>().having((f) => f.op, 'op', FolderOp.rmdir));
        e.dispose();
      });
    });

    test('saved text 404 recreates at the desired path and emits recreated', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', body: 'mine', path: 'Moved/A.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'mine')).thenThrow(NotFoundException(404, 'not_found'));
        when(() => api.createNote('v1', 'Moved/A.md', body: 'mine'))
            .thenAnswer((_) async => note('r1', path: 'Moved/A.md', body: 'mine'));
        sync(async, e);
        verify(() => api.createNote('v1', 'Moved/A.md', body: 'mine')).called(1);
        final r = events.whereType<NoteRecreated>().single;
        expect((r.oldId, r.note.id), ('a', 'r1'));
        expect(events.whereType<NoteRemapped>().single.oldId, 'a');
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('a rename queued on a create while it posts follows it (R5a)', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const CreateEntry(tempId: 'local:1', path: 'N.md', body: '')]);
        final post = Completer<Note>();
        when(() => api.createNote('v1', 'N.md', body: '')).thenAnswer((_) => post.future);
        sync(async, e);
        store.updateOutbox((l) => withMove(l, 'local:1', baseVersion: 0, basePath: '', path: 'M.md'));
        async.flushMicrotasks();
        unawaited(e.save('local:1', 0, 'more'));
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'r1', 1, 'more')).thenAnswer((_) async => Saved(meta('r1', version: 2, path: 'N.md')));
        when(() => api.saveNote('v1', 'r1', 2, 'more', path: 'M.md'))
            .thenAnswer((_) async => Saved(meta('r1', version: 3, path: 'M.md')));
        post.complete(note('r1', path: 'N.md', body: ''));
        async.flushMicrotasks();
        verify(() => api.saveNote('v1', 'r1', 1, 'more')).called(1);
        verify(() => api.saveNote('v1', 'r1', 2, 'more', path: 'M.md')).called(1);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('a delete queued on a create while it posts follows it (R5a)', () {
      fakeAsync((async) {
        final events = <SyncEvent>[];
        final e = started(async, events);
        seed(async, [const CreateEntry(tempId: 'local:1', path: 'N.md', body: '')]);
        final post = Completer<Note>();
        when(() => api.createNote('v1', 'N.md', body: '')).thenAnswer((_) => post.future);
        sync(async, e);
        store.updateOutbox((l) => withDelete(l, 'local:1', baseVersion: 0, basePath: ''));
        async.flushMicrotasks();
        when(() => api.deleteNote('v1', 'r1', version: 1)).thenAnswer((_) async => const Deleted());
        post.complete(note('r1', path: 'N.md', body: ''));
        async.flushMicrotasks();
        verify(() => api.deleteNote('v1', 'r1', version: 1)).called(1);
        expect(events.whereType<NoteGone>().single.noteId, 'r1');
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('a 5xx on a text save stops the run before any rename is sent', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [
          const SaveEntry(noteId: 'b', baseVersion: 2, basePath: 'B.md', body: 'mine'),
          const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md'),
        ]);
        when(() => api.saveNote('v1', 'b', 2, 'mine')).thenThrow(ApiException(503, 'unavailable'));
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 4, path: 'A2.md')));
        sync(async, e);
        verify(() => api.saveNote('v1', 'b', 2, 'mine')).called(1);
        verifyNever(() => api.saveNote('v1', 'a', any(), any(), path: any(named: 'path')));
        expect(stored(async), hasLength(2));
        expect(e.status.failed, 0);
        e.dispose();
      });
    });

    test('a 5xx on a rename still lets the rest of its phase and later ones go', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [
          const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'A2.md'),
          const SaveEntry(noteId: 'b', baseVersion: 2, basePath: 'B.md', path: 'B2.md'),
        ]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: 'A2.md')).thenThrow(ApiException(503, 'unavailable'));
        when(() => api.saveNote('v1', 'b', 2, 'b-body', path: 'B2.md'))
            .thenAnswer((_) async => Saved(meta('b', version: 3, path: 'B2.md')));
        sync(async, e);
        verify(() => api.saveNote('v1', 'b', 2, 'b-body', path: 'B2.md')).called(1);
        expect(stored(async).cast<SaveEntry>().single.noteId, 'a');
        e.dispose();
      });
    });

    test('a rename with no free name left is failed, not resent every run', () {
      fakeAsync((async) {
        final e = started(async);
        seed(async, [const SaveEntry(noteId: 'a', baseVersion: 3, basePath: 'A.md', path: 'x.md')]);
        when(() => api.saveNote('v1', 'a', 3, 'a-body', path: any(named: 'path')))
            .thenThrow(PathTakenException(409, 'path_taken'));
        sync(async, e);
        expect(verify(() => api.saveNote('v1', 'a', 3, 'a-body', path: any(named: 'path'))).callCount, greaterThan(1));
        expect((stored(async).single as SaveEntry).failure?.status, 409);
        expect(e.status.failed, 1);
        sync(async, e);
        verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));
        e.dispose();
      });
    });
  });

  group('structure while offline', () {
    setUp(() {
      setServer([note('a', body: 'a-body', path: 'A.md'), note('b', body: 'b-body', path: 'B.md')]);
    });

    /// An engine holding the server's notes, then offline (the next poll found no network).
    VaultSync offlineEngine(FakeAsync async, [List<Tree>? trees]) {
      final e = engine();
      if (trees != null) e.trees.listen(trees.add);
      open(async, e);
      unawaited(e.syncNow());
      async.flushMicrotasks();
      when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
      unawaited(e.syncNow());
      async.flushMicrotasks();
      expect(e.status.online, isFalse);
      clearInteractions(api);
      return e;
    }

    T run<T>(FakeAsync async, Future<T> f) {
      T? v;
      Object? err;
      f.then<void>((x) {
        v = x;
      }, onError: (Object x) {
        err = x;
      });
      async.flushMicrotasks();
      if (err != null) throw err!;
      return v as T;
    }

    Object? failure(FakeAsync async, Future<Object?> f) {
      Object? err;
      f.then<void>((_) {}, onError: (Object x) => err = x);
      async.flushMicrotasks();
      return err;
    }

    List<String> paths(VaultSync e) => [for (final n in e.tree!.notes) n.path]..sort();

    void verifyNoWrites() {
      verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));
      verifyNever(() => api.deleteNote(any(), any(), version: any(named: 'version')));
      verifyNever(() => api.createFolder(any(), any()));
      verifyNever(() => api.deleteFolder(any(), any()));
      verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
    }

    test('move offline moves the note in the tree at once', () {
      fakeAsync((async) {
        final trees = <Tree>[];
        final e = offlineEngine(async, trees);
        trees.clear();
        final r = run(async, e.move('a', 1, ' Proj//A2.md '));
        expect(r, isA<Saved>());
        final m = (r as Saved).meta;
        expect((m.id, m.path, m.title, m.version), ('a', 'Proj/A2.md', 'A2', 1));
        verifyNoWrites();
        expect(paths(e), ['B.md', 'Proj/A2.md']);
        expect(e.tree!.folders, contains('Proj'));
        expect(trees, isNotEmpty);
        final n = run(async, e.readNote('a'));
        expect((n.path, n.title, n.body), ('Proj/A2.md', 'A2', 'a-body'));
        // The local copy keeps the server's path: the overlay lives in the reads.
        expect(run(async, store.readNote('a'))!.path, 'A.md');
        expect(run(async, store.readTree())!.tree.notes.firstWhere((x) => x.id == 'a').path, 'A.md');
        final s = stored(async).single as SaveEntry;
        expect((s.noteId, s.baseVersion, s.basePath, s.path, s.body), ('a', 1, 'A.md', 'Proj/A2.md', null));
        expect(e.status.pending, 1);
        e.dispose();
      });
    });

    test('move of an open note with queued text keeps one record (Review Focus 1)', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        run(async, e.save('a', 1, 'mine'));
        run(async, e.move('a', 1, 'A2.md'));
        run(async, e.save('a', 1, 'mine, more'));
        final s = stored(async).single as SaveEntry;
        expect((s.noteId, s.baseVersion, s.basePath, s.body, s.path), ('a', 1, 'A.md', 'mine, more', 'A2.md'));
        final n = run(async, e.readNote('a'));
        expect((n.path, n.body), ('A2.md', 'mine, more'));
        e.dispose();
      });
    });

    test('case-only rename is allowed (Review Focus 4)', () {
      fakeAsync((async) {
        setServer([note('a', body: 'a-body', path: 'notes.md')]);
        final e = offlineEngine(async);
        expect(run(async, e.move('a', 1, 'Notes.md')), isA<Saved>());
        expect(paths(e), ['Notes.md']);
        expect((stored(async).single as SaveEntry).path, 'Notes.md');
        // Back online: it is sent as a real rename.
        stubServer();
        when(() => api.saveNote('v1', 'a', 1, 'a-body', path: 'Notes.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 2, path: 'Notes.md')));
        run(async, e.syncNow());
        verify(() => api.saveNote('v1', 'a', 1, 'a-body', path: 'Notes.md')).called(1);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test("move onto another note's path is refused locally", () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        expect(failure(async, e.move('a', 1, 'b.md')), isA<PathTakenException>());
        // Also onto a note created offline, or moved there offline.
        run(async, e.create('C.md', body: 'x'));
        expect(failure(async, e.move('a', 1, 'c.md')), isA<PathTakenException>());
        run(async, e.move('b', 1, 'D.md'));
        expect(failure(async, e.move('a', 1, 'D.md')), isA<PathTakenException>());
        // B.md is free once b moved away.
        expect(run(async, e.move('a', 1, 'B.md')), isA<Saved>());
        expect(failure(async, e.move('a', 1, 'Bad?.md')), isA<InvalidPathException>());
        expect(failure(async, e.move('a', 1, 'folder')), isA<InvalidPathException>());
        expect(stored(async), hasLength(3));
        e.dispose();
      });
    });

    test('trash offline hides the note; undoTrash brings it back with its text', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        run(async, e.save('a', 1, 'mine'));
        expect(e.hasUnsentText('a'), isTrue);
        expect(run(async, e.trash('a', 1)), isA<Deleted>());
        expect(paths(e), ['B.md']);
        expect((stored(async).single as SaveEntry).deleted, isTrue);
        expect(run(async, e.undoTrash('a')), isTrue);
        expect(paths(e), ['A.md', 'B.md']);
        expect(run(async, e.readNote('a')).body, 'mine');
        expect(run(async, e.undoTrash('a')), isFalse);
        verifyNoWrites();
        e.dispose();
      });
    });

    test('undo of a queued delete restores text and sends nothing (Review Focus 5)', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        expect(e.hasUnsentText('a'), isFalse);
        run(async, e.trash('a', 1));
        expect(run(async, e.undoTrash('a')), isTrue);
        expect(run(async, e.readNote('a')).body, 'a-body');
        expect(stored(async), isEmpty);
        stubServer();
        run(async, e.syncNow());
        verifyNoWrites();
        expect(paths(e), ['A.md', 'B.md']);
        e.dispose();
      });
    });

    test('trash of a note made offline drops it; undo brings it back', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        final c = run(async, e.create('C.md', body: 'c'));
        expect(e.hasUnsentText(c.id), isTrue);
        run(async, e.trash(c.id, 0));
        expect(paths(e), ['A.md', 'B.md']);
        expect(run(async, e.undoTrash(c.id)), isTrue);
        expect(paths(e), ['A.md', 'B.md', 'C.md']);
        e.dispose();
      });
    });

    test('deleteFolder offline refuses a folder with a note in the overlay', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        run(async, e.move('a', 1, 'Proj/A.md'));
        final err = failure(async, e.deleteFolder('proj'));
        expect(err, isA<ApiException>());
        expect(((err as ApiException).status, err.code), (409, 'folder_not_empty'));
        expect(run(async, e.createFolder('Empty/Inner')), isTrue);
        expect((failure(async, e.deleteFolder('Empty')) as ApiException).code, 'folder_not_empty');
        expect(run(async, e.deleteFolder(' Empty//Inner ')), isTrue);
        // The pending mkdir and the rmdir cancel out.
        expect(stored(async).map((x) => x.runtimeType), [SaveEntry]);
        expect(e.tree!.folders, isNot(contains('Empty/Inner')));
        e.dispose();
      });
    });

    test('createFolder offline shows the folder and its ancestors', () {
      fakeAsync((async) {
        final trees = <Tree>[];
        final e = offlineEngine(async, trees);
        trees.clear();
        expect(run(async, e.createFolder(' a/b//c ')), isTrue);
        expect(e.tree!.folders, ['a', 'a/b', 'a/b/c']);
        expect(trees, isNotEmpty);
        final f = stored(async).single as FolderEntry;
        expect((f.op, f.path), (FolderOp.mkdir, 'a/b/c'));
        expect(failure(async, e.createFolder('x.md')), isA<InvalidPathException>());
        expect(failure(async, e.createFolder('..')), isA<InvalidPathException>());
        verifyNoWrites();
        e.dispose();
      });
    });

    test('deleteFolder offline hides a folder the server has', () {
      fakeAsync((async) {
        serverTree = tree(serverTree.notes, folders: ['Old']);
        final e = offlineEngine(async);
        expect(e.tree!.folders, ['Old']);
        expect(run(async, e.deleteFolder('Old')), isTrue);
        expect(e.tree!.folders, isEmpty);
        stubServer();
        when(() => api.deleteFolder('v1', 'Old')).thenAnswer((_) async {});
        run(async, e.syncNow());
        verify(() => api.deleteFolder('v1', 'Old')).called(1);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('pending count counts folder entries', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        run(async, e.createFolder('P'));
        run(async, e.move('a', 1, 'P/A.md'));
        expect(e.status.pending, 2);
        e.dispose();
      });
    });

    test('a poll does not undo a pending move', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        run(async, e.move('a', 1, 'A2.md'));
        run(async, e.createFolder('P'));
        // Back online, the replay waits (a server error) and the poll brings a newer copy.
        stubServer();
        setServer([note('a', version: 2, body: 'theirs', path: 'A.md'), note('b', body: 'b-body', path: 'B.md')],
            etag: '"e2"');
        when(() => api.createFolder('v1', 'P')).thenThrow(ApiException(503, 'unavailable'));
        when(() => api.saveNote('v1', 'a', 1, any(), path: 'A2.md')).thenThrow(ApiException(503, 'unavailable'));
        run(async, e.syncNow());
        verify(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).called(1);
        expect(paths(e), ['A2.md', 'B.md']);
        expect(e.tree!.folders, ['P']);
        expect(run(async, e.readNote('a')).path, 'A2.md');
        e.dispose();
      });
    });

    test('online with nothing queued, moves, trashes and folders go straight to the server', () {
      fakeAsync((async) {
        final e = engine();
        open(async, e);
        run(async, e.syncNow());
        when(() => api.saveNote('v1', 'a', 1, 'a-body', path: 'Proj/A.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 2, path: 'Proj/A.md')));
        final r = run(async, e.move('a', 1, 'Proj/A.md'));
        expect(((r as Saved).meta.path, r.meta.version), ('Proj/A.md', 2));
        expect(paths(e), ['B.md', 'Proj/A.md']);
        expect(run(async, store.readNote('a'))!.path, 'Proj/A.md');
        final current = note('a', version: 3, body: 'theirs', path: 'Proj/A.md');
        when(() => api.saveNote('v1', 'a', 2, 'a-body', path: 'X.md')).thenAnswer((_) async => Conflict(current));
        final c = run(async, e.move('a', 2, 'X.md'));
        expect((c as Conflict).current.version, 3);
        when(() => api.deleteNote('v1', 'b', version: 1)).thenAnswer((_) async => const Deleted());
        expect(run(async, e.trash('b', 1)), isA<Deleted>());
        verify(() => api.deleteNote('v1', 'b', version: 1)).called(1);
        expect(paths(e), ['Proj/A.md']);
        when(() => api.createFolder('v1', 'F')).thenAnswer((_) async => 'F');
        expect(run(async, e.createFolder('F')), isFalse);
        expect(e.tree!.folders, contains('F'));
        when(() => api.deleteFolder('v1', 'F')).thenAnswer((_) async {});
        expect(run(async, e.deleteFolder('F')), isFalse);
        expect(e.tree!.folders, isNot(contains('F')));
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('a direct move over a stale held copy never sends the old text (F3 fix)', () {
      fakeAsync((async) {
        final e = engine();
        open(async, e);
        run(async, e.syncNow()); // holds a at v1, 'a-body'
        // The editor knows v5 (saved elsewhere, not polled yet); the server agrees.
        final fresh = note('a', version: 5, body: 'v5 body', path: 'A.md');
        when(() => api.getNote('v1', 'a')).thenAnswer((_) async => fresh);
        when(() => api.saveNote('v1', 'a', 5, 'v5 body', path: 'M.md'))
            .thenAnswer((_) async => Saved(meta('a', version: 6, path: 'M.md')));
        final r = run(async, e.move('a', 5, 'M.md'));
        expect((r as Saved).meta.version, 6);
        verifyNever(() => api.saveNote('v1', 'a', 5, 'a-body', path: any(named: 'path')));
        // The server moved on further: a conflict, nothing sent.
        when(() => api.getNote('v1', 'b')).thenAnswer((_) async => note('b', version: 7, body: 'b7', path: 'B.md'));
        final c = run(async, e.move('b', 5, 'N.md'));
        expect((c as Conflict).current.version, 7);
        verifyNever(() => api.saveNote('v1', 'b', any(), any(), path: any(named: 'path')));
        e.dispose();
      });
    });

    test('a direct trash that goes through says the note is gone', () {
      fakeAsync((async) {
        final e = engine();
        final events = <SyncEvent>[];
        e.events.listen(events.add);
        open(async, e);
        run(async, e.syncNow());
        when(() => api.deleteNote('v1', 'b', version: 1)).thenAnswer((_) async => const Deleted());
        run(async, e.trash('b', 1));
        async.flushMicrotasks();
        expect(events.whereType<NoteGone>().single.noteId, 'b');
        expect(paths(e), ['A.md']);
        e.dispose();
      });
    });

    test('online trash conflict keeps the note and returns the server copy', () {
      fakeAsync((async) {
        final e = engine();
        open(async, e);
        run(async, e.syncNow());
        final current = note('b', version: 2, body: 'theirs', path: 'B.md');
        when(() => api.deleteNote('v1', 'b', version: 1)).thenAnswer((_) async => Conflict(current));
        final r = run(async, e.trash('b', 1));
        expect((r as Conflict).current.body, 'theirs');
        expect(paths(e), ['A.md', 'B.md']);
        expect(stored(async), isEmpty);
        e.dispose();
      });
    });

    test('online, a note with queued text queues its move behind it', () {
      fakeAsync((async) {
        final e = engine();
        open(async, e);
        run(async, e.syncNow());
        // Text waiting: it went out while the network dropped, then the server was busy.
        when(() => api.saveNote('v1', 'a', 1, 'mine')).thenThrow(offline);
        run(async, e.save('a', 1, 'mine'));
        when(() => api.saveNote('v1', 'a', 1, 'mine')).thenThrow(ApiException(503, 'unavailable'));
        run(async, e.syncNow());
        expect(e.status.online, isTrue);
        expect(stored(async), hasLength(1));
        final order = <String>[];
        when(() => api.saveNote('v1', 'a', 1, 'mine')).thenAnswer((_) async {
          order.add('text');
          return Saved(meta('a', version: 2, path: 'A.md'));
        });
        when(() => api.saveNote('v1', 'a', 2, 'mine', path: 'A2.md')).thenAnswer((_) async {
          order.add('move');
          return Saved(meta('a', version: 3, path: 'A2.md'));
        });
        // The move joins the waiting record (one record per note) and is sent after it.
        final r = run(async, e.move('a', 1, 'A2.md'));
        expect((r as Saved).meta.path, 'A2.md');
        run(async, e.syncNow());
        expect(order, ['text', 'move']);
        expect(stored(async), isEmpty);
        expect(paths(e), ['A2.md', 'B.md']);
        e.dispose();
      });
    });

    test('a failed or conflicted note is blocked: no move or trash folds into it (R8)', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        expect(e.isBlocked('a'), isFalse);
        seed(async, [
          const SaveEntry(
              noteId: 'a', baseVersion: 1, basePath: 'A.md', body: 'mine', failure: SyncFailure(403, 'forbidden')),
          SaveEntry(noteId: 'b', baseVersion: 1, basePath: 'B.md', body: 'mine', conflict: note('b', version: 2)),
        ]);
        run(async, e.syncNow()); // re-reads the stored outbox (still offline)
        expect(e.isBlocked('a'), isTrue);
        expect(e.isBlocked('b'), isTrue);
        expect(e.isBlocked('other'), isFalse);
        final before = stored(async);
        for (final id in ['a', 'b']) {
          final m = failure(async, e.move(id, 1, '$id-2.md'));
          expect(m, isA<StateError>());
          expect((m as StateError).message, "Resolve this note's unsent change first");
          expect(failure(async, e.trash(id, 1)), isA<StateError>());
        }
        expect(stored(async).map((x) => x.toJson()), before.map((x) => x.toJson()));
        e.dispose();
      });
    });

    test('a failed folder entry is listed and can be discarded', () {
      fakeAsync((async) {
        final e = offlineEngine(async);
        seed(async, [
          const FolderEntry(op: FolderOp.mkdir, path: 'F', failure: SyncFailure(403, 'forbidden')),
          const FolderEntry(op: FolderOp.mkdir, path: 'G'),
        ]);
        when(() => api.createFolder('v1', 'G')).thenThrow(offline);
        run(async, e.syncNow()); // re-reads the stored outbox (still offline)
        expect(e.failedFolders().map((f) => (f.op, f.path)), [(FolderOp.mkdir, 'F')]);
        // A refused folder is not shown.
        expect(e.tree!.folders, ['G']);
        run(async, e.discardFailedFolder('f'));
        expect(e.failedFolders(), isEmpty);
        expect(stored(async).map((x) => (x as FolderEntry).path), ['G']);
        e.dispose();
      });
    });
  });

  group('reads and persistence', () {
    test('a note not held locally is fetched and kept', () {
      fakeAsync((async) {
        when(() => api.getNote('v1', 'n5')).thenAnswer((_) async => note('n5', body: 'fresh'));
        final e = engine();
        open(async, e);
        Note? n;
        e.readNote('n5').then((x) => n = x);
        async.flushMicrotasks();
        expect(n!.body, 'fresh');
        Note? kept;
        store.readNote('n5').then((x) => kept = x);
        async.flushMicrotasks();
        expect(kept!.body, 'fresh');
        e.dispose();
      });
    });

    test('offline and not held locally: the read fails and the engine goes offline', () {
      fakeAsync((async) {
        when(() => api.getNote('v1', 'n5')).thenThrow(offline);
        final e = engine();
        open(async, e);
        Object? err;
        e.readNote('n5').then<void>((_) {}, onError: (Object x) {
          err = x;
        });
        async.flushMicrotasks();
        expect(err, isA<SocketException>());
        expect(e.status.online, isFalse);
        e.dispose();
      });
    });

    test('two engines on one store never lose entries or bring back a finished create', () {
      fakeAsync((async) {
        setServer([note('n1', version: 3)]);
        final a = engine();
        open(async, a);
        unawaited(a.syncNow());
        async.flushMicrotasks();
        when(() => api.createNote('v1', 'New.md', body: 'x')).thenThrow(offline);
        unawaited(a.create('New.md', body: 'x'));
        async.flushMicrotasks();

        // A second engine (an old one still shutting down, or a new one) loads [create].
        final b = engine();
        open(async, b);
        expect(b.status.pending, 1);

        // A replays the create; B then queues an offline save from its stale snapshot.
        when(() => api.createNote('v1', 'New.md', body: 'x')).thenAnswer((_) async => note('r1', path: 'New.md', body: 'x'));
        unawaited(a.syncNow());
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 3, 'b text')).thenThrow(offline);
        unawaited(b.save('n1', 3, 'b text'));
        async.flushMicrotasks();

        List<OutboxEntry>? stored;
        store.readOutbox().then((o) => stored = o);
        async.flushMicrotasks();
        expect(stored!.map((e) => (e.runtimeType, e.noteId)), [(SaveEntry, 'n1')]);
        expect(b.status.pending, 1);

        // And A's next write keeps B's entry.
        when(() => api.saveNote('v1', 'r1', 1, 'a text')).thenThrow(offline);
        unawaited(a.save('r1', 1, 'a text'));
        async.flushMicrotasks();
        store.readOutbox().then((o) => stored = o);
        async.flushMicrotasks();
        expect(stored!.map((e) => e.noteId), ['n1', 'r1']);
        a.dispose();
        b.dispose();
      });
    });

    test('a new engine on the same store has the tree and the outbox (app restart)', () {
      fakeAsync((async) {
        setServer([note('n1', version: 3, body: 'server')]);
        final a = engine();
        open(async, a);
        unawaited(a.syncNow());
        async.flushMicrotasks();
        when(() => api.saveNote('v1', 'n1', 3, 'offline text')).thenThrow(offline);
        unawaited(a.save('n1', 3, 'offline text'));
        async.flushMicrotasks();
        a.dispose();

        when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
        final b = engine();
        open(async, b);
        expect(b.tree!.notes.single.id, 'n1');
        expect(b.status.pending, 1);
        Note? n;
        b.readNote('n1').then((x) => n = x);
        async.flushMicrotasks();
        expect((n!.body, n!.version), ('offline text', 3));
        b.dispose();
      });
    });

    test('localTree waits for the first sync when nothing is held yet', () {
      fakeAsync((async) {
        setServer([note('n1')]);
        final e = engine();
        Tree? t;
        e.localTree().then((x) => t = x);
        async.flushMicrotasks();
        expect(t!.notes.single.id, 'n1');
        e.dispose();
      });
    });

    test('localTree fails when nothing is held and the server is unreachable', () {
      fakeAsync((async) {
        when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
        final e = engine();
        Object? err;
        e.localTree().then<void>((_) {}, onError: (Object x) {
          err = x;
        });
        async.flushMicrotasks();
        expect(err, isA<SocketException>());
        e.dispose();
      });
    });
  });
}
