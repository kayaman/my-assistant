import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/features/share_in/incoming_share.dart';
import 'package:notes_app/features/share_in/save_to_notes_screen.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/settings/app_settings.dart';
import 'package:notes_app/shell/home.dart';
import 'package:receive_sharing_intent/receive_sharing_intent.dart';

import 'helpers.dart';

class MockAuth extends Mock implements AuthService {}

class FakeInbox implements ShareInbox {
  IncomingShare? first;
  final controller = StreamController<IncomingShare>.broadcast();
  int resets = 0;
  @override
  Future<IncomingShare?> initial() async => first;
  @override
  Stream<IncomingShare> get incoming => controller.stream;
  @override
  Future<void> reset() async => resets++;
}

const work = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const home = VaultSummary(id: 'v2', name: 'Home', role: Role.owner);
const shared = VaultSummary(id: 'v3', name: 'Shared', role: Role.viewer);

FileMeta fileMeta(String name, {String folder = 'Inbox'}) => FileMeta(
    id: 'f-$name', name: name, folder: folder, size: 3, contentType: 'image/png', status: 'ready', createdAt: '', createdBy: '');

Note created(String path, String body) =>
    Note(id: 'new', path: path, title: '', tags: const [], version: 1, updatedAt: '', updatedBy: '', body: body);

void main() {
  group('helpers', () {
    final now = DateTime(2026, 3, 4, 5, 6);

    test('suggestTitle: first line, cleaned and capped; else a dated name', () {
      expect(suggestTitle('\n  # Groceries: list\nmilk', now), 'Groceries list');
      expect(suggestTitle('https://example.com/a/b?c', now), 'example.com a b c');
      expect(suggestTitle('...hidden', now), 'hidden');
      expect(suggestTitle('x' * 100, now), 'x' * 60);
      expect(suggestTitle('   ', now), 'Shared 2026-03-04 05-06');
    });

    test('uniqueInboxPath numbers taken names', () {
      expect(uniqueInboxPath('A', {}), 'Inbox/A.md');
      expect(uniqueInboxPath('A', {'inbox/a.md', 'inbox/a 2.md'}), 'Inbox/A 3.md');
    });

    test('sharedNoteBody embeds images after the text', () {
      expect(sharedNoteBody(' hi ', const []), 'hi\n');
      expect(sharedNoteBody('hi', const ['a.png', 'b.png']), 'hi\n\n![[a.png]]\n![[b.png]]\n');
      expect(sharedNoteBody('', const ['a.png']), '![[a.png]]\n');
    });

    test('numberedFileName', () {
      expect(numberedFileName('a.png', 1), 'a.png');
      expect(numberedFileName('a.png', 2), 'a 2.png');
      expect(numberedFileName('noext', 3), 'noext 3');
    });

    test('shareFromMedia: text, url and images; text files read; videos dropped', () async {
      final d = SandboxDirs.create();
      addTearDown(d.dispose);
      final notes = d.file(d.cache, 'notes.txt', 'from file');
      final img = d.file(d.cache, 'a.jpg', 'jpg');
      final s = await shareFromMedia(
        [
          SharedMediaFile(path: 'hello', type: SharedMediaType.text, mimeType: 'text/plain'),
          SharedMediaFile(path: 'https://x.test', type: SharedMediaType.url),
          SharedMediaFile(path: notes, type: SharedMediaType.text, mimeType: 'text/plain'),
          SharedMediaFile(path: img, type: SharedMediaType.image, mimeType: 'image/jpeg'),
          SharedMediaFile(path: '${d.cache}/v.mp4', type: SharedMediaType.video),
        ],
        policy: d.policy,
      );
      expect(s!.text, 'hello\n\nhttps://x.test\n\nfrom file');
      expect(s.images.single.name, 'a.jpg');
      expect(s.skipped, 0);
      expect(
          await shareFromMedia([SharedMediaFile(path: '/v.mp4', type: SharedMediaType.video)], policy: d.policy),
          isNull);
    });
  });

  group('shared paths are confined to the share cache', () {
    late SandboxDirs d;
    setUp(() => d = SandboxDirs.create());
    tearDown(() => d.dispose());

    Future<IncomingShare?> share(List<SharedMediaFile> media) => shareFromMedia(media, policy: d.policy);

    test('shared text naming a private file is kept as literal text, never read', () async {
      final session = d.file(d.support, 'session.json', '{"refresh":"SECRET"}');
      final s = await share([SharedMediaFile(path: session, type: SharedMediaType.text, mimeType: 'text/plain')]);
      expect(s!.text, session);
      expect(s.text, isNot(contains('SECRET')));
    });

    test('shared text naming any file outside the cache is literal text', () async {
      final outside = d.file(d.root, 'elsewhere.txt', 'OUTSIDE');
      final s = await share([SharedMediaFile(path: outside, type: SharedMediaType.text, mimeType: 'text/plain')]);
      expect(s!.text, outside);
    });

    test('a text file the share sheet copied into the cache is read', () async {
      final copied = d.file(d.cache, 'list.txt', 'milk\neggs');
      final s = await share([SharedMediaFile(path: copied, type: SharedMediaType.file, mimeType: 'text/plain')]);
      expect(s!.text, 'milk\neggs');
    });

    test('a text/* file outside the cache is refused, not read', () async {
      final f = d.file(d.support, 'settings.json', 'PRIVATE');
      final s = await share([SharedMediaFile(path: f, type: SharedMediaType.file, mimeType: 'text/plain')]);
      expect(s!.text, isEmpty);
      expect(s.skipped, 1);
    });

    test('an image in the cache is taken, by its canonical path', () async {
      final img = d.file(d.cache, 'a.png', 'png');
      final s = await share([SharedMediaFile(path: img, type: SharedMediaType.image, mimeType: 'image/png')]);
      expect(s!.images.single.path, File(img).resolveSymbolicLinksSync());
      expect(s.skipped, 0);
    });

    test('an image in the app-support or documents dir is refused', () async {
      final a = d.file(d.support, 'session.png', 'x');
      final b = d.file(d.documents, 'doc.png', 'x');
      final s = await share([
        SharedMediaFile(path: a, type: SharedMediaType.image, mimeType: 'image/png'),
        SharedMediaFile(path: b, type: SharedMediaType.image, mimeType: 'image/png'),
      ]);
      expect(s!.images, isEmpty);
      expect(s.skipped, 2);
    });

    test('an image outside every allowed dir is refused', () async {
      final f = d.file(d.root, 'x.png', 'x');
      final s = await share([SharedMediaFile(path: f, type: SharedMediaType.image, mimeType: 'image/png')]);
      expect(s!.images, isEmpty);
      expect(s.skipped, 1);
    });

    test('a symlink in the cache pointing at a private file is refused', () async {
      final secret = d.file(d.support, 'session.json', 'SECRET');
      final link = '${d.cache}/innocent.png';
      Link(link).createSync(secret);
      final s = await share([SharedMediaFile(path: link, type: SharedMediaType.image, mimeType: 'image/png')]);
      expect(s!.images, isEmpty);
      expect(s.skipped, 1);
      final t = await share([SharedMediaFile(path: link, type: SharedMediaType.file, mimeType: 'text/plain')]);
      expect(t!.text, isNot(contains('SECRET')));
    });

    test('a ../ path climbing out of the cache is refused', () async {
      d.file(d.support, 'session.png', 'x');
      final s = await share([
        SharedMediaFile(path: '${d.cache}/../support/session.png', type: SharedMediaType.image, mimeType: 'image/png'),
      ]);
      expect(s!.images, isEmpty);
      expect(s.skipped, 1);
    });

    test('a missing or relative image path is refused', () async {
      final s = await share([
        SharedMediaFile(path: '${d.cache}/gone.png', type: SharedMediaType.image, mimeType: 'image/png'),
        SharedMediaFile(path: 'a.png', type: SharedMediaType.image, mimeType: 'image/png'),
      ]);
      expect(s!.images, isEmpty);
      expect(s.skipped, 2);
    });

    test('a private dir nested inside an allowed one stays private', () async {
      final nested = Directory('${d.cache}/private')..createSync();
      final policy = SharedPathPolicy(readable: [d.cache], private: [nested.path]);
      final f = d.file(nested.path, 'x.png', 'x');
      final s = await shareFromMedia(
          [SharedMediaFile(path: f, type: SharedMediaType.image, mimeType: 'image/png')], policy: policy);
      expect(s!.skipped, 1);
    });
  });

  group('SaveToNotesScreen', () {
    late MockApi api;
    late MemorySettingsStore store;
    setUpAll(registerFallbacks);
    setUp(() {
      api = MockApi();
      store = MemorySettingsStore(const AppSettings(lastShareVault: 'v2'));
      when(() => api.tree(any())).thenAnswer((_) async => Tree(folders: const ['Inbox'], notes: [
            meta('x', path: 'Inbox/Hello.md', title: 'Hello'),
          ]));
    });

    Future<void> pump(WidgetTester tester, IncomingShare share) async {
      tester.view.physicalSize = const Size(800, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await pumpScreen(
        tester,
        api,
        SaveToNotesScreen(share: share, vaults: const [work, home, shared]),
        pushed: true,
        overrides: [
          settingsStoreProvider.overrideWithValue(store),
          initialSettingsProvider.overrideWithValue(store.value),
          readSharedFileProvider.overrideWithValue((p) async => [1, 2, 3]),
        ],
      );
    }

    testWidgets('defaults to the last used vault; only writable vaults are offered', (tester) async {
      await pump(tester, const IncomingShare(text: 'Hello\nworld'));
      expect(find.text('Home'), findsOneWidget);
      await tester.tap(find.byKey(const Key('share-vault')));
      await tester.pumpAndSettle();
      expect(find.text('Work'), findsWidgets);
      expect(find.text('Shared'), findsNothing);
      await tester.tap(find.text('Home').last);
      await tester.pumpAndSettle();
      expect(find.text('Hello\nworld'), findsOneWidget); // preview
    });

    testWidgets('saves text as a unique Inbox note and remembers the vault', (tester) async {
      when(() => api.createNote('v1', 'Inbox/Hello 2.md', body: 'Hello\nworld\n'))
          .thenAnswer((_) async => created('Inbox/Hello 2.md', ''));
      await pump(tester, const IncomingShare(text: 'Hello\nworld'));
      await tester.tap(find.byKey(const Key('share-vault')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Work').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      verify(() => api.createNote('v1', 'Inbox/Hello 2.md', body: 'Hello\nworld\n')).called(1);
      expect(find.text('Saved to Inbox/Hello 2.md in Work.'), findsOneWidget);
      expect(find.text('launch'), findsOneWidget); // closed
      expect(store.value.lastShareVault, 'v1');
    });

    testWidgets('a lost race on the path takes the next number', (tester) async {
      when(() => api.createNote('v2', 'Inbox/Note.md', body: any(named: 'body')))
          .thenThrow(PathTakenException(409, 'path_taken'));
      when(() => api.createNote('v2', 'Inbox/Note 2.md', body: any(named: 'body')))
          .thenAnswer((_) async => created('Inbox/Note 2.md', ''));
      await pump(tester, const IncomingShare(text: 'Note'));
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      verify(() => api.createNote('v2', 'Inbox/Note 2.md', body: 'Note\n')).called(1);
    });

    testWidgets('images upload into Inbox/ (renamed on a clash there) and are embedded', (tester) async {
      // A name at the top level or in another folder is no clash; one in Inbox/ is.
      when(() => api.listFiles('v2'))
          .thenAnswer((_) async => [fileMeta('a.jpg', folder: 'inbox'), fileMeta('b.png', folder: ''), fileMeta('b.png', folder: 'Trip')]);
      when(() => api.uploadFile('v2', 'a 2.jpg', 'image/jpeg', 3, any(), folder: 'Inbox')).thenAnswer((_) async => fileMeta('a 2.jpg'));
      when(() => api.uploadFile('v2', 'b.png', 'image/png', 3, any(), folder: 'Inbox')).thenThrow(PathTakenException(409, 'path_taken'));
      when(() => api.uploadFile('v2', 'b 2.png', 'image/png', 3, any(), folder: 'Inbox')).thenAnswer((_) async => fileMeta('b 2.png'));
      when(() => api.createNote('v2', any(), body: any(named: 'body')))
          .thenAnswer((inv) async => created(inv.positionalArguments[1] as String, ''));
      await pump(
        tester,
        const IncomingShare(images: [
          SharedFile(path: '/c/a.jpg', mimeType: 'image/jpeg'),
          SharedFile(path: '/c/b.png'),
        ]),
      );
      await tester.enterText(find.byKey(const Key('share-title')), 'Photos');
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      verify(() => api.createNote('v2', 'Inbox/Photos.md', body: '![[a 2.jpg]]\n![[b 2.png]]\n')).called(1);
      verifyNever(() => api.uploadFile(any(), any(), any(), any(), any(), folder: ''));
    });

    testWidgets('a missing Inbox/ is created before the first image goes in', (tester) async {
      when(() => api.listFiles('v2')).thenAnswer((_) async => const []);
      var made = false;
      when(() => api.createFolder('v2', 'Inbox')).thenAnswer((_) async {
        made = true;
        return 'Inbox';
      });
      when(() => api.uploadFile('v2', 'a.jpg', 'image/jpeg', 3, any(), folder: 'Inbox')).thenAnswer((_) async {
        if (!made) throw NotFoundException(404, 'folder_not_found');
        return fileMeta('a.jpg');
      });
      when(() => api.createNote('v2', any(), body: any(named: 'body')))
          .thenAnswer((inv) async => created(inv.positionalArguments[1] as String, ''));
      await pump(tester, const IncomingShare(images: [SharedFile(path: '/c/a.jpg', mimeType: 'image/jpeg')]));
      await tester.enterText(find.byKey(const Key('share-title')), 'Photo');
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      verify(() => api.createFolder('v2', 'Inbox')).called(1);
      verify(() => api.uploadFile('v2', 'a.jpg', 'image/jpeg', 3, any(), folder: 'Inbox')).called(2);
      verify(() => api.createNote('v2', 'Inbox/Photo.md', body: '![[a.jpg]]\n')).called(1);
    });

    testWidgets('a title with a slash is refused', (tester) async {
      await pump(tester, const IncomingShare(text: 'x'));
      await tester.enterText(find.byKey(const Key('share-title')), 'a/b');
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(find.text('Enter a title without “/”.'), findsOneWidget);
      verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
    });

    testWidgets('says how many shared files were left out', (tester) async {
      await pump(tester, const IncomingShare(text: 'x', skipped: 2));
      expect(find.byKey(const Key('share-skipped')), findsOneWidget);
      expect(find.textContaining('2 shared files were left out'), findsOneWidget);
    });

    testWidgets('only refused files: explains, nothing to save', (tester) async {
      await pump(tester, const IncomingShare(skipped: 1));
      expect(find.textContaining('1 shared file was left out'), findsOneWidget);
      final save = tester.widget<ButtonStyleButton>(find.ancestor(
          of: find.text('Save'), matching: find.byWidgetPredicate((w) => w is ButtonStyleButton)));
      expect(save.onPressed, isNull);
    });

    testWidgets('no writable vault: explains, no save', (tester) async {
      await pumpScreen(
        tester,
        api,
        const SaveToNotesScreen(share: IncomingShare(text: 'x'), vaults: [shared]),
        overrides: [settingsStoreProvider.overrideWithValue(store)],
      );
      expect(find.textContaining('no library you can write to'), findsOneWidget);
      expect(find.text('Save'), findsNothing);
    });
  });

  group('pending share -> HomeScreen', () {
    late MockApi api;
    late MockAuth auth;
    setUp(() {
      api = MockApi();
      auth = MockAuth();
      when(() => auth.current).thenReturn(const SignedOut());
      when(() => api.me()).thenAnswer((_) async => const Me(userId: 'u', email: 'e', name: 'n', vaults: [work, home]));
    });

    Future<ProviderContainer> pumpHome(WidgetTester tester, FakeInbox inbox) async {
      final container = ProviderContainer(
        overrides: [
          apiProvider.overrideWithValue(api),
          authProvider.overrideWithValue(auth),
          shareInboxProvider.overrideWithValue(inbox),
        ],
        retry: (_, _) => null,
      );
      addTearDown(container.dispose);
      listenForShares(container, inbox);
      await tester.pumpWidget(UncontrolledProviderScope(
        container: container,
        child: const MaterialApp(home: HomeScreen()),
      ));
      await tester.pumpAndSettle();
      return container;
    }

    testWidgets('a cold-start share opens Save to My Assistant once the vaults load', (tester) async {
      final inbox = FakeInbox()..first = const IncomingShare(text: 'from launch');
      final c = await pumpHome(tester, inbox);
      expect(find.text('Save to My Assistant'), findsOneWidget);
      expect(find.text('from launch'), findsWidgets);
      expect(c.read(pendingShareProvider), isNull);
      expect(inbox.resets, 1);
    });

    testWidgets('a share while running opens Save to My Assistant', (tester) async {
      final inbox = FakeInbox();
      await pumpHome(tester, inbox);
      expect(find.text('Save to My Assistant'), findsNothing);
      inbox.controller.add(const IncomingShare(text: 'later'));
      await tester.pumpAndSettle();
      expect(find.text('Save to My Assistant'), findsOneWidget);
      expect(find.text('later'), findsWidgets);
    });
  });
}

/// A fake app sandbox: cache (where the share plugin copies streams), support and
/// documents (private), and the root standing in for the rest of the filesystem.
class SandboxDirs {
  SandboxDirs._(this.root);
  factory SandboxDirs.create() {
    final d = SandboxDirs._(Directory.systemTemp.createTempSync('share-in-').resolveSymbolicLinksSync());
    for (final p in [d.cache, d.support, d.documents]) {
      Directory(p).createSync();
    }
    return d;
  }
  final String root;
  String get cache => '$root/cache';
  String get support => '$root/support';
  String get documents => '$root/documents';
  SharedPathPolicy get policy => SharedPathPolicy(readable: [cache], private: [support, documents]);

  String file(String dir, String name, String content) {
    final f = File('$dir/$name')..writeAsStringSync(content);
    return f.path;
  }

  void dispose() => Directory(root).deleteSync(recursive: true);
}
