import 'dart:async';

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

FileMeta fileMeta(String name) =>
    FileMeta(id: 'f-$name', name: name, size: 3, contentType: 'image/png', status: 'ready', createdAt: '', createdBy: '');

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
      final s = await shareFromMedia(
        [
          SharedMediaFile(path: 'hello', type: SharedMediaType.text, mimeType: 'text/plain'),
          SharedMediaFile(path: 'https://x.test', type: SharedMediaType.url),
          SharedMediaFile(path: '/cache/notes.txt', type: SharedMediaType.text, mimeType: 'text/plain'),
          SharedMediaFile(path: '/cache/a.jpg', type: SharedMediaType.image, mimeType: 'image/jpeg'),
          SharedMediaFile(path: '/cache/v.mp4', type: SharedMediaType.video),
        ],
        readText: (p) async => p == '/cache/notes.txt' ? 'from file' : null,
      );
      expect(s!.text, 'hello\n\nhttps://x.test\n\nfrom file');
      expect(s.images.single.name, 'a.jpg');
      expect(await shareFromMedia([SharedMediaFile(path: '/v.mp4', type: SharedMediaType.video)]), isNull);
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

    testWidgets('images upload as attachments (renamed on a clash) and are embedded', (tester) async {
      when(() => api.listFiles('v2')).thenAnswer((_) async => [fileMeta('a.jpg')]);
      when(() => api.uploadFile('v2', 'a 2.jpg', 'image/jpeg', [1, 2, 3])).thenAnswer((_) async => fileMeta('a 2.jpg'));
      when(() => api.uploadFile('v2', 'b.png', 'image/png', [1, 2, 3])).thenThrow(PathTakenException(409, 'path_taken'));
      when(() => api.uploadFile('v2', 'b 2.png', 'image/png', [1, 2, 3])).thenAnswer((_) async => fileMeta('b 2.png'));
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
    });

    testWidgets('a title with a slash is refused', (tester) async {
      await pump(tester, const IncomingShare(text: 'x'));
      await tester.enterText(find.byKey(const Key('share-title')), 'a/b');
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(find.text('Enter a title without “/”.'), findsOneWidget);
      verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
    });

    testWidgets('no writable vault: explains, no save', (tester) async {
      await pumpScreen(
        tester,
        api,
        const SaveToNotesScreen(share: IncomingShare(text: 'x'), vaults: [shared]),
        overrides: [settingsStoreProvider.overrideWithValue(store)],
      );
      expect(find.textContaining('no vault you can write to'), findsOneWidget);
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

    testWidgets('a cold-start share opens Save to Notes once the vaults load', (tester) async {
      final inbox = FakeInbox()..first = const IncomingShare(text: 'from launch');
      final c = await pumpHome(tester, inbox);
      expect(find.text('Save to Notes'), findsOneWidget);
      expect(find.text('from launch'), findsWidgets);
      expect(c.read(pendingShareProvider), isNull);
      expect(inbox.resets, 1);
    });

    testWidgets('a share while running opens Save to Notes', (tester) async {
      final inbox = FakeInbox();
      await pumpHome(tester, inbox);
      expect(find.text('Save to Notes'), findsNothing);
      inbox.controller.add(const IncomingShare(text: 'later'));
      await tester.pumpAndSettle();
      expect(find.text('Save to Notes'), findsOneWidget);
      expect(find.text('later'), findsWidgets);
    });
  });
}
