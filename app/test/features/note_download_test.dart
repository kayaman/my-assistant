import 'dart:convert';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/download/file_saver.dart';
import 'package:notes_app/features/download/note_download.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_actions.dart';

import 'fake_saver.dart';
import 'helpers.dart';

FileMeta file(String id, String name) => FileMeta(
      id: id,
      name: name,
      size: 1,
      contentType: 'image/png',
      status: 'ready',
      createdAt: '',
      createdBy: '',
    );

class _Launcher extends ConsumerWidget {
  const _Launcher(this.run);
  final Future<void> Function(BuildContext context, WidgetRef ref) run;
  @override
  Widget build(BuildContext context, WidgetRef ref) =>
      Center(child: TextButton(onPressed: () => run(context, ref), child: const Text('go')));
}

void main() {
  late MockApi api;
  late FakeSaver saver;
  late List<Uri> fetched;

  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    saver = FakeSaver();
    fetched = [];
  });

  Future<void> pump(WidgetTester tester, Widget child) => pumpScreen(tester, api, child, overrides: [
        fileSaverProvider.overrideWithValue(saver),
        fetchBytesProvider.overrideWithValue((u) async {
          fetched.add(u);
          return Uint8List.fromList(utf8.encode('bytes of ${u.path}'));
        }),
      ]);

  group('note menu', () {
    Future<void> openMenu(WidgetTester tester, {required bool online, bool canEdit = true}) async {
      await pump(
        tester,
        NoteActionsMenu(note: meta('n1'), canEdit: canEdit, pinned: false, online: online, onSelected: (_) {}),
      );
      await tester.tap(find.byTooltip('Note actions'));
      await tester.pumpAndSettle();
    }

    testWidgets('has Download…, for viewers too', (tester) async {
      await openMenu(tester, online: true, canEdit: false);
      expect(find.text('Download…'), findsOneWidget);
    });

    testWidgets('Download… stays enabled offline (.md works from the local copy)', (tester) async {
      await openMenu(tester, online: false);
      final item = tester.widget<PopupMenuItem<NoteAction>>(
          find.ancestor(of: find.text('Download…'), matching: find.byType(PopupMenuItem<NoteAction>)));
      expect(item.enabled, isTrue);
    });
  });

  group('download sheet', () {
    NoteDownloadFormat? picked;

    Future<void> openSheet(WidgetTester tester, {required bool online, required bool files}) async {
      picked = null;
      await pump(
        tester,
        _Launcher((c, _) async => picked = await showNoteDownloadSheet(c, online: online, embedsFiles: files)),
      );
      await tester.tap(find.text('go'));
      await tester.pumpAndSettle();
    }

    testWidgets('online, with embedded files: both formats, no PDF', (tester) async {
      await openSheet(tester, online: true, files: true);
      expect(find.text('Markdown (.md)'), findsOneWidget);
      expect(find.text('Markdown with attachments (.zip)'), findsOneWidget);
      expect(find.textContaining('PDF'), findsNothing);
      await tester.tap(find.text('Markdown with attachments (.zip)'));
      await tester.pumpAndSettle();
      expect(picked, NoteDownloadFormat.zip);
    });

    testWidgets('no embedded files: no zip entry', (tester) async {
      await openSheet(tester, online: true, files: false);
      expect(find.text('Markdown (.md)'), findsOneWidget);
      expect(find.text('Markdown with attachments (.zip)'), findsNothing);
      await tester.tap(find.text('Markdown (.md)'));
      await tester.pumpAndSettle();
      expect(picked, NoteDownloadFormat.markdown);
    });

    testWidgets('offline: the zip is disabled with the online-only hint, .md works', (tester) async {
      await openSheet(tester, online: false, files: true);
      final zip = tester.widget<ListTile>(
          find.ancestor(of: find.text('Markdown with attachments (.zip)'), matching: find.byType(ListTile)));
      expect(zip.enabled, isFalse);
      expect(find.text(onlineOnlyHint), findsOneWidget);
      await tester.tap(find.text('Markdown with attachments (.zip)'));
      await tester.pumpAndSettle();
      expect(find.text('Markdown (.md)'), findsOneWidget); // still open
      await tester.tap(find.text('Markdown (.md)'));
      await tester.pumpAndSettle();
      expect(picked, NoteDownloadFormat.markdown);
    });
  });

  group('saving', () {
    testWidgets('.md: the body as stored, as <title>.md', (tester) async {
      await pump(
        tester,
        _Launcher((c, r) => saveNoteMarkdown(c, r, title: 'Plan: v2', body: '# Plan\nbody ✓')),
      );
      await tester.tap(find.text('go'));
      await tester.pumpAndSettle();
      final (name, bytes, mime) = saver.saved.single;
      expect(name, 'Plan_ v2.md');
      expect(utf8.decode(bytes), '# Plan\nbody ✓');
      expect(mime, 'text/markdown');
      expect(find.text('Saved Plan_ v2.md'), findsOneWidget);
      verifyZeroInteractions(api);
    });

    testWidgets('.zip: the note plus each embedded file, fetched through the file API', (tester) async {
      when(() => api.listFiles('v1')).thenAnswer((_) async => [file('f1', 'cat.png'), file('f2', 'other.png')]);
      when(() => api.fileUrl('v1', 'f1', download: any(named: 'download')))
          .thenAnswer((_) async => Uri.parse('https://s3.test/f1'));
      const body = 'Look ![[cat.png|200]] and ![[CAT.png]] ![[missing.pdf]]';
      await pump(
        tester,
        _Launcher((c, r) => saveNoteZip(c, r, vaultId: 'v1', title: 'Pets', body: body)),
      );
      await tester.tap(find.text('go'));
      await tester.pumpAndSettle();
      expect(fetched, [Uri.parse('https://s3.test/f1')]);
      final (name, bytes, mime) = saver.saved.single;
      expect(name, 'Pets.zip');
      expect(mime, 'application/zip');
      final zip = ZipDecoder().decodeBytes(bytes);
      expect(zip.files.map((f) => f.name), ['Pets.md', 'attachments/cat.png']);
      expect(utf8.decode(zip.files.first.content), body);
      expect(utf8.decode(zip.files.last.content), 'bytes of /f1');
      expect(find.text('Saved Pets.zip'), findsOneWidget);
    });

    testWidgets('.zip: a failed fetch is "Couldn’t save"', (tester) async {
      when(() => api.listFiles('v1')).thenAnswer((_) async => [file('f1', 'cat.png')]);
      when(() => api.fileUrl('v1', 'f1', download: any(named: 'download'))).thenThrow(Exception('offline'));
      await pump(
        tester,
        _Launcher((c, r) => saveNoteZip(c, r, vaultId: 'v1', title: 'Pets', body: '![[cat.png]]')),
      );
      await tester.tap(find.text('go'));
      await tester.pumpAndSettle();
      expect(saver.saved, isEmpty);
      expect(find.text('Couldn’t save Pets.zip'), findsOneWidget);
    });
  });
}
