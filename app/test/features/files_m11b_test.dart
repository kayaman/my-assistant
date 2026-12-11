// M11b Files screen: files in folders (filter, upload into a folder, move), and offline use
// of the copies kept on the device.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/files_screen.dart';
import 'package:notes_app/offline/attachment_sync.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/providers.dart';

import 'helpers.dart';

FileMeta file(String id, String name, {String folder = '', int size = 2048}) => FileMeta(
    id: id,
    name: name,
    folder: folder,
    size: size,
    contentType: 'image/png',
    status: 'ready',
    createdAt: '',
    createdBy: '');

void main() {
  late MockApi api;
  final openedLocal = <String>[];
  final opened = <Uri>[];

  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    openedLocal.clear();
    opened.clear();
    when(() => api.listFiles('v1')).thenAnswer((_) async => [
          file('f1', 'a.png'),
          file('f2', 'b.png', folder: 'Trip'),
          file('f3', 'a.png', folder: 'Work'),
        ]);
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(
          folders: const ['Trip', 'Work'],
          notes: const [],
          files: [
            TreeFile(id: 'f1', name: 'a.png', size: 2048, contentType: 'image/png'),
            const TreeFile(id: 'f2', name: 'b.png', folder: 'Trip', size: 2048, contentType: 'image/png'),
          ],
          filesListed: true,
        ));
  });

  Future<void> pump(WidgetTester tester, {String folder = '', PickedFile? picked, bool online = true, Map<String, String> held = const {}}) async {
    await pumpScreen(
      tester,
      api,
      FilesScreen(vault: editorVault, folder: folder),
      overrides: [
        pickFileProvider.overrideWithValue(() async => picked),
        openUrlProvider.overrideWithValue((u) async => opened.add(u)),
        openLocalFileProvider.overrideWithValue((p, _, _) async => openedLocal.add(p)),
        syncStatusProvider('v1').overrideWith((ref) => Stream.value(SyncStatus(online: online))),
        attachmentStateProvider('v1').overrideWith((ref) => Stream.value(AttachmentState(held: held))),
      ],
    );
    await tester.pumpAndSettle();
  }

  testWidgets('rows show their folder; the filter shows one folder', (tester) async {
    await pump(tester);
    expect(find.text('Trip · 2.0 KB'), findsOneWidget);
    expect(find.text('Work · 2.0 KB'), findsOneWidget);
    await tester.tap(find.byKey(const Key('folder-filter')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Trip').last);
    await tester.pumpAndSettle();
    expect(find.text('b.png'), findsOneWidget);
    expect(find.text('a.png'), findsNothing);
  });

  testWidgets('uploads go to the open note’s folder', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder')))
        .thenAnswer((_) async => file('f9', 'pic.png', folder: 'Trip'));
    await pump(tester, folder: 'Trip', picked: PickedFile(name: 'pic.png', size: 3, read: () => Stream.value([1, 2, 3])));
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    verify(() => api.uploadFile('v1', 'pic.png', 'image/png', 3, any(), folder: 'Trip')).called(1);
    expect(find.text('Uploaded “pic.png” to Trip.'), findsOneWidget);
  });

  testWidgets('a folder picked in the filter takes the upload', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder')))
        .thenAnswer((_) async => file('f9', 'pic.png', folder: 'Work'));
    await pump(tester, folder: 'Trip', picked: PickedFile(name: 'pic.png', size: 3, read: () => Stream.value([1, 2, 3])));
    await tester.tap(find.byKey(const Key('folder-filter')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Work').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    verify(() => api.uploadFile('v1', 'pic.png', 'image/png', 3, any(), folder: 'Work')).called(1);
  });

  testWidgets('a name used in two folders is copied with its path', (tester) async {
    await pump(tester);
    expect(embedFor(file('f3', 'a.png', folder: 'Work'), [file('f1', 'a.png'), file('f3', 'a.png', folder: 'Work')]),
        '![[Work/a.png]]');
    expect(embedFor(file('f2', 'b.png', folder: 'Trip'), [file('f2', 'b.png', folder: 'Trip')]), '![[b.png]]');
  });

  Future<void> moveTo(WidgetTester tester, String fileName, String folderLabel) async {
    await tester.tap(find.byTooltip('Actions for $fileName').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Move to folder…'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(SimpleDialogOption, folderLabel));
    await tester.pumpAndSettle();
  }

  testWidgets('Move to folder… moves the file and refreshes', (tester) async {
    when(() => api.moveFile('v1', 'f2', 'Work')).thenAnswer((_) async => file('f2', 'b.png', folder: 'Work'));
    await pump(tester);
    await moveTo(tester, 'b.png', 'Work');
    verify(() => api.moveFile('v1', 'f2', 'Work')).called(1);
    verify(() => api.listFiles('v1')).called(2);
    expect(find.text('Moved “b.png” to Work.'), findsOneWidget);
  });

  testWidgets('Move: name taken there, or the folder is gone', (tester) async {
    when(() => api.moveFile('v1', 'f2', 'Work')).thenThrow(PathTakenException(409, 'path_taken'));
    when(() => api.moveFile('v1', 'f2', '')).thenThrow(NotFoundException(404, 'folder_not_found'));
    await pump(tester);
    await moveTo(tester, 'b.png', 'Work');
    expect(find.text('Work already has a file named “b.png”.'), findsOneWidget);
    await moveTo(tester, 'b.png', 'Library root');
    expect(find.text('That folder no longer exists.'), findsOneWidget);
  });

  testWidgets('offline: the tree’s files; kept ones open from the device, others wait', (tester) async {
    await pump(tester, online: false, held: {'f2': '/data/f2'});
    // The tree's files (Work/a.png is only in the server's list).
    expect(find.text('a.png'), findsOneWidget);
    expect(find.text('b.png'), findsOneWidget);
    expect(find.textContaining('available when online'), findsOneWidget);
    await tester.tap(find.text('a.png'));
    await tester.pumpAndSettle();
    expect(openedLocal, isEmpty);
    await tester.tap(find.text('b.png'));
    await tester.pumpAndSettle();
    expect(openedLocal, ['/data/f2']);
    final fab = tester.widget<FloatingActionButton>(find.byType(FloatingActionButton));
    expect(fab.onPressed, isNull);
  });
}
