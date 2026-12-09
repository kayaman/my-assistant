// M11b embeds: resolved per folder from the tree's files (else the files list), read from
// the device first, and a placeholder offline when not kept.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/attachment_open.dart';
import 'package:notes_app/offline/attachment_sync.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_preview.dart';

class MockApi extends Mock implements NotesApi {}

const vault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

TreeFile tf(String id, String folder, String name, {String type = 'image/png'}) =>
    TreeFile(id: id, name: name, folder: folder, size: 10, contentType: type);

void main() {
  late MockApi api;
  final openedLocal = <String>[];
  final openedUrls = <Uri>[];

  setUp(() {
    api = MockApi();
    openedLocal.clear();
    openedUrls.clear();
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(
          folders: const ['Trip'],
          notes: const [],
          files: [tf('root', '', 'photo.png'), tf('trip', 'Trip', 'photo.png'), tf('doc', 'Trip', 'plan.pdf', type: 'application/pdf')],
          filesListed: true,
        ));
    when(() => api.fileUrl('v1', any(), download: any(named: 'download')))
        .thenAnswer((i) async => Uri.parse('https://s3.test/${i.positionalArguments[1]}'));
  });

  Future<void> pump(WidgetTester tester, String body, {String folder = '', List<Override> overrides = const []}) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiProvider.overrideWithValue(api),
        openLocalFileProvider.overrideWithValue((p, _, _) async => openedLocal.add(p)),
        openUrlProvider.overrideWithValue((u) async => openedUrls.add(u)),
        ...overrides,
      ],
      retry: (_, _) => null,
      child: MaterialApp(
        home: Scaffold(
          body: NotePreview(
            vault: vault,
            noteFolder: folder,
            body: body,
            isResolved: (_) => true,
            onWikilink: (_) {},
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();
  }

  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }

  Iterable<String> networkUrls(WidgetTester tester) => tester
      .widgetList<Image>(find.byType(Image))
      .map((i) => i.image)
      .whereType<NetworkImage>()
      .map((n) => n.url);

  Iterable<String> filePaths(WidgetTester tester) => tester
      .widgetList<Image>(find.byType(Image))
      .map((i) => i.image)
      .whereType<FileImage>()
      .map((n) => n.file.path);

  testWidgets('a note in Trip embeds Trip’s photo, a root note the root one', (tester) async {
    await pump(tester, '![[photo.png]]', folder: 'Trip/Day 1');
    expect(networkUrls(tester), ['https://s3.test/trip']);
    await unmount(tester);
    await pump(tester, '![[photo.png]]');
    expect(networkUrls(tester), ['https://s3.test/root']);
    verifyNever(() => api.listFiles(any()));
    await unmount(tester);
  });

  testWidgets('a tree without files falls back to the files list', (tester) async {
    when(() => api.tree('v1')).thenAnswer((_) async => const Tree(folders: [], notes: []));
    when(() => api.listFiles('v1')).thenAnswer((_) async => const [
          FileMeta(
              id: 'old', name: 'photo.png', size: 1, contentType: 'image/png', status: 'ready', createdAt: '', createdBy: ''),
        ]);
    await pump(tester, '![[photo.png]]', folder: 'Trip');
    expect(networkUrls(tester), ['https://s3.test/old']);
    await unmount(tester);
  });

  testWidgets('a file kept on the device is read from it, online or not', (tester) async {
    await pump(tester, '![[photo.png]]\n\n![[plan.pdf]]', folder: 'Trip', overrides: [
      attachmentStateProvider('v1').overrideWith(
        (ref) => Stream.value(const AttachmentState(held: {'trip': '/data/trip', 'doc': '/data/doc'})),
      ),
    ]);
    expect(filePaths(tester), ['/data/trip']);
    expect(networkUrls(tester), isEmpty);
    await tester.tap(find.widgetWithText(ActionChip, 'plan.pdf'));
    await tester.pumpAndSettle();
    expect(openedLocal, ['/data/doc']);
    verifyNever(() => api.fileUrl(any(), any(), download: any(named: 'download')));
    await unmount(tester);
  });

  testWidgets('offline, a file not kept shows “available when online”', (tester) async {
    await pump(tester, '![[photo.png]]\n\n![[plan.pdf]]', folder: 'Trip', overrides: [
      syncStatusProvider('v1').overrideWith((ref) => Stream.value(const SyncStatus(online: false))),
    ]);
    expect(networkUrls(tester), isEmpty);
    expect(find.byTooltip('“photo.png” is available when online'), findsOneWidget);
    expect(find.byTooltip('“plan.pdf” is available when online'), findsOneWidget);
    verifyNever(() => api.fileUrl(any(), any(), download: any(named: 'download')));
    await unmount(tester);
  });

  testWidgets('online, a document opens its download link', (tester) async {
    await pump(tester, '![[plan.pdf]]', folder: 'Trip');
    await tester.tap(find.widgetWithText(ActionChip, 'plan.pdf'));
    await tester.pumpAndSettle();
    expect(openedUrls, [Uri.parse('https://s3.test/doc')]);
    await unmount(tester);
  });
}
