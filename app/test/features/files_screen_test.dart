import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/files_screen.dart';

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
    expect(formatBytes(maxFileBytes), '100 MB');
    expect(contentTypeFor('a.PNG'), 'image/png');
    expect(contentTypeFor('notes.weird'), 'application/octet-stream');
    expect(contentTypeFor('.env'), 'application/octet-stream');
    expect(cleanFileName('a/b[1]|#.png'), 'a-b-1---.png');
    expect(checkFileSize(maxFileBytes), isNull);
    expect(checkFileSize(maxFileBytes + 1), contains('up to 100 MB'));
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
    expect(find.text('Delete'), findsNothing);
  });

  testWidgets('editor sees upload and delete', (tester) async {
    await pump(tester, editorVault);
    expect(find.text('Upload'), findsOneWidget);
    await tester.tap(find.byTooltip('Actions for diagram.png'));
    await tester.pumpAndSettle();
    expect(find.text('Delete'), findsOneWidget);
  });

  testWidgets('rejects a file over 100 MB without calling the API', (tester) async {
    var read = false;
    await pump(
      tester,
      editorVault,
      picked: PickedFile(name: 'huge.mov', size: maxFileBytes + 1, read: () async {
        read = true;
        return [];
      }),
    );
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Attachments can be up to 100 MB'), findsOneWidget);
    expect(read, isFalse);
    verifyNever(() => api.uploadFile(any(), any(), any(), any()));
  });

  testWidgets('uploads with a content type from the extension and refreshes', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any())).thenAnswer((_) async => file('f9', 'pic.jpg'));
    await pump(tester, editorVault, picked: PickedFile(name: 'pic.jpg', size: 3, read: () async => [1, 2, 3]));
    await tester.tap(find.text('Upload'));
    await tester.pumpAndSettle();
    verify(() => api.uploadFile('v1', 'pic.jpg', 'image/jpeg', [1, 2, 3])).called(1);
    verify(() => api.listFiles('v1')).called(2);
    expect(find.text('Uploaded “pic.jpg”.'), findsOneWidget);
  });

  testWidgets('path_taken shows "already exists"', (tester) async {
    when(() => api.uploadFile(any(), any(), any(), any())).thenThrow(PathTakenException(409, 'path_taken'));
    await pump(tester, editorVault, picked: PickedFile(name: 'diagram.png', size: 3, read: () async => [1, 2, 3]));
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

  testWidgets('delete asks to confirm, then deletes and refreshes', (tester) async {
    when(() => api.deleteFile('v1', 'f2')).thenAnswer((_) async {});
    await pump(tester, editorVault);
    await tester.tap(find.byTooltip('Actions for big.pdf'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete'));
    await tester.pumpAndSettle();
    expect(find.text('Delete attachment?'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
    await tester.pumpAndSettle();
    verify(() => api.deleteFile('v1', 'f2')).called(1);
    verify(() => api.listFiles('v1')).called(2);
  });
}
