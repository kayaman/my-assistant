// M10 in the workspace: local-first reads, the outbox while offline, replay conflicts,
// offline creation, online-only actions disabled, the status chip, live updates.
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
    overrides: [apiProvider.overrideWithValue(api), offlineStorageProvider.overrideWithValue(storage)],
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

  testWidgets('online-only actions are disabled offline', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    expect(find.text('Offline'), findsOneWidget);
    await openNote(tester, 'Ideas');

    // Offline, the tooltips add a hint.
    IconButton button(String label) => tester.widget<IconButton>(
        find.byWidgetPredicate((w) => w is IconButton && (w.tooltip ?? '').startsWith(label)).first);
    expect(button('Files').onPressed, isNull);
    expect(button('Members').onPressed, isNull);
    expect(button('History').onPressed, isNull);
    expect(button('Search').onPressed, isNotNull);
    // The tree header: New note works offline, New folder does not.
    expect(tester.widget<ButtonStyleButton>(find.byKey(const Key('new-note'))).onPressed, isNotNull);
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    expect(tester.widget<PopupMenuItem<String>>(find.byKey(const Key('new-folder'))).enabled, isFalse);
    await tester.tapAt(Offset.zero); // close the menu
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('Vault menu'));
    await tester.pumpAndSettle();
    for (final label in ['Tasks', 'Trash', 'Export vault', 'Import zip…']) {
      final item = tester.widget<PopupMenuItem<Object?>>(
          find.ancestor(of: find.text(label), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));
      expect(item.enabled, isFalse, reason: label);
    }
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    for (final label in ['Pin', 'Rename or move', 'Publish to the web', 'Move to trash']) {
      final item = tester.widget<PopupMenuItem<Object?>>(
          find.ancestor(of: find.text(label), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));
      expect(item.enabled, isFalse, reason: label);
    }
    final share = tester.widget<PopupMenuItem<Object?>>(
        find.ancestor(of: find.text('Share…'), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));
    expect(share.enabled, isTrue);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    await unmount(tester);
  });

  testWidgets('search falls back to titles offline', (tester) async {
    await pump(tester);
    goOffline();
    await poll(tester);
    await tester.tap(find.byTooltip('Search'));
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
      overrides: [apiProvider.overrideWithValue(api), offlineStorageProvider.overrideWithValue(storage)],
      retry: (_, _) => null,
    );
    await container.read(meProvider.future);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: WorkspaceScreen(vault: editorVault)),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Offline'), findsOneWidget);
    final bar = tester.widget<AppBar>(find.byType(AppBar));
    expect(bar.bottom, isNotNull);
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
    expect(find.textContaining('413'), findsOneWidget);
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
