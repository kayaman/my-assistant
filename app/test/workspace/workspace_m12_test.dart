// M12 in the workspace, with a real sync engine and a fake server: folder rename and move
// (job polled, "Moving folder…" in the sync chip, the open note and the folders kept
// offline follow), refused moves, offline disabling, and "Move to folder…" for a note.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/paths.dart';
import 'package:notes_app/features/transfer/transfer.dart' show jobPollIntervalProvider;
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/workspace/folder_move.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const me = Me(userId: 'u1', email: 'a@b', name: 'A', vaults: [editorVault]);

Note note(String id, String path, {int version = 1, String body = 'text'}) => Note(
    id: id, path: path, title: titleFromPath(path), tags: const [], version: version, updatedAt: '', updatedBy: '', body: body);

late MockApi api;
late MemoryOfflineStorage storage;
late ProviderContainer container;

/// The fake server.
var folders = <String>[];
var notes = <Note>[];
var etag = 1;

/// Each poll of the move job answers the next status; done applies the move on the server.
var jobStatuses = <JobStatus>[];
String? jobError;
JobStats? jobStats;
Completer<void>? pollGate;

/// The last move started: (from, to).
(String, String)? moving;

void serve() {
  when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((inv) async {
    final tag = '"$etag"';
    if (inv.namedArguments[#ifNoneMatch] == tag) return const TreeNotModified();
    return TreeChanged(
        Tree(folders: [...folders], notes: [for (final n in notes) Note.fromJson(n.toJson())], filesListed: true), tag);
  });
  when(() => api.notesBatch('v1', any())).thenAnswer((inv) async {
    final ids = inv.positionalArguments[1] as List<String>;
    return NotesBatchRes(notes: [for (final n in notes) if (ids.contains(n.id)) n], missing: const [], deferred: const []);
  });
  when(() => api.moveFolder('v1', any(), any())).thenAnswer((inv) async {
    moving = (inv.positionalArguments[1] as String, inv.positionalArguments[2] as String);
    return Job(id: 'j1', kind: 'move', status: JobStatus.queued, createdAt: '', from: moving!.$1, to: moving!.$2);
  });
  when(() => api.job('v1', 'j1')).thenAnswer((_) async {
    await pollGate?.future;
    final s = jobStatuses.removeAt(0);
    final (from, to) = moving!;
    if (s == JobStatus.done) {
      folders = [for (final f in folders) remapPath(f, from, to)];
      notes = [
        for (final n in notes)
          isUnderFolder(n.path, from) ? note(n.id, remapPath(n.path, from, to), version: n.version + 1, body: n.body) : n,
      ];
      etag++;
    }
    return Job(id: 'j1', kind: 'move', status: s, createdAt: '', from: from, to: to, error: s == JobStatus.failed ? jobError : null, stats: s == JobStatus.done ? jobStats : null);
  });
}

Future<void> pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1400, 1000);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  container = ProviderContainer(
    overrides: [
      apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true),
      offlineStorageProvider.overrideWithValue(storage),
      jobPollIntervalProvider.overrideWithValue(const Duration(milliseconds: 10)),
      openDownloadProvider.overrideWithValue((_) async => const Stream.empty()),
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

/// Lets the polls (10 ms apart) and the syncs run.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
  await tester.pumpAndSettle();
}

Future<void> folderAction(WidgetTester tester, String folder, String action) async {
  await tester.tap(find.byKey(ValueKey('folder-menu:$folder')));
  await tester.pumpAndSettle();
  await tester.tap(find.text(action));
  await tester.pumpAndSettle();
}

Future<void> expand(WidgetTester tester, String folder) async {
  await tester.tap(find.byKey(ValueKey('folder-row:$folder')));
  await tester.pumpAndSettle();
}

PopupMenuItem<Object?> menuItem(WidgetTester tester, String text) => tester.widget<PopupMenuItem<Object?>>(
    find.ancestor(of: find.textContaining(text), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));

Future<Set<String>> pins(WidgetTester tester) async {
  Set<String>? out;
  await tester.runAsync(() async => out = await storage.vault('u1', 'v1').readOfflineFolders());
  return out!;
}

void main() {
  setUpAll(() => registerFallbackValue(<String>[]));

  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    folders = ['A', 'A/Old', 'A/Old/Sub', 'B'];
    notes = [note('n1', 'A/Old/Plan.md'), note('n2', 'Loose.md')];
    etag = 1;
    jobStatuses = [JobStatus.running, JobStatus.done];
    jobError = null;
    jobStats = null;
    pollGate = null;
    when(() => api.me()).thenAnswer((_) async => me);
    when(() => api.tags(any())).thenAnswer((_) async => const []);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
    serve();
  });

  testWidgets('Rename folder…: one job, “Moving folder…” meanwhile; the open note and the pins follow',
      (tester) async {
    await tester.runAsync(() => storage.vault('u1', 'v1').writeOfflineFolders({'A/Old', 'A/Old/Sub', 'B'}));
    await pump(tester);
    await expand(tester, 'A');
    await expand(tester, 'A/Old');
    await tester.tap(find.text('Plan'));
    await tester.pumpAndSettle();
    expect(find.text('A/Old/Plan.md'), findsOneWidget);

    await folderAction(tester, 'A/Old', 'Rename folder…');
    expect(find.text('Rename folder'), findsOneWidget);
    final field = tester.widget<TextField>(find.byKey(const Key('prompt-field')));
    expect(field.controller!.text, 'Old');
    await tester.enterText(find.byKey(const Key('prompt-field')), 'New');
    pollGate = Completer<void>();
    await tester.tap(find.text('Rename'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Moving folder…'), findsOneWidget);
    pollGate!.complete();
    await settle(tester);

    verify(() => api.moveFolder('v1', 'A/Old', 'A/New')).called(1);
    expect(find.text('Renamed “Old” to “New”.'), findsOneWidget);
    expect(find.text('Moving folder…'), findsNothing);
    expect(find.byKey(const ValueKey('folder-row:A/New')), findsOneWidget);
    expect(find.byKey(const ValueKey('folder-row:A/Old')), findsNothing);
    expect(find.text('A/New/Plan.md'), findsOneWidget);
    expect(await pins(tester), {'A/New', 'A/New/Sub', 'B'});
    await unmount(tester);
  });

  testWidgets('Rename folder…: a name already taken is refused in the dialog, no job', (tester) async {
    folders.add('A/Taken');
    await pump(tester);
    await expand(tester, 'A');
    await folderAction(tester, 'A/Old', 'Rename folder…');
    await tester.enterText(find.byKey(const Key('prompt-field')), 'taken');
    await tester.tap(find.text('Rename'));
    await tester.pumpAndSettle();
    expect(find.text('There is already a folder or note at “A/taken”.'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('prompt-field')), 'a/b');
    await tester.tap(find.text('Rename'));
    await tester.pumpAndSettle();
    expect(find.text('Names can’t contain “/”.'), findsOneWidget);
    verifyNever(() => api.moveFolder(any(), any(), any()));
    await unmount(tester);
  });

  testWidgets('Move to folder…: the picker hides the folder’s own subtree; the server says path_taken',
      (tester) async {
    when(() => api.moveFolder('v1', 'A/Old', 'B/Old')).thenThrow(PathTakenException(409, 'path_taken'));
    await pump(tester);
    await expand(tester, 'A');
    await folderAction(tester, 'A/Old', 'Move to folder…');
    expect(find.text('Move “Old” to'), findsOneWidget);
    expect(find.byKey(const ValueKey('pick-folder:A/Old')), findsNothing);
    expect(find.byKey(const ValueKey('pick-folder:A/Old/Sub')), findsNothing);
    // Its own parent: nothing would move.
    expect(find.byKey(const ValueKey('pick-folder:A')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('pick-folder:B')));
    await settle(tester);
    expect(find.text('There is already a folder or note at “B/Old”.'), findsOneWidget);
    expect(find.byKey(const ValueKey('folder-row:A/Old')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a failed job says why; nothing moved', (tester) async {
    jobStatuses = [JobStatus.failed];
    jobError = 'timeout';
    await tester.runAsync(() => storage.vault('u1', 'v1').writeOfflineFolders({'A/Old'}));
    await pump(tester);
    await expand(tester, 'A');
    await folderAction(tester, 'A/Old', 'Move to folder…');
    await tester.tap(find.byKey(const ValueKey('pick-folder:')));
    await settle(tester);
    verify(() => api.moveFolder('v1', 'A/Old', 'Old')).called(1);
    expect(find.text(folderMoveErrorText('timeout', 'Old')), findsOneWidget);
    expect(find.byKey(const ValueKey('folder-row:A/Old')), findsOneWidget);
    expect(await pins(tester), {'A/Old'});
    await unmount(tester);
  });

  testWidgets('a failed job offers Try again, which sends the same move (the server resumes it)',
      (tester) async {
    jobStatuses = [JobStatus.failed, JobStatus.done];
    jobError = 'timeout';
    await pump(tester);
    await expand(tester, 'A');
    await folderAction(tester, 'A/Old', 'Move to folder…');
    await tester.tap(find.byKey(const ValueKey('pick-folder:B')));
    await settle(tester);
    expect(find.text(folderMoveErrorText('timeout', 'B/Old')), findsOneWidget);
    // Half done on the server: B/Old exists already. Trying again isn't refused here.
    folders = [...folders, 'B/Old'];
    etag++;
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Refresh notes'));
    await settle(tester);
    await tester.tap(find.text('Try again'));
    await settle(tester);
    verify(() => api.moveFolder('v1', 'A/Old', 'B/Old')).called(2);
    expect(find.text('Moved “Old” to B.'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('done with items skipped: says how many stayed behind', (tester) async {
    jobStats = const JobStats(notes: 3, files: 1, skipped: 2, renamed: 0);
    await pump(tester);
    await expand(tester, 'A');
    await folderAction(tester, 'A/Old', 'Move to folder…');
    await tester.tap(find.byKey(const ValueKey('pick-folder:B')));
    await settle(tester);
    expect(find.text('Moved “Old” to B. 2 items stayed in A/Old because the name was taken.'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a moved folder: done says where it went', (tester) async {
    await pump(tester);
    await expand(tester, 'A');
    await folderAction(tester, 'A/Old', 'Move to folder…');
    await tester.tap(find.byKey(const ValueKey('pick-folder:B')));
    await settle(tester);
    verify(() => api.moveFolder('v1', 'A/Old', 'B/Old')).called(1);
    expect(find.text('Moved “Old” to B.'), findsOneWidget);
    await expand(tester, 'B');
    expect(find.byKey(const ValueKey('folder-row:B/Old')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('offline: Move to folder… and Rename folder… are off with the hint', (tester) async {
    await pump(tester);
    when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch')))
        .thenThrow(const SocketException('offline'));
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Refresh notes'));
    await settle(tester);
    expect(find.textContaining('Offline'), findsWidgets);
    await tester.tap(find.byKey(const ValueKey('folder-menu:A')));
    await tester.pumpAndSettle();
    expect(menuItem(tester, 'Move to folder…').enabled, isFalse);
    expect(menuItem(tester, 'Rename folder…').enabled, isFalse);
    expect(find.text('Rename folder… (available when online)'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('Move to folder… for a note: picked in the picker, moved through the sync engine', (tester) async {
    when(() => api.getNote('v1', 'n2')).thenAnswer((_) async => note('n2', 'Loose.md'));
    when(() => api.saveNote('v1', 'n2', 1, any(), path: 'B/Loose.md')).thenAnswer((_) async {
      notes = [notes.first, note('n2', 'B/Loose.md', version: 2)];
      etag++;
      return Saved(notes.last);
    });
    await pump(tester);
    await tester.tap(find.byKey(const ValueKey('note-menu:n2')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Move to folder…'));
    await tester.pumpAndSettle();
    expect(find.text('Move “Loose” to'), findsOneWidget);
    // Where it is now isn't offered.
    expect(find.byKey(const ValueKey('pick-folder:')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('pick-folder:B')));
    await settle(tester);
    verify(() => api.saveNote('v1', 'n2', 1, any(), path: 'B/Loose.md')).called(1);
    expect(find.text('Moved “Loose” to B.'), findsOneWidget);
    await unmount(tester);
  });

  test('the sync indicator says “Moving folder…” while a move runs', () {
    expect(describeSync(const SyncStatus(moving: 'A/Old'))?.$2, 'Moving folder…');
    expect(describeSync(const SyncStatus())?.$2, isNull);
  });

  test('error texts for each refusal', () {
    expect(folderMoveErrorText('path_taken', 'B/Old'), 'There is already a folder or note at “B/Old”.');
    expect(folderMoveErrorText('folder_not_found', 'x'), 'That folder no longer exists.');
    expect(folderMoveErrorText('invalid_path', 'x'), 'A folder can’t be moved into itself.');
    expect(folderMoveErrorText('job_running', 'x'), contains('Another folder move'));
    expect(folderMoveErrorText('timeout', 'x'), contains('Try again to finish it'));
    expect(folderMoveErrorText(null, 'x'), 'The folder couldn’t be moved.');
  });
}
