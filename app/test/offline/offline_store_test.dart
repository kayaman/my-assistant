import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/offline/outbox.dart';
import 'package:notes_app/offline/sync_engine.dart';

Note note(String id, {int version = 1, String body = 'b', String? path}) => Note(
      id: id,
      path: path ?? '$id.md',
      title: id,
      tags: const ['t'],
      version: version,
      updatedAt: '2026-12-08T00:00:00Z',
      updatedBy: 'u1',
      publicToken: id == 'pub' ? 'tok' : null,
      body: body,
    );

class _MockApi extends Mock implements NotesApi {}

int mode(String path) => File(path).statSync().mode & 0x1ff;

void main() {
  late Directory dir;
  late FileOfflineStorage storage;

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('offline_store_test');
    storage = FileOfflineStorage(() async => dir);
  });
  tearDown(() async {
    if (dir.existsSync()) await dir.delete(recursive: true);
  });

  String vaultDir(String user, String vault) => '${dir.path}/offline/$user/$vault';

  test('a fresh vault store is empty', () async {
    final s = storage.vault('u1', 'v1');
    expect(await s.readTree(), isNull);
    expect(await s.readNote('n1'), isNull);
    expect(await s.readOutbox(), isEmpty);
  });

  test('tree, etag and known versions round-trip into tree.json', () async {
    final s = storage.vault('u1', 'v1');
    final tree = Tree(folders: const ['a'], notes: [note('n1', version: 3), note('pub')]);
    await s.writeTree(LocalTree(tree: tree, etag: '"e1"', have: const {'n1': 3}));
    final back = await storage.vault('u1', 'v1').readTree();
    expect(back!.etag, '"e1"');
    expect(back.have, {'n1': 3});
    expect(back.tree.folders, ['a']);
    expect(back.tree.notes.first.version, 3);
    expect(back.tree.notes.first.tags, ['t']);
    expect(back.tree.notes.last.publicToken, 'tok');
    expect(File('${vaultDir('u1', 'v1')}/tree.json').existsSync(), isTrue);
  });

  test('notes are stored one file each under notes/, and can be deleted', () async {
    final s = storage.vault('u1', 'v1');
    await s.writeNotes([note('n1', body: 'one'), note('n2', body: 'two', version: 5)]);
    expect((await s.readNote('n1'))!.body, 'one');
    final n2 = (await s.readNote('n2'))!;
    expect(n2.version, 5);
    expect(n2.updatedBy, 'u1');
    expect(File('${vaultDir('u1', 'v1')}/notes/n1.json').existsSync(), isTrue);
    await s.deleteNotes(['n1']);
    expect(await s.readNote('n1'), isNull);
    expect((await s.readNote('n2'))!.body, 'two');
  });

  test('writeNewerNotes writes only versions newer than stored, and says which', () async {
    final s = storage.vault('u1', 'v1');
    await s.writeNotes([note('n1', version: 6, body: 'six')]);
    final written = await s.writeNewerNotes([note('n1', version: 5, body: 'five'), note('n2', version: 1)]);
    expect(written.map((n) => n.id), ['n2']);
    expect((await s.readNote('n1'))!.body, 'six');
    expect((await s.writeNewerNotes([note('n1', version: 7, body: 'seven')])).single.version, 7);
    expect((await s.readNote('n1'))!.body, 'seven');
  });

  test('a failed entry keeps its error through a round-trip', () async {
    final s = storage.vault('u1', 'v1');
    await s.writeOutbox(const [
      SaveEntry(noteId: 'n1', baseVersion: 3, body: 'mine', failure: SyncFailure(403, 'forbidden')),
      CreateEntry(tempId: 'local:1', path: 'N.md', body: 'x', failure: SyncFailure(413, 'too_large')),
    ]);
    final back = await storage.vault('u1', 'v1').readOutbox();
    final f1 = (back[0] as SaveEntry).failure!;
    final f2 = (back[1] as CreateEntry).failure!;
    expect((f1.status, f1.code), (403, 'forbidden'));
    expect((f2.status, f2.code), (413, 'too_large'));
    expect((back[0] as SaveEntry).copyWith(body: 'b').failure, isNotNull);
  });

  test('the outbox round-trips save and create entries in order', () async {
    final s = storage.vault('u1', 'v1');
    final conflict = note('n1', version: 9, body: 'theirs');
    await s.writeOutbox([
      const CreateEntry(tempId: 'local:1', path: 'New.md', body: 'x'),
      SaveEntry(noteId: 'n1', baseVersion: 3, body: 'mine', conflict: conflict),
      const SaveEntry(noteId: 'n2', baseVersion: 1, body: 'b2'),
    ]);
    final back = await storage.vault('u1', 'v1').readOutbox();
    expect(back, hasLength(3));
    final c = back[0] as CreateEntry;
    expect((c.tempId, c.path, c.body), ('local:1', 'New.md', 'x'));
    final s1 = back[1] as SaveEntry;
    expect((s1.noteId, s1.baseVersion, s1.body), ('n1', 3, 'mine'));
    expect(s1.conflict!.body, 'theirs');
    expect(s1.conflict!.version, 9);
    expect((back[2] as SaveEntry).conflict, isNull);
  });

  test('stores are per user and per vault', () async {
    await storage.vault('u1', 'v1').writeNotes([note('n1', body: 'u1')]);
    await storage.vault('u2', 'v1').writeNotes([note('n1', body: 'u2')]);
    expect((await storage.vault('u1', 'v1').readNote('n1'))!.body, 'u1');
    expect((await storage.vault('u2', 'v1').readNote('n1'))!.body, 'u2');
    expect(await storage.vault('u1', 'v2').readNote('n1'), isNull);
  });

  test('odd ids never escape the vault directory', () async {
    final s = storage.vault('../u', '..');
    await s.writeNotes([note('../../x', body: 'odd'), note('a/b', body: 'slash')]);
    expect((await s.readNote('../../x'))!.body, 'odd');
    expect((await s.readNote('a/b'))!.body, 'slash');
    final all = dir.listSync(recursive: true).whereType<File>().map((f) => f.path).toList();
    for (final p in all) {
      expect(p.startsWith('${dir.path}/offline/'), isTrue, reason: p);
    }
    expect(File('${dir.path}/x.json').existsSync(), isFalse);
  });

  test('writes are atomic and 0600; the root is 0700 (Linux)', () async {
    final s = storage.vault('u1', 'v1');
    await s.writeTree(LocalTree(tree: const Tree(folders: [], notes: []), etag: null, have: const {}));
    await s.writeNotes([note('n1')]);
    await s.writeOutbox(const [SaveEntry(noteId: 'n1', baseVersion: 1, body: 'x')]);
    final files = Directory('${dir.path}/offline').listSync(recursive: true).whereType<File>().toList();
    expect(files.map((f) => f.path).where((p) => p.endsWith('.tmp')), isEmpty);
    if (Platform.isLinux) {
      for (final f in files) {
        expect(mode(f.path), 0x180, reason: f.path); // 0600
      }
      expect(mode('${dir.path}/offline'), 0x1c0); // 0700
    }
  });

  test('concurrent writes to one vault are serialized; the last one wins', () async {
    final s = storage.vault('u1', 'v1');
    await Future.wait([
      for (var i = 0; i < 8; i++) s.writeOutbox([SaveEntry(noteId: 'n1', baseVersion: 1, body: 'v$i')]),
    ]);
    expect(((await s.readOutbox()).single as SaveEntry).body, 'v7');
  });

  test('a corrupt file reads as missing', () async {
    final s = storage.vault('u1', 'v1');
    await s.writeNotes([note('n1')]);
    File('${vaultDir('u1', 'v1')}/notes/n1.json').writeAsStringSync('{nope');
    File('${vaultDir('u1', 'v1')}/tree.json').writeAsStringSync('[]');
    expect(await s.readNote('n1'), isNull);
    expect(await s.readTree(), isNull);
  });

  test('the cached /me round-trips', () async {
    expect(await storage.readMe(), isNull);
    const me = Me(userId: 'u1', email: 'a@b', name: 'A', vaults: [
      VaultSummary(
        id: 'v1',
        name: 'Work',
        role: Role.editor,
        settings: VaultSettings(dailyFolder: 'J', dailyFormat: 'YYYY', dailyTemplate: 'T.md', templatesFolder: 'Tp'),
        pins: ['n1'],
      ),
    ]);
    await storage.writeMe(me);
    final back = (await storage.readMe())!;
    expect((back.userId, back.email, back.name), ('u1', 'a@b', 'A'));
    final v = back.vaults.single;
    expect((v.id, v.name, v.role), ('v1', 'Work', Role.editor));
    expect(v.pins, ['n1']);
    expect(v.settings.dailyTemplate, 'T.md');
    expect(v.settings.templatesFolder, 'Tp');
    if (Platform.isLinux) expect(mode('${dir.path}/offline/me.json'), 0x180);
  });

  test('wipe deletes everything, after pending writes, and old handles stop writing', () async {
    final s = storage.vault('u1', 'v1');
    unawaited(s.writeNotes([note('n1')]));
    await storage.writeMe(const Me(userId: 'u1', email: 'e', name: 'n', vaults: []));
    await storage.wipe();
    expect(Directory('${dir.path}/offline').existsSync(), isFalse);
    // A store opened before the wipe (an engine still shutting down) writes nothing.
    await s.writeNotes([note('n2')]);
    await s.writeOutbox(const [SaveEntry(noteId: 'n2', baseVersion: 1, body: 'x')]);
    expect(Directory('${dir.path}/offline').existsSync(), isFalse);
    expect(await s.readNote('n2'), isNull);
    // A store opened after it works normally.
    await storage.vault('u1', 'v1').writeNotes([note('n3')]);
    expect(await storage.vault('u1', 'v1').readNote('n3'), isNotNull);
    expect(await storage.readMe(), isNull);
  });

  test('wipe without any data is fine', () async {
    await storage.wipe();
    expect(Directory('${dir.path}/offline').existsSync(), isFalse);
  });

  group('per user (only an explicit sign-out drops a user\'s data)', () {
    Future<void> seed(OfflineStorage st) async {
      await st.vault('u1', 'v1').writeNotes([note('n1')]);
      await st.vault('u1', 'v1').writeOutbox(const [SaveEntry(noteId: 'n1', baseVersion: 1, body: 'x')]);
      await st.vault('u1', 'v2').writeOutbox(const [
        CreateEntry(tempId: 'local:1', path: 'a.md', body: ''),
        SaveEntry(noteId: 'n2', baseVersion: 1, body: 'y'),
      ]);
      await st.vault('u2', 'v1').writeNotes([note('n1')]);
      await st.vault('u3', 'v1').writeOutbox(const []);
      await st.writeMe(const Me(userId: 'u1', email: 'e', name: 'n', vaults: []));
    }

    for (final (name, make) in [
      ('file', () => storage as OfflineStorage),
      ('memory', () => MemoryOfflineStorage() as OfflineStorage),
    ]) {
      test('$name: pendingByVault counts outbox entries per vault of one user', () async {
        final st = make();
        await seed(st);
        expect(await st.pendingByVault('u1'), {'v1': 1, 'v2': 2});
        expect(await st.pendingByVault('u2'), isEmpty);
        expect(await st.pendingByVault('nobody'), isEmpty);
      });

      test('$name: wipeUser deletes that user only (and their cached /me); old handles stop writing', () async {
        final st = make();
        await seed(st);
        final old = st.vault('u1', 'v1');
        await st.wipeUser('u1');
        expect(await st.pendingByVault('u1'), isEmpty);
        expect(await st.vault('u1', 'v1').readNote('n1'), isNull);
        expect(await st.vault('u2', 'v1').readNote('n1'), isNotNull);
        expect(await st.readMe(), isNull);
        await old.writeOutbox(const [SaveEntry(noteId: 'n1', baseVersion: 1, body: 'late')]);
        expect(await st.pendingByVault('u1'), isEmpty);
        expect(await st.vault('u1', 'v1').readOutbox(), isEmpty);
      });

      test('$name: wipeUser keeps the cached /me of another user', () async {
        final st = make();
        await seed(st);
        await st.wipeUser('u2');
        expect((await st.readMe())!.userId, 'u1');
        expect(await st.pendingByVault('u1'), {'v1': 1, 'v2': 2});
      });

      test('$name: prune keeps only users with unsent changes', () async {
        final st = make();
        await seed(st);
        await st.prune();
        expect(await st.pendingByVault('u1'), {'v1': 1, 'v2': 2});
        expect(await st.vault('u1', 'v1').readNote('n1'), isNotNull);
        expect(await st.vault('u2', 'v1').readNote('n1'), isNull);
        expect(await st.readMe(), isNull);
      });
    }
  });

  group('legacy outbox', () {
    Future<VaultSync> openWith(LocalTree? tree) async {
      final s = storage.vault('u1', 'v1');
      if (tree != null) await s.writeTree(tree);
      Directory(vaultDir('u1', 'v1')).createSync(recursive: true);
      File('${vaultDir('u1', 'v1')}/outbox.json').writeAsStringSync(jsonEncode([
        {'kind': 'save', 'noteId': 'n1', 'baseVersion': 2, 'body': 'x'},
      ]));
      final sync = VaultSync(api: _MockApi(), store: storage.vault('u1', 'v1'), vaultId: 'v1');
      await sync.open();
      return sync;
    }

    test('legacy save entry gets basePath on load', () async {
      const meta = NoteMeta(
        id: 'n1',
        path: 'A/x.md',
        title: 'x',
        tags: [],
        version: 2,
        updatedAt: '',
        updatedBy: '',
      );
      final sync = await openWith(const LocalTree(
        tree: Tree(folders: ['A'], notes: [meta]),
        etag: '"e"',
        have: {},
      ));
      final stored = (await storage.vault('u1', 'v1').readOutbox()).single as SaveEntry;
      expect(stored.basePath, 'A/x.md');
      expect(stored.body, 'x');
      sync.dispose();
    });

    test('a legacy save whose note is not held gets Recovered note.md', () async {
      final sync = await openWith(null);
      final stored = (await storage.vault('u1', 'v1').readOutbox()).single as SaveEntry;
      expect(stored.basePath, 'Recovered note.md');
      sync.dispose();
    });
  });

  group('MemoryOfflineStorage', () {
    test('behaves like the file store for round-trips and wipe', () async {
      final m = MemoryOfflineStorage();
      final s = m.vault('u1', 'v1');
      await s.writeNotes([note('n1', body: 'x')]);
      await s.writeOutbox(const [CreateEntry(tempId: 't', path: 'p.md', body: '')]);
      expect((await m.vault('u1', 'v1').readNote('n1'))!.body, 'x');
      expect(await m.vault('u1', 'v1').readOutbox(), hasLength(1));
      expect(await m.vault('u2', 'v1').readNote('n1'), isNull);
      await m.wipe();
      expect(m.wipes, 1);
      expect(await m.vault('u1', 'v1').readNote('n1'), isNull);
      await s.writeNotes([note('n9')]);
      expect(await m.vault('u1', 'v1').readNote('n9'), isNull);
    });
  });

  group('M11b attachments kept offline', () {
    Stream<List<int>> chunks(List<List<int>> c) => Stream.fromIterable(c);

    for (final (name, make) in [
      ('file', () => storage as OfflineStorage),
      ('memory', () => MemoryOfflineStorage() as OfflineStorage),
    ]) {
      test('$name: offline folders round-trip per vault', () async {
        final st = make();
        expect(await st.vault('u1', 'v1').readOfflineFolders(), isEmpty);
        await st.vault('u1', 'v1').writeOfflineFolders({'Trip', ''});
        expect(await st.vault('u1', 'v1').readOfflineFolders(), {'Trip', ''});
        expect(await st.vault('u1', 'v2').readOfflineFolders(), isEmpty);
        expect(await st.vault('u2', 'v1').readOfflineFolders(), isEmpty);
      });

      test('$name: files are streamed in, listed, and deleted', () async {
        final st = make();
        final s = st.vault('u1', 'v1');
        final path = await s.writeFile('f1', chunks([
          [1, 2],
          [3],
        ]));
        expect(path, isNotNull);
        expect((await s.heldFiles()).keys, ['f1']);
        expect((await s.heldFiles())['f1'], path);
        expect(await st.vault('u1', 'v2').heldFiles(), isEmpty);
        await s.deleteFiles(['f1', 'nope']);
        expect(await s.heldFiles(), isEmpty);
      });

      test('$name: a failed stream keeps nothing', () async {
        final st = make();
        final s = st.vault('u1', 'v1');
        final broken = Stream<List<int>>.fromFutures([
          Future.value([1]),
          Future.error(const SocketException('gone')),
        ]);
        await expectLater(s.writeFile('f1', broken), throwsA(isA<SocketException>()));
        expect(await s.heldFiles(), isEmpty);
      });

      test('$name: sign-out (wipeUser) and wipe drop the files and offline folders', () async {
        final st = make();
        await st.vault('u1', 'v1').writeFile('f1', chunks([
          [1],
        ]));
        await st.vault('u1', 'v1').writeOfflineFolders({''});
        await st.vault('u2', 'v1').writeFile('f2', chunks([
          [2],
        ]));
        await st.wipeUser('u1');
        expect(await st.vault('u1', 'v1').heldFiles(), isEmpty);
        expect(await st.vault('u1', 'v1').readOfflineFolders(), isEmpty);
        expect((await st.vault('u2', 'v1').heldFiles()).keys, ['f2']);
        await st.wipe();
        expect(await st.vault('u2', 'v1').heldFiles(), isEmpty);
      });
    }

    test('file: under files/<id>, 0600, no temp file left, odd ids stay inside', () async {
      final s = storage.vault('u1', 'v1');
      final path = await s.writeFile('../x.png', chunks([
        [7, 8, 9],
      ]));
      expect(path, startsWith('${vaultDir('u1', 'v1')}/files/'));
      expect(File(path!).readAsBytesSync(), [7, 8, 9]);
      final all = Directory('${dir.path}/offline').listSync(recursive: true).whereType<File>().map((f) => f.path);
      expect(all.where((p) => p.endsWith('.part') || p.endsWith('.tmp')), isEmpty);
      if (Platform.isLinux) expect(mode(path), 0x180);
      expect((await s.heldFiles()).keys, ['../x.png']);
    });

    test('file: a download still running when the user is wiped is not kept', () async {
      final s = storage.vault('u1', 'v1');
      final bytes = StreamController<List<int>>();
      final writing = s.writeFile('f1', bytes.stream);
      bytes.add([1]);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      await storage.wipeUser('u1');
      bytes.add([2]);
      await bytes.close();
      expect(await writing, isNull);
      expect(Directory('${dir.path}/offline/u1').existsSync(), isFalse);
    });

    test('file: a download that starts after the wipe is cancelled, not left hanging', () async {
      final s = storage.vault('u1', 'v1');
      await storage.wipeUser('u1');
      final bytes = StreamController<List<int>>();
      expect(await s.writeFile('f1', bytes.stream), isNull);
      expect(bytes.hasListener, isFalse);
      await bytes.close(); // completes only because writeFile cancelled the stream
      expect(Directory('${dir.path}/offline/u1').existsSync(), isFalse);
    });

    test('file: prune drops the files of users without unsent edits', () async {
      await storage.vault('u1', 'v1').writeFile('f1', chunks([
        [1],
      ]));
      await storage.prune();
      expect(Directory('${dir.path}/offline/u1').existsSync(), isFalse);
    });
  });
}
