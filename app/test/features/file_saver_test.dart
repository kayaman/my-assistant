import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/features/download/file_saver.dart';

/// Records what [saveDownload] was asked to save; answers with [result] or throws [error].
class FakeSaver implements FileSaver {
  FakeSaver({this.result = SaveResult.saved, this.error});
  final SaveResult result;
  final Object? error;
  final saved = <(String, List<int>, String)>[];

  @override
  Future<SaveResult> save(String name, Uint8List bytes, {required String mimeType}) async {
    saved.add((name, bytes, mimeType));
    if (error != null) throw error!;
    return result;
  }
}

void main() {
  late Directory tmp;
  setUp(() => tmp = Directory.systemTemp.createTempSync('saver'));
  tearDown(() => tmp.deleteSync(recursive: true));

  group('PlatformFileSaver', () {
    test('the save dialog writes the bytes: saved', () async {
      final calls = <(String, Uint8List, String)>[];
      final saver = PlatformFileSaver(
        saveDialog: (name, bytes, mime) async {
          calls.add((name, bytes, mime));
          return Uri.file('/x/$name');
        },
        shareFile: (_) async => fail('no share when saving worked'),
        tempDir: () async => tmp,
      );
      expect(await saver.save('a.md', Uint8List.fromList([1]), mimeType: 'text/markdown'), SaveResult.saved);
      expect(calls.single.$1, 'a.md');
      expect(calls.single.$3, 'text/markdown');
    });

    test('a cancelled dialog is cancelled, not shared', () async {
      final saver = PlatformFileSaver(
        saveDialog: (_, _, _) async => null,
        shareFile: (_) async => fail('no share on cancel'),
        tempDir: () async => tmp,
      );
      expect(await saver.save('a.md', Uint8List(0), mimeType: 'text/markdown'), SaveResult.cancelled);
    });

    test('saving fails or is unsupported: shares a temp file with that name', () async {
      String? sharedPath;
      List<int>? sharedBytes;
      final saver = PlatformFileSaver(
        saveDialog: (_, _, _) async => throw UnimplementedError('saveFile'),
        shareFile: (path) async {
          sharedPath = path;
          sharedBytes = File(path).readAsBytesSync();
        },
        tempDir: () async => tmp,
      );
      expect(await saver.save('My note.zip', Uint8List.fromList([7, 8]), mimeType: 'application/zip'), SaveResult.shared);
      expect(sharedPath, endsWith('/My note.zip'));
      expect(sharedBytes, [7, 8]);
    });

    test('neither works: the share error is thrown', () async {
      final saver = PlatformFileSaver(
        saveDialog: (_, _, _) async => throw Exception('no dialog'),
        shareFile: (_) async => throw Exception('no share'),
        tempDir: () async => tmp,
      );
      expect(() => saver.save('a.md', Uint8List(0), mimeType: 'text/markdown'), throwsException);
    });
  });

  group('saveDownload', () {
    Future<ScaffoldMessengerState> messenger(WidgetTester tester) async {
      await tester.pumpWidget(const MaterialApp(home: Scaffold(body: SizedBox())));
      return tester.state<ScaffoldMessengerState>(find.byType(ScaffoldMessenger));
    }

    testWidgets('saved: "Saved <name>"', (tester) async {
      final saver = FakeSaver();
      final ok = await saveDownload(await messenger(tester), saver, 'Plan.md', [1], mimeType: 'text/markdown');
      await tester.pump();
      expect(ok, isTrue);
      expect(find.text('Saved Plan.md'), findsOneWidget);
      expect(saver.saved.single.$1, 'Plan.md');
    });

    testWidgets('failed: "Couldn’t save <name>"', (tester) async {
      final ok = await saveDownload(await messenger(tester), FakeSaver(error: Exception('x')), 'Plan.md', [1],
          mimeType: 'text/markdown');
      await tester.pump();
      expect(ok, isFalse);
      expect(find.text('Couldn’t save Plan.md'), findsOneWidget);
    });

    testWidgets('cancelled or handed to the share sheet: no snack bar', (tester) async {
      final m = await messenger(tester);
      await saveDownload(m, FakeSaver(result: SaveResult.cancelled), 'a.md', [1], mimeType: 'text/markdown');
      await saveDownload(m, FakeSaver(result: SaveResult.shared), 'a.md', [1], mimeType: 'text/markdown');
      await tester.pump();
      expect(find.byType(SnackBar), findsNothing);
    });
  });
}
