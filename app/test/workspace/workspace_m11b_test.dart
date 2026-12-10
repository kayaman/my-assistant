// M11b in the workspace, with a real sync engine: attachments in the tree, a folder kept
// offline (downloaded, counted in the sync chip), its embeds read from the device offline.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const me = Me(userId: 'u1', email: 'a@b', name: 'A', vaults: [editorVault]);

const plan = NoteMeta(
    id: 'n1', path: 'Trip/Plan.md', title: 'Plan', tags: [], version: 1, updatedAt: '', updatedBy: '');
const photo = TreeFile(id: 'f1', name: 'photo.png', folder: 'Trip', size: 2048, contentType: 'image/png');

late MockApi api;
late MemoryOfflineStorage storage;
late ProviderContainer container;
Completer<void>? gate;
final downloads = <Uri>[];

void online() {
  when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((_) async => const TreeChanged(
      Tree(folders: ['Trip'], notes: [plan], files: [photo], filesListed: true), '"e1"'));
  when(() => api.notesBatch('v1', any())).thenAnswer((_) async => const NotesBatchRes(
        notes: [
          Note(
              id: 'n1',
              path: 'Trip/Plan.md',
              title: 'Plan',
              tags: [],
              version: 1,
              updatedAt: '',
              updatedBy: '',
              body: 'See ![[photo.png]]'),
        ],
        missing: [],
        deferred: [],
      ));
}

Future<void> pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  container = ProviderContainer(
    overrides: [
      apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true),
      offlineStorageProvider.overrideWithValue(storage),
      openDownloadProvider.overrideWithValue((url) async {
        downloads.add(url);
        await gate?.future;
        return Stream.value([1, 2, 3]);
      }),
    ],
    retry: (_, _) => null,
  );
  await container.read(meProvider.future);
  await tester.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: const MaterialApp(home: WorkspaceScreen(vault: editorVault)),
  ));
  await tester.pumpAndSettle();
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
  await tester.pumpAndSettle();
  container.dispose();
}

void main() {
  setUpAll(() => registerFallbackValue(<String>[]));

  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    gate = null;
    downloads.clear();
    when(() => api.me()).thenAnswer((_) async => me);
    when(() => api.tags(any())).thenAnswer((_) async => const []);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
    when(() => api.fileUrl('v1', any(), download: any(named: 'download')))
        .thenAnswer((i) async => Uri.parse('https://s3.test/${i.positionalArguments[1]}'));
    online();
  });

  testWidgets('keep a folder offline: downloaded with a count, then embedded from the device offline',
      (tester) async {
    await pump(tester);
    await tester.tap(find.text('Trip'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('file:f1')), findsOneWidget);

    gate = Completer<void>();
    await tester.tap(find.byKey(const ValueKey('folder-menu:Trip')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Keep attachments offline · 2.0 KB'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Downloading 1 attachment…'), findsOneWidget);
    gate!.complete();
    await tester.pumpAndSettle();
    expect(find.text('Downloading 1 attachment…'), findsNothing);
    expect(downloads, [Uri.parse('https://s3.test/f1')]);
    Map<String, String>? held;
    await tester.runAsync(() async => held = await storage.vault('u1', 'v1').heldFiles());
    expect(held!.keys, ['f1']);
    expect(find.byKey(const ValueKey('file:f1')), findsOneWidget);
    expect(
      find.descendant(of: find.byKey(const ValueKey('file:f1')), matching: find.byIcon(Icons.offline_pin_outlined)),
      findsOneWidget,
    );

    // Offline: the note's embed comes from the device.
    when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(const SocketException('x'));
    when(() => api.fileUrl(any(), any(), download: any(named: 'download'))).thenThrow(const SocketException('x'));
    await tester.pump(const Duration(seconds: 30));
    await tester.pumpAndSettle();
    expect(find.text('Offline'), findsOneWidget);
    await tester.tap(find.text('Plan'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('toggle-preview')));
    await tester.pumpAndSettle();
    final images = tester.widgetList<Image>(find.byType(Image)).map((i) => i.image).whereType<FileImage>();
    expect(images.map((i) => i.file.path), [held!['f1']]);
    await unmount(tester);
  });
}
