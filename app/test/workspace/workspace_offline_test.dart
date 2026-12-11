// M10 in the workspace: local-first reads, the outbox while offline, replay conflicts,
// offline creation, rename/move/trash/folders offline (M11a), online-only actions
// disabled, the status chip, live updates.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/notetext.dart';
import 'package:notes_app/features/search/search_screen.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/outbox.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_actions.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const me = Me(userId: 'u1', email: 'a@b', name: 'A', vaults: [editorVault]);

NoteMeta meta(String id, String path, {int version = 1}) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: const [],
      version: version,
      updatedAt: '',
      updatedBy: '',
    );

Note note(NoteMeta m, String body) => Note(
      id: m.id,
      path: m.path,
      title: m.title,
      tags: m.tags,
      version: m.version,
      updatedAt: '',
      updatedBy: '',
      body: body,
    );

late MockApi api;
late MemoryOfflineStorage storage;
late ProviderContainer container;

/// What the server holds; the tree/batch stubs answer from it.
var server = <Note>[];
var etag = 1;

void setServer(List<Note> notes) {
  server = notes;
  etag++;
}

const offline = SocketException('offline');

void goOffline() {
  when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenThrow(offline);
  when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path'))).thenThrow(offline);
  when(() => api.createNote(any(), any(), body: any(named: 'body'))).thenThrow(offline);
  when(() => api.search(any(), any(), limit: any(named: 'limit'))).thenThrow(offline);
  when(() => api.deleteNote(any(), any(), version: any(named: 'version'))).thenThrow(offline);
  when(() => api.createFolder(any(), any())).thenThrow(offline);
  when(() => api.deleteFolder(any(), any())).thenThrow(offline);
}

void goOnline() {
  when(() => api.treeSince('v1', ifNoneMatch: any(named: 'ifNoneMatch'))).thenAnswer((inv) async {
    final tag = '"$etag"';
    if (inv.namedArguments[#ifNoneMatch] == tag) return const TreeNotModified();
    return TreeChanged(Tree(folders: const [], notes: [for (final n in server) meta(n.id, n.path, version: n.version)]), tag);
  });
  when(() => api.notesBatch('v1', any())).thenAnswer((inv) async {
    final ids = inv.positionalArguments[1] as List<String>;
    return NotesBatchRes(
      notes: [for (final n in server) if (ids.contains(n.id)) n],
      missing: [for (final id in ids) if (!server.any((n) => n.id == id)) id],
      deferred: const [],
    );
  });
}

final ideas = meta('n1', 'Ideas.md', version: 3);
final todo = meta('n3', 'Todo.md');

Future<void> pump(WidgetTester tester, {VaultSummary vault = editorVault}) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  container = ProviderContainer(
    overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true), offlineStorageProvider.overrideWithValue(storage)],
    retry: (_, _) => null,
  );
  await container.read(meProvider.future);
  await tester.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: MaterialApp(home: WorkspaceScreen(vault: vault)),
  ));
  await tester.pumpAndSettle();
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
  await tester.pumpAndSettle();
  container.dispose();
}

Future<void> openNote(WidgetTester tester, String title) async {
  await tester.tap(find.text(title).first);
  await tester.pumpAndSettle();
}

Finder get chip => find.byKey(const Key('sync-status'));

/// Lets the engine's 30 s poll run.
Future<void> poll(WidgetTester tester) async {
  await tester.pump(const Duration(seconds: 30));
  await tester.pumpAndSettle();
}

void main() {
  setUpAll(() => registerFallbackValue(<String>[]));

  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    server = [note(ideas, 'Ideas body'), note(todo, 'todo body')];
    etag = 1;
    when(() => api.me()).thenAnswer((_) async => me);
    when(() => api.tags(any())).thenAnswer((_) async => const []);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
    goOnline();
  });

  testWidgets('the tree and note bodies come from the sync engine, not single reads', (tester) async {
    await pump(tester);
    expect(find.text('Ideas'), findsOneWidget);
    await openNote(tester, 'Ideas');
    expect(find.text('Ideas body'), findsOneWidget);
    verifyNever(() => api.tree(any()));
    verifyNever(() => api.getNote(any(), any()));
    expect(chip, findsNothing); // online, nothing waiting
    await unmount(tester);
  });

  testWidgets('offline at start: the local copy is shown', (tester) async {
    await pump(tester);
    await unmount(tester);
    goOffline();
    await pump(tester);
    expect(find.text('Ideas'), findsOneWidget);
    await openNote(tester, 'Ideas');
    expect(find.text('Ideas body'), findsOneWidget);
    expect(find.text('Offline'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('offline edits wait in the outbox, then replay when back online', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'Written offline');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('Offline · 1 waiting'), findsOneWidget);
    expect(find.text('Waiting to sync'), findsOneWidget);
    clearInteractions(api);

    goOnline();
    when(() => api.saveNote('v1', 'n1', 3, 'Written offline')).thenAnswer((_) async {
      setServer([note(meta('n1', 'Ideas.md', version: 4), 'Written offline'), note(todo, 'todo body')]);
      return Saved(meta('n1', 'Ideas.md', version: 4));
    });
    await tester.pump(const Duration(seconds: 5)); // offline retry
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 3, 'Written offline')).called(1);
    expect(chip, findsNothing);
    expect(find.text('Saved'), findsOneWidget);

    // The next edit goes straight out over the new version.
    when(() => api.saveNote('v1', 'n1', 4, 'Online again')).thenAnswer((_) async => Saved(meta('n1', 'Ideas.md', version: 5)));
    await tester.enterText(find.byKey(const Key('note-editor')), 'Online again');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 4, 'Online again')).called(1);
    await unmount(tester);
  });

  testWidgets('a 409 on replay opens the conflict dialog and overwrites nothing', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'Mine');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();

    goOnline();
    final theirs = note(meta('n1', 'Ideas.md', version: 6), 'Theirs');
    setServer([theirs, note(todo, 'todo body')]);
    when(() => api.saveNote('v1', 'n1', 3, 'Mine')).thenAnswer((_) async => Conflict(theirs));
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('This note changed somewhere else'), findsOneWidget);
    verifyNever(() => api.saveNote('v1', 'n1', 6, any()));
    when(() => api.saveNote('v1', 'n1', 6, 'Mine')).thenAnswer((_) async => Saved(meta('n1', 'Ideas.md', version: 7)));
    await tester.tap(find.text('Keep mine'));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 6, 'Mine')).called(1);
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('a conflict found while the note was closed is offered when it is opened', (tester) async {
    await pump(tester);
    goOffline();
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Mine');
    await tester.pump(const Duration(seconds: 1));
    await openNote(tester, 'Todo');
    goOnline();
    final theirs = note(meta('n1', 'Ideas.md', version: 6), 'Theirs');
    setServer([theirs, note(todo, 'todo body')]);
    when(() => api.saveNote('v1', 'n1', 3, 'Mine')).thenAnswer((_) async => Conflict(theirs));
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('This note changed somewhere else'), findsNothing);
    await openNote(tester, 'Ideas');
    expect(find.text('This note changed somewhere else'), findsOneWidget);
    await tester.tap(find.text('Take theirs'));
    await tester.pumpAndSettle();
    expect(find.text('Theirs'), findsOneWidget);
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('a note created offline opens, is editable, and gets its real id on replay', (tester) async {
    await pump(tester);
    goOffline();
    await tester.tap(find.byKey(const Key('new-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Fresh');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('note-editor')), findsOneWidget); // the new note is open
    expect(find.text('Fresh'), findsWidgets);
    await tester.enterText(find.byKey(const Key('note-editor')), 'made offline');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('Offline · 1 waiting'), findsOneWidget);

    goOnline();
    final made = meta('r1', 'Fresh.md');
    when(() => api.createNote('v1', 'Fresh.md', body: 'made offline')).thenAnswer((_) async {
      setServer([...server, note(made, 'made offline')]);
      return note(made, 'made offline');
    });
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    verify(() => api.createNote('v1', 'Fresh.md', body: 'made offline')).called(1);
    expect(chip, findsNothing);

    // Later edits save under the real id.
    when(() => api.saveNote('v1', 'r1', 1, 'and more')).thenAnswer((_) async => Saved(meta('r1', 'Fresh.md', version: 2)));
    await tester.enterText(find.byKey(const Key('note-editor')), 'and more');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'r1', 1, 'and more')).called(1);
    await unmount(tester);
  });

  testWidgets('today’s note can be made offline', (tester) async {
    await pump(tester);
    goOffline();
    await tester.tap(find.byTooltip('Today’s note'));
    await tester.pumpAndSettle();
    final path = dailyNotePath(VaultSettings.defaults, DateTime.now());
    expect(find.text(path), findsOneWidget);
    expect(find.text('Offline · 1 waiting'), findsOneWidget);
    await unmount(tester);
  });

  PopupMenuItem<Object?> menuItem(WidgetTester tester, String label) => tester.widget<PopupMenuItem<Object?>>(
      find.ancestor(of: find.text(label), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));

  Future<void> closeMenu(WidgetTester tester) async {
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
  }

  Future<void> noteAction(WidgetTester tester, String id, String label) async {
    await tester.tap(find.byKey(ValueKey('note-menu:$id')));
    await tester.pumpAndSettle();
    await tester.tap(find.text(label));
    await tester.pumpAndSettle();
  }

  testWidgets('offline: rename, trash and new folder are enabled; pin and publish are not', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    expect(find.text('Offline'), findsOneWidget);
    await openNote(tester, 'Ideas');

    // Offline, the tooltips add a hint.
    IconButton button(String label) => tester.widget<IconButton>(
        find.byWidgetPredicate((w) => w is IconButton && (w.tooltip ?? '').startsWith(label)).first);
    expect(button('Search').onPressed, isNotNull);
    expect(button('Tasks').onPressed, isNull); // the rail says why
    // Prompts open offline; attachments live in the tree (no Files screen any more).
    await tester.tap(find.byTooltip('Library menu'));
    await tester.pumpAndSettle();
    expect(menuItem(tester, 'Prompts').enabled, isTrue);
    expect(find.text('Files'), findsNothing);
    expect(menuItem(tester, 'Members').enabled, isFalse);
    await closeMenu(tester);
    await tester.tap(find.descendant(of: find.byKey(const Key('open-note-menu')), matching: find.byTooltip('Note actions')));
    await tester.pumpAndSettle();
    expect(tester.widget<PopupMenuItem<NoteAction>>(find.ancestor(of: find.text('History'), matching: find.byType(PopupMenuItem<NoteAction>))).enabled, isFalse);
    await closeMenu(tester);
    // The tree header: New prompt, New note and New folder all work offline.
    expect(tester.widget<ButtonStyleButton>(find.byKey(const Key('new-prompt'))).onPressed, isNotNull);
    expect(tester.widget<IconButton>(find.byKey(const Key('new-note'))).onPressed, isNotNull);
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    expect(tester.widget<PopupMenuItem<String>>(find.byKey(const Key('new-folder'))).enabled, isTrue);
    await closeMenu(tester);

    await tester.tap(find.byTooltip('Library menu'));
    await tester.pumpAndSettle();
    for (final label in ['Tasks', 'Trash', 'Export library', 'Import zip…']) {
      expect(menuItem(tester, label).enabled, isFalse, reason: label);
    }
    await closeMenu(tester);

    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    for (final label in ['Pin', 'Publish to the web']) {
      expect(menuItem(tester, label).enabled, isFalse, reason: label);
    }
    expect(find.text(onlineOnlyHint), findsNWidgets(2)); // pin and publish say why
    for (final label in ['Share…', 'Rename or move', 'Move to trash']) {
      expect(menuItem(tester, label).enabled, isTrue, reason: label);
    }
    await closeMenu(tester);

    // A folder made offline shows at once.
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('new-folder')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Projects');
    await tester.tap(find.text('Create folder'));
    await tester.pumpAndSettle();
    expect(find.text('Projects'), findsOneWidget);
    expect(find.text('Offline · 1 waiting'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a viewer gets no rename or trash, online or offline', (tester) async {
    const viewerVault = VaultSummary(id: 'v1', name: 'Work', role: Role.viewer);
    await pump(tester, vault: viewerVault);
    goOffline();
    await poll(tester);
    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    expect(find.text('Rename or move'), findsNothing);
    expect(find.text('Move to trash'), findsNothing);
    await closeMenu(tester);
    expect(find.byKey(const Key('new-folder')), findsNothing);
    await unmount(tester);
  });

  testWidgets('a note with a refused change can’t be renamed or trashed until it is resolved', (tester) async {
    await pump(tester);
    await unmount(tester);
    await storage.vault('u1', 'v1').writeOutbox(const [
      SaveEntry(noteId: 'n3', baseVersion: 1, body: 'Too big', failure: SyncFailure(413, 'too_large')),
    ]);
    await pump(tester);
    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    expect(menuItem(tester, 'Rename or move').enabled, isFalse);
    expect(menuItem(tester, 'Move to trash').enabled, isFalse);
    expect(menuItem(tester, 'Move to folder…').enabled, isFalse);
    expect(find.text('Resolve this note’s unsent change first'), findsNWidgets(3));
    await closeMenu(tester);
    await unmount(tester);
  });

  testWidgets('offline rename shows the new path in the tree', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await noteAction(tester, 'n3', 'Rename or move');
    await tester.enterText(find.byType(TextField).last, 'Later');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.text('Later'), findsOneWidget);
    expect(find.text('Todo'), findsNothing);
    expect(find.text('Offline · 1 waiting'), findsOneWidget);

    // Back online, the move is sent; the name was taken there, so a numbered one is used.
    goOnline();
    when(() => api.saveNote('v1', 'n3', 1, 'todo body', path: 'Later.md')).thenThrow(PathTakenException(409, 'path_taken'));
    when(() => api.saveNote('v1', 'n3', 1, 'todo body', path: 'Later 2.md')).thenAnswer((_) async {
      setServer([note(ideas, 'Ideas body'), note(meta('n3', 'Later 2.md', version: 2), 'todo body')]);
      return Saved(meta('n3', 'Later 2.md', version: 2));
    });
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('“Later” was saved as “Later 2”, because that name was taken.'), findsOneWidget);
    expect(find.text('Later 2'), findsOneWidget);
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('offline rename of the open note updates its header', (tester) async {
    await pump(tester);
    await openNote(tester, 'Todo');
    goOffline();
    await poll(tester);
    await tester.tap(find.descendant(of: find.byKey(const Key('open-note-menu')), matching: find.byTooltip('Note actions')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Rename or move'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Archive/Done');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.text('Archive/Done.md'), findsOneWidget); // the header's path line
    expect(find.text('Archive'), findsOneWidget); // the folder in the tree
    await unmount(tester);
  });

  testWidgets('offline trash with unsent text asks first', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'Written offline');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    await noteAction(tester, 'n1', 'Move to trash');
    expect(find.text('Delete this note?'), findsOneWidget);
    expect(find.text('This note has changes that haven’t synced yet. Deleting it discards them.'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(find.text('Written offline'), findsOneWidget); // still open, nothing lost

    await noteAction(tester, 'n1', 'Move to trash');
    await tester.tap(find.widgetWithText(FilledButton, 'Move to trash'));
    await tester.pumpAndSettle();
    expect(find.text('Moved “Ideas” to the trash.'), findsOneWidget);
    expect(find.byKey(const ValueKey('note:n1')), findsNothing);
    expect(find.byKey(const Key('note-editor')), findsNothing); // closed
    expect(find.text('That note no longer exists.'), findsNothing);
    await unmount(tester);
  });

  testWidgets('trash undo restores the note', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await noteAction(tester, 'n3', 'Move to trash');
    expect(find.text('Delete this note?'), findsNothing); // nothing unsent: no question
    expect(find.byKey(const ValueKey('note:n3')), findsNothing);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('note:n3')), findsOneWidget);
    expect(find.text('Offline'), findsOneWidget); // nothing waiting
    verifyNever(() => api.restoreNote(any(), any()));
    await unmount(tester);
  });

  testWidgets('online trash of the open note closes it without a missing-note message', (tester) async {
    await pump(tester);
    await openNote(tester, 'Todo');
    when(() => api.deleteNote('v1', 'n3', version: 1)).thenAnswer((_) async {
      setServer([note(ideas, 'Ideas body')]);
      return const Deleted();
    });
    await noteAction(tester, 'n3', 'Move to trash');
    expect(find.text('Moved “Todo” to the trash.'), findsOneWidget);
    expect(find.text('That note no longer exists.'), findsNothing);
    expect(find.byKey(const Key('note-editor')), findsNothing);
    // Its DELETE was sent: Undo restores it from the server's trash.
    when(() => api.restoreNote('v1', 'n3')).thenAnswer((_) async {
      setServer([note(ideas, 'Ideas body'), note(todo, 'todo body')]);
      return todo;
    });
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    verify(() => api.restoreNote('v1', 'n3')).called(1);
    await unmount(tester);
  });

  testWidgets('kept snackbar after reconnect', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await noteAction(tester, 'n3', 'Move to trash');
    expect(find.byKey(const ValueKey('note:n3')), findsNothing);
    await tester.pump(const Duration(seconds: 10)); // the trash snack bar goes
    await tester.pumpAndSettle();

    goOnline();
    final theirs = note(meta('n3', 'Todo.md', version: 2), 'edited elsewhere');
    setServer([note(ideas, 'Ideas body'), theirs]);
    when(() => api.deleteNote('v1', 'n3', version: 1)).thenAnswer((_) async => Conflict(theirs));
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('“Todo” was changed on another device, so it was kept.'), findsOneWidget);
    expect(find.byKey(const ValueKey('note:n3')), findsOneWidget);
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('text for a note deleted elsewhere comes back as a new note, and says so', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'Written offline');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    goOnline();
    setServer([note(todo, 'todo body')]);
    when(() => api.saveNote('v1', 'n1', 3, 'Written offline')).thenThrow(NotFoundException(404, 'not_found'));
    final made = meta('r9', 'Ideas.md');
    when(() => api.createNote('v1', 'Ideas.md', body: 'Written offline')).thenAnswer((_) async {
      setServer([note(todo, 'todo body'), note(made, 'Written offline')]);
      return note(made, 'Written offline');
    });
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('“Ideas” was deleted on another device; your changes were saved as a new note.'), findsOneWidget);
    expect(find.text('Written offline'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a folder change the server refused is told, with Discard', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('new-folder')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Bad');
    await tester.tap(find.text('Create folder'));
    await tester.pumpAndSettle();
    goOnline();
    when(() => api.createFolder('v1', 'Bad')).thenThrow(ApiException(400, 'invalid_path'));
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('A folder change couldn’t sync.'), findsOneWidget);
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(await storage.vault('u1', 'v1').readOutbox(), isEmpty);
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('a refused folder change can always be discarded from the sync chip', (tester) async {
    await pump(tester);
    await unmount(tester);
    await storage.vault('u1', 'v1').writeOutbox(const [
      FolderEntry(op: FolderOp.mkdir, path: 'Bad', failure: SyncFailure(400, 'invalid_path')),
    ]);
    await pump(tester);
    // The notice times out like any other.
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.text('A folder change couldn’t sync.'), findsNothing);
    expect(tester.widget<Tooltip>(find.ancestor(of: chip, matching: find.byType(Tooltip)).first).message,
        contains('folder'));
    await tester.tap(chip);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('failed-folders')), findsOneWidget);
    expect(find.text('Bad'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('discard-folder:Bad')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('failed-folders')), findsNothing);
    expect(await storage.vault('u1', 'v1').readOutbox(), isEmpty);
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('undo of a note made offline and trashed brings it back after a retry tick (R11)', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await tester.tap(find.byKey(const Key('new-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Fresh');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('note-editor')), 'made offline');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    final id = (await storage.vault('u1', 'v1').readOutbox()).whereType<CreateEntry>().single.tempId;
    await noteAction(tester, id, 'Move to trash');
    await tester.tap(find.widgetWithText(FilledButton, 'Move to trash'));
    await tester.pumpAndSettle();
    expect(find.byKey(ValueKey('note:$id')), findsNothing);
    await tester.pump(const Duration(seconds: 5)); // a retry tick replays meanwhile
    await tester.pumpAndSettle();
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(find.byKey(ValueKey('note:$id')), findsOneWidget);
    verifyNever(() => api.restoreNote(any(), any()));
    await openNote(tester, 'Fresh');
    expect(find.text('made offline'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('undo of a note made offline that is already gone says so (no restore)', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await tester.tap(find.byKey(const Key('new-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Fresh');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    final id = (await storage.vault('u1', 'v1').readOutbox()).whereType<CreateEntry>().single.tempId;
    await noteAction(tester, id, 'Move to trash');
    // Dropped meanwhile (another engine, or past the grace period).
    await storage.vault('u1', 'v1').writeOutbox(const []);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    expect(find.text('Couldn’t undo; the note was already removed.'), findsOneWidget);
    verifyNever(() => api.restoreNote(any(), any()));
    await unmount(tester);
  });

  testWidgets('undo of a note made offline whose create then went restores it by its real id', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await tester.tap(find.byKey(const Key('new-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'Fresh');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    final id = (await storage.vault('u1', 'v1').readOutbox()).whereType<CreateEntry>().single.tempId;

    // Back online: the create is being sent when the note is trashed.
    goOnline();
    final post = Completer<Note>();
    when(() => api.createNote('v1', 'Fresh.md', body: any(named: 'body'))).thenAnswer((_) => post.future);
    await tester.pump(const Duration(seconds: 5));
    verify(() => api.createNote('v1', 'Fresh.md', body: any(named: 'body'))).called(1);
    await noteAction(tester, id, 'Move to trash');
    if (find.text('Delete this note?').evaluate().isNotEmpty) {
      await tester.tap(find.widgetWithText(FilledButton, 'Move to trash'));
      await tester.pumpAndSettle();
    }
    final made = meta('r1', 'Fresh.md');
    when(() => api.deleteNote('v1', 'r1', version: any(named: 'version'))).thenAnswer((_) async => const Deleted());
    post.complete(note(made, ''));
    await tester.pump();
    await tester.pumpAndSettle();
    verify(() => api.deleteNote('v1', 'r1', version: any(named: 'version'))).called(1);

    // The delete went: the note is in the server's trash, under its real id.
    when(() => api.restoreNote('v1', 'r1')).thenAnswer((_) async {
      setServer([...server, note(made, '')]);
      return made;
    });
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    verify(() => api.restoreNote('v1', 'r1')).called(1);
    expect(find.text('Couldn’t undo; the note was already removed.'), findsNothing);
    await unmount(tester);
  });

  testWidgets('undo of a trash with unsent text brings the text back', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'Written offline');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    await noteAction(tester, 'n1', 'Move to trash');
    await tester.tap(find.widgetWithText(FilledButton, 'Move to trash'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('note:n1')), findsNothing);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    await openNote(tester, 'Ideas');
    expect(find.text('Written offline'), findsOneWidget);
    expect(find.text('Offline · 1 waiting'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('search falls back to titles offline', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    // M13: the Search button opens the command sheet; full-text search is its "Search in notes".
    await tester.tap(find.byTooltip('Search'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('command-field')), '>search in');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('cmd:searchText')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'ide');
    await tester.pump(searchDebounce);
    await tester.pumpAndSettle();
    expect(find.text('Ideas'), findsWidgets);
    expect(find.textContaining('titles only'), findsOneWidget);
    verifyNever(() => api.search(any(), any(), limit: any(named: 'limit')));
    await tester.tap(find.byKey(const ValueKey('hit-n1')));
    await tester.pumpAndSettle();
    expect(find.text('Ideas body'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('another device’s edit shows up in the open note when it has no local edits', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    setServer([note(meta('n1', 'Ideas.md', version: 4), 'Edited elsewhere'), note(todo, 'todo body')]);
    await poll(tester);
    expect(find.text('Edited elsewhere'), findsOneWidget);
    // And the next save is based on it.
    when(() => api.saveNote('v1', 'n1', 4, 'mine now')).thenAnswer((_) async => Saved(meta('n1', 'Ideas.md', version: 5)));
    await tester.enterText(find.byKey(const Key('note-editor')), 'mine now');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 4, 'mine now')).called(1);
    await unmount(tester);
  });

  testWidgets('another device’s edit never replaces unsaved local text', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'my offline text');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    goOnline();
    final theirs = note(meta('n1', 'Ideas.md', version: 4), 'Edited elsewhere');
    setServer([theirs, note(todo, 'todo body')]);
    when(() => api.saveNote('v1', 'n1', 3, 'my offline text')).thenAnswer((_) async => Conflict(theirs));
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    // The editor keeps my text; the conflict flow asks.
    expect(find.text('This note changed somewhere else'), findsOneWidget);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    expect(find.text('my offline text'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('on a phone the status is a strip under the app bar, not another action', (tester) async {
    await pump(tester);
    await unmount(tester);
    goOffline();
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1.0;
    container = ProviderContainer(
      overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true), offlineStorageProvider.overrideWithValue(storage)],
      retry: (_, _) => null,
    );
    await container.read(meProvider.future);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: WorkspaceScreen(vault: editorVault)),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Offline'), findsOneWidget);
    // A strip under the app bar, not one of its actions.
    expect(find.descendant(of: find.byType(AppBar), matching: find.text('Offline')), findsNothing);
    expect(tester.getTopLeft(chip).dy, greaterThanOrEqualTo(tester.getBottomLeft(find.byType(AppBar)).dy));
    expect(find.descendant(of: find.byType(Chip), matching: find.text('Offline')), findsNothing);
    await unmount(tester);
  });

  testWidgets('online with changes waiting shows Syncing…', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    goOffline();
    await tester.enterText(find.byKey(const Key('note-editor')), 'x');
    await tester.pump(const Duration(seconds: 1));
    await openNote(tester, 'Todo');
    await tester.enterText(find.byKey(const Key('note-editor')), 'y');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('Offline · 2 waiting'), findsOneWidget);
    goOnline();
    // The first replay gets through (so we are online); the second is slow to answer.
    when(() => api.saveNote('v1', 'n1', 3, 'x')).thenAnswer((_) async => Saved(meta('n1', 'Ideas.md', version: 4)));
    when(() => api.saveNote('v1', 'n3', 1, 'y')).thenAnswer((_) async {
      await Future<void>.delayed(const Duration(seconds: 3));
      return Saved(meta('n3', 'Todo.md', version: 2));
    });
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();
    expect(find.text('Syncing…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(chip, findsNothing);
    await unmount(tester);
  });

  testWidgets('text the server refused for good: "couldn’t sync", a bar to copy or discard it', (tester) async {
    await pump(tester);
    await unmount(tester);
    await storage.vault('u1', 'v1').writeOutbox(const [
      SaveEntry(noteId: 'n1', baseVersion: 3, body: 'Too big text', failure: SyncFailure(413, 'too_large')),
    ]);
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String?;
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await pump(tester);
    expect(find.text('1 couldn’t sync'), findsOneWidget);
    clearInteractions(api);
    await poll(tester);
    verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));

    await openNote(tester, 'Ideas');
    expect(find.textContaining('couldn’t be saved'), findsOneWidget);
    expect(find.textContaining('it is too large'), findsOneWidget);
    expect(find.textContaining('413'), findsNothing); // no raw status codes (M13)
    expect(find.text('Too big text'), findsOneWidget);
    // Nothing more joins it: the editor is read-only until it is copied or discarded.
    expect(tester.widget<TextField>(find.byKey(const Key('note-editor'))).readOnly, isTrue);

    await tester.tap(find.text('Copy text'));
    await tester.pumpAndSettle();
    expect(copied, 'Too big text');

    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.textContaining('couldn’t be saved'), findsNothing);
    expect(find.text('Ideas body'), findsOneWidget);
    expect(chip, findsNothing);
    expect(await storage.vault('u1', 'v1').readOutbox(), isEmpty);
    expect(tester.widget<TextField>(find.byKey(const Key('note-editor'))).readOnly, isFalse);
    await unmount(tester);
  });
}
