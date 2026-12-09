import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/files_screen.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_preview.dart';

import 'helpers.dart';

FileMeta file(String id, String name, {int size = 2048, String status = 'ready', String type = 'image/png'}) =>
    FileMeta(id: id, name: name, size: size, contentType: type, status: status, createdAt: '', createdBy: '');

void main() {
  late MockApi api;
  final opened = <Uri>[];

  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    opened.clear();
    when(() => api.listFiles('v1')).thenAnswer((_) async => [
          file('f1', 'diagram.png', size: 2048),
          file('f2', 'big.pdf', size: 5 * 1024 * 1024, type: 'application/pdf'),
          file('f3', 'half.zip', status: 'pending', type: 'application/zip'),
        ]);
  });

  Future<void> pump(WidgetTester tester, VaultSummary vault, {PickedFile? picked}) => pumpScreen(
        tester,
        api,
        FilesScreen(vault: vault),
        overrides: [
          pickFileProvider.overrideWithValue(() async => picked),
          openUrlProvider.overrideWithValue((u) async => opened.add(u)),
        ],
      ).then((_) => tester.pumpAndSettle());

  test('helpers', () {
    expect(formatBytes(512), '512 B');
    expect(formatBytes(2048), '2.0 KB');
    expect(formatBytes(maxFileBytes), '200 MB');
    expect(contentTypeFor('a.PNG'), 'image/png');
    expect(contentTypeFor('notes.weird'), 'application/octet-stream');
    expect(contentTypeFor('.env'), 'application/octet-stream');
    expect(cleanFileName('a/b[1]|#.png'), 'a-b-1---.png');
    expect(checkFileSize(maxFileBytes), isNull);
    expect(checkFileSize(maxFileBytes + 1), contains('up to 200 MB'));
    expect(checkFileSize(0), 'That file is empty.');
  });

  testWidgets('lists files with size and pending status', (tester) async {
    await pump(tester, editorVault);
    expect(find.text('diagram.png'), findsOneWidget);
    expect(find.text('2.0 KB'), findsOneWidget);
    expect(find.text('5.0 MB'), findsOneWidget);
    expect(find.text('Uploading… / incomplete'), findsOneWidget);
    expect(find.byIcon(Icons.picture_as_pdf_outlined), findsOneWidget);
  });

  testWidgets('viewer sees no upload or delete', (tester) async {
    await pump(tester, viewerVault);
    expect(find.text('Upload'), findsNothing);
    await tester.tap(find.byTooltip('Actions for diagram.png'));
    await tester.pumpAndSettle();
    expect(find.text('Download'), findsOneWidget);
    expect(find.text('Move to trash'), findsNothing);
  });

  testWidgets('editor sees upload and delete', (tester) async {
    await pump(tester, editorVault);
    expect(find.text('Upload'), findsOneWidget);
    await tester.tap(find.byTooltip('Actions for diagram.png'));
    await tester.pumpAndSettle();
    expect(find.text('Move to trash'), findsOneWidget);
  });

  testWidgets('rejects a file over 200 MB without calling the API', (tester) async {
    var read = false;
    await pump(
      tester,
      editorVault,
      picked: PickedFile(name: 'huge.mov', size: maxFileBytes + 1, read: () {
        read = true;
        return const Stream.empty();
      }),
    );
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Attachments can be up to 200 MB'), findsOneWidget);
    expect(read, isFalse);
    verifyNever(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder')));
  });

  testWidgets('uploads with a content type from the extension and refreshes', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder'))).thenAnswer((_) async => file('f9', 'pic.jpg'));
    await pump(tester, editorVault, picked: PickedFile(name: 'pic.jpg', size: 3, read: () => Stream.value([1, 2, 3])));
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    verify(() => api.uploadFile('v1', 'pic.jpg', 'image/jpeg', 3, any(), folder: '')).called(1);
    verify(() => api.listFiles('v1')).called(2);
    expect(find.text('Uploaded “pic.jpg”.'), findsOneWidget);
  });

  testWidgets('path_taken shows "already exists"', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder'))).thenThrow(PathTakenException(409, 'path_taken'));
    await pump(tester, editorVault, picked: PickedFile(name: 'diagram.png', size: 3, read: () => Stream.value([1, 2, 3])));
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    expect(find.text('A file named “diagram.png” already exists.'), findsOneWidget);
  });

  testWidgets('tap opens the presigned URL; Download asks for download=true', (tester) async {
    when(() => api.fileUrl('v1', 'f1', download: any(named: 'download'))).thenAnswer(
      (i) async => Uri.parse('https://s3/f1?dl=${i.namedArguments[#download]}'),
    );
    await pump(tester, viewerVault);
    await tester.tap(find.text('diagram.png'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Actions for diagram.png'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Download'));
    await tester.pumpAndSettle();
    expect(opened, [Uri.parse('https://s3/f1?dl=false'), Uri.parse('https://s3/f1?dl=true')]);
  });

  testWidgets('copy embed puts ![[name]] on the clipboard', (tester) async {
    String? clip;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') clip = (call.arguments as Map)['text'] as String;
      return null;
    });
    await pump(tester, viewerVault);
    await tester.tap(find.byTooltip('Actions for diagram.png'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Copy embed'));
    await tester.pumpAndSettle();
    expect(clip, '![[diagram.png]]');
  });

  testWidgets('move to trash refreshes; Undo restores it', (tester) async {
    when(() => api.deleteFile('v1', 'f2')).thenAnswer((_) async {});
    when(() => api.restoreFile('v1', 'f2'))
        .thenAnswer((_) async => file('f2', 'big.pdf', size: 5 * 1024 * 1024, type: 'application/pdf'));
    await pump(tester, editorVault);
    await tester.tap(find.byTooltip('Actions for big.pdf'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Move to trash'));
    await tester.pumpAndSettle();
    verify(() => api.deleteFile('v1', 'f2')).called(1);
    verify(() => api.listFiles('v1')).called(2);
    expect(find.text('Moved “big.pdf” to the trash.'), findsOneWidget);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    verify(() => api.restoreFile('v1', 'f2')).called(1);
    verify(() => api.listFiles('v1')).called(1);
  });

  /// A note preview with FilesScreen pushed above it, both in one ProviderScope.
  Future<void> pumpPreviewThenFiles(WidgetTester tester, Stream<List<int>> Function() read) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiProvider.overrideWithValue(api),
        pickFileProvider.overrideWithValue(() async => PickedFile(name: 'new.png', size: 3, read: read)),
        openUrlProvider.overrideWithValue((u) async => opened.add(u)),
      ],
      retry: (_, _) => null,
      child: MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            appBar: AppBar(
              actions: [
                IconButton(
                  tooltip: 'Files',
                  icon: const Icon(Icons.attach_file),
                  onPressed: () => Navigator.of(context)
                      .push(MaterialPageRoute<void>(builder: (_) => const FilesScreen(vault: editorVault))),
                ),
              ],
            ),
            body: NotePreview(vault: editorVault, body: '![[new.png]]', isResolved: (_) => false, onWikilink: (_) {}),
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();
  }

  testWidgets('an upload refreshes embeds in an open note preview', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder'))).thenAnswer((_) async {
      when(() => api.listFiles('v1')).thenAnswer((_) async => [file('f9', 'new.png', type: 'application/pdf')]);
      return file('f9', 'new.png');
    });
    await pumpPreviewThenFiles(tester, () => Stream.value([1, 2, 3]));
    expect(find.byTooltip('No attachment named “new.png”'), findsOneWidget);
    await tester.tap(find.byTooltip('Files'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.byTooltip('No attachment named “new.png”'), findsNothing);
    expect(find.widgetWithText(ActionChip, 'new.png'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  });

  testWidgets('an upload that finishes after leaving the screen still refreshes, without errors',
      (tester) async {
    final bytes = Completer<List<int>>();
    when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder'))).thenAnswer((inv) async {
      // The upload streams the file: it ends after the last byte was read.
      await (inv.positionalArguments[4] as Stream<List<int>> Function())().drain<void>();
      when(() => api.listFiles('v1')).thenAnswer((_) async => [file('f9', 'new.png', type: 'application/pdf')]);
      return file('f9', 'new.png');
    });
    await pumpPreviewThenFiles(tester, () => bytes.future.asStream());
    await tester.tap(find.byTooltip('Files'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Upload'));
    await tester.pump();
    await tester.pageBack();
    await tester.pumpAndSettle();
    bytes.complete([1, 2, 3]);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.widgetWithText(ActionChip, 'new.png'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  });

  testWidgets('a failed picker after leaving the screen shows nothing and throws nothing', (tester) async {
    final pick = Completer<PickedFile?>();
    await pumpScreen(
      tester,
      api,
      const FilesScreen(vault: editorVault),
      pushed: true,
      overrides: [pickFileProvider.overrideWithValue(() => pick.future)],
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Upload'));
    await tester.pump();
    await tester.pageBack();
    await tester.pumpAndSettle();
    pick.completeError(Exception('no picker'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  testWidgets('a delete that finishes after leaving the screen throws nothing', (tester) async {
    final done = Completer<void>();
    when(() => api.deleteFile('v1', 'f1')).thenAnswer((_) => done.future);
    await pumpScreen(tester, api, const FilesScreen(vault: editorVault), pushed: true);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Actions for diagram.png'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Move to trash'));
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    done.complete();
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
