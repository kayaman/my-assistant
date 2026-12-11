import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/files_screen.dart';
import 'package:notes_app/features/transfer/transfer.dart';

import 'helpers.dart';

Job job(String status, {String kind = 'export', String? url, String? error, JobStats? stats}) => Job(
      id: 'j1',
      kind: kind,
      status: JobStatus.parse(status),
      createdAt: '',
      url: url,
      error: error,
      stats: stats,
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
  late List<Uri> opened;
  PickedZip? picked;

  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    opened = [];
    picked = null;
  });

  Future<void> pump(WidgetTester tester, Future<void> Function(BuildContext, WidgetRef) run) async {
    await pumpScreen(tester, api, _Launcher(run), overrides: [
      openUrlProvider.overrideWithValue((u) async => opened.add(u)),
      pickZipProvider.overrideWithValue(() async => picked),
      jobPollIntervalProvider.overrideWithValue(const Duration(seconds: 2)),
    ]);
    await tester.tap(find.text('go'));
    await tester.pump();
    await tester.pump();
  }

  testWidgets('export: start, poll until done, open the download URL', (tester) async {
    when(() => api.startExport('v1')).thenAnswer((_) async => job('queued'));
    var polls = 0;
    when(() => api.job('v1', 'j1')).thenAnswer((_) async =>
        ++polls < 2 ? job('running') : job('done', url: 'https://s3.test/z.zip'));
    await pump(tester, (c, _) => exportVault(c, ownerVault));
    expect(find.text('Waiting to start…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    expect(find.text('Preparing the zip…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    expect(opened, [Uri.parse('https://s3.test/z.zip')]);
    expect(find.textContaining('Your zip is ready'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
  });

  testWidgets('export failure shows the error', (tester) async {
    when(() => api.startExport('v1')).thenAnswer((_) async => job('failed', error: 'boom'));
    await pump(tester, (c, _) => exportVault(c, viewerVault));
    expect(find.text('The job failed (boom).'), findsOneWidget);
    expect(opened, isEmpty);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
  });

  testWidgets('import: too large is refused before any request', (tester) async {
    picked = PickedZip(name: 'v.zip', size: maxImportBytes + 1, read: () => const Stream.empty());
    await pump(tester, (c, r) => importVault(c, r, editorVault));
    await tester.pumpAndSettle();
    expect(find.textContaining('Imports can be up to'), findsOneWidget);
    verifyNever(() => api.startImport(any(), any(), any()));
  });

  testWidgets('import: not a zip is refused', (tester) async {
    picked = PickedZip(name: 'notes.tar', size: 10, read: () => const Stream.empty());
    await pump(tester, (c, r) => importVault(c, r, editorVault));
    await tester.pumpAndSettle();
    expect(find.textContaining('Choose a .zip'), findsOneWidget);
  });

  testWidgets('import: upload, start, poll, stats', (tester) async {
    picked = PickedZip(name: 'Vault.ZIP', size: 3, read: () => Stream.value([1, 2, 3]));
    when(() => api.startImport('v1', 3, any())).thenAnswer((_) async => job('queued', kind: 'import'));
    when(() => api.job('v1', 'j1')).thenAnswer((_) async => job('done',
        kind: 'import', stats: const JobStats(notes: 12, files: 3, skipped: 2, renamed: 1)));
    await pump(tester, (c, r) => importVault(c, r, editorVault));
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    expect(find.text('Imported 12 notes and 3 attachments. 1 renamed to avoid clashes. 2 skipped.'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
  });

  testWidgets('import: a bad archive explains itself', (tester) async {
    picked = PickedZip(name: 'v.zip', size: 3, read: () => Stream.value([1, 2, 3]));
    when(() => api.startImport('v1', 3, any()))
        .thenAnswer((_) async => job('failed', kind: 'import', error: 'invalid_archive'));
    await pump(tester, (c, r) => importVault(c, r, editorVault));
    await tester.pump();
    expect(find.text('That file isn’t a zip the server can read.'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
  });

  test('a job already running gets a plain explanation', () {
    expect(jobErrorText('job_running'), 'An export or import is already in progress in this library. Try again in a few minutes.');
  });
}
