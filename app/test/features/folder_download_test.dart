import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/tree.dart';
import 'package:notes_app/features/download/file_saver.dart';
import 'package:notes_app/features/files/files_screen.dart';
import 'package:notes_app/features/transfer/transfer.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_tree.dart';

import 'fake_saver.dart';
import 'helpers.dart';

Job job(String status, {String? url, String? error}) =>
    Job(id: 'j1', kind: 'export', status: JobStatus.parse(status), createdAt: '', url: url, error: error);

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
  late List<Uri> opened;
  Object? fetchError;

  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    saver = FakeSaver();
    fetched = [];
    opened = [];
    fetchError = null;
  });

  List<Override> overrides() => [
        fileSaverProvider.overrideWithValue(saver),
        fetchBytesProvider.overrideWithValue((u) async {
          fetched.add(u);
          if (fetchError != null) throw fetchError!;
          return Uint8List.fromList([80, 75, 5, 6]);
        }),
        openUrlProvider.overrideWithValue((u) async => opened.add(u)),
        jobPollIntervalProvider.overrideWithValue(const Duration(seconds: 2)),
      ];

  group('folder menu', () {
    String? downloaded;

    Future<void> openFolderMenu(WidgetTester tester, {required bool canEdit, required bool online}) async {
      downloaded = null;
      await pumpScreen(
        tester,
        api,
        NoteTreeView(
          nodes: buildTree(const ['Projects'], [meta('n1', path: 'Projects/Plan.md')]),
          selectedId: null,
          canEdit: canEdit,
          online: online,
          onOpen: (_) {},
          onNewNote: (_) {},
          onNewFolder: (_) {},
          onDeleteFolder: (_) {},
          onDownloadFolder: (f) => downloaded = f,
          noteMenu: (_) => const SizedBox(),
        ),
      );
      await tester.tap(find.byTooltip('Folder actions'));
      await tester.pumpAndSettle();
    }

    PopupMenuItem<Object?> item(WidgetTester tester, String text) => tester.widget<PopupMenuItem<Object?>>(
        find.ancestor(of: find.textContaining(text), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));

    testWidgets('editors: Download folder (.zip) with the other folder actions', (tester) async {
      await openFolderMenu(tester, canEdit: true, online: true);
      expect(find.text('New note here'), findsOneWidget);
      expect(find.text('Download folder (.zip)'), findsOneWidget);
      await tester.tap(find.text('Download folder (.zip)'));
      await tester.pumpAndSettle();
      expect(downloaded, 'Projects');
    });

    testWidgets('viewers get a folder menu with only the download', (tester) async {
      await openFolderMenu(tester, canEdit: false, online: true);
      expect(find.text('Download folder (.zip)'), findsOneWidget);
      expect(find.text('New note here'), findsNothing);
      expect(find.text('Delete folder'), findsNothing);
    });

    testWidgets('offline: disabled, with the online-only hint', (tester) async {
      await openFolderMenu(tester, canEdit: true, online: false);
      expect(find.text('Download folder (.zip) ($onlineOnlyHint)'), findsOneWidget);
      expect(item(tester, 'Download folder').enabled, isFalse);
      await tester.tap(find.textContaining('Download folder'));
      await tester.pumpAndSettle();
      expect(downloaded, isNull);
    });
  });

  group('folder export job', () {
    Future<void> run(WidgetTester tester, String folder) async {
      await pumpScreen(
        tester,
        api,
        _Launcher((c, _) => exportFolder(c, ownerVault, folder)),
        overrides: overrides(),
      );
      await tester.tap(find.text('go'));
      await tester.pump();
      await tester.pump();
    }

    testWidgets('starts the export with the folder, polls, then saves the zip', (tester) async {
      when(() => api.startExport('v1', folder: 'Projects/Client A')).thenAnswer((_) async => job('queued'));
      var polls = 0;
      when(() => api.job('v1', 'j1'))
          .thenAnswer((_) async => ++polls < 2 ? job('running') : job('done', url: 'https://s3.test/f.zip'));
      await run(tester, 'Projects/Client A');
      expect(find.text('Download “Client A”'), findsOneWidget);
      expect(find.text('Waiting to start…'), findsOneWidget);
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(find.text('Preparing the zip…'), findsOneWidget);
      await tester.pump(const Duration(seconds: 2));
      await tester.pumpAndSettle();
      expect(fetched, [Uri.parse('https://s3.test/f.zip')]);
      final (name, bytes, mime) = saver.saved.single;
      expect(name, 'Client A.zip');
      expect(bytes, [80, 75, 5, 6]);
      expect(mime, 'application/zip');
      expect(opened, isEmpty); // saved on the device, not opened in a browser
      expect(find.text('Saved Client A.zip'), findsOneWidget);
      expect(find.byType(AlertDialog), findsNothing); // closes once saved
      verifyNever(() => api.startExport('v1'));
    });

    testWidgets('a failed download is "Couldn’t save", and Save again retries', (tester) async {
      when(() => api.startExport('v1', folder: 'Projects')).thenAnswer((_) async => job('done', url: 'https://s3.test/f.zip'));
      fetchError = Exception('network');
      await run(tester, 'Projects');
      await tester.pumpAndSettle();
      expect(find.text('Couldn’t save Projects.zip'), findsOneWidget);
      expect(saver.saved, isEmpty);
      expect(find.byType(AlertDialog), findsOneWidget);
      fetchError = null;
      await tester.tap(find.text('Save again'));
      await tester.pumpAndSettle();
      expect(saver.saved.single.$1, 'Projects.zip');
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('a job already running is explained', (tester) async {
      when(() => api.startExport('v1', folder: 'Projects')).thenThrow(ApiException(409, 'job_running'));
      await run(tester, 'Projects');
      await tester.pumpAndSettle();
      expect(find.text(jobErrorText('job_running')), findsOneWidget);
      expect(saver.saved, isEmpty);
    });
  });
}
