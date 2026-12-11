import 'dart:convert';
import 'dart:ui' show AppExitResponse;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/prompts.dart' show newPromptBody;
import 'package:notes_app/features/download/file_saver.dart';
import 'package:notes_app/features/links/tags_panel.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

import '../features/fake_saver.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const viewerVault = VaultSummary(id: 'v1', name: 'Work', role: Role.viewer);

NoteMeta meta(String id, String path, {int version = 1, List<String> tags = const []}) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: tags,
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
      updatedAt: m.updatedAt,
      updatedBy: m.updatedBy,
      body: body,
    );

final ideas = meta('n1', 'Ideas.md', version: 3, tags: ['work']);
final plan = meta('n2', 'Projects/Plan.md', version: 5);
final todo = meta('n3', 'Todo.md');

late MockApi api;

void stubTree(List<NoteMeta> notes, {List<String> folders = const ['Projects']}) {
  when(() => api.tree('v1')).thenAnswer((_) async => Tree(folders: folders, notes: notes));
}

void stubNote(NoteMeta m, String body) {
  when(() => api.getNote('v1', m.id)).thenAnswer((_) async => note(m, body));
}

void stubSaves() {
  when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path'))).thenAnswer((inv) async {
    final id = inv.positionalArguments[1] as String;
    final v = inv.positionalArguments[2] as int;
    final path = inv.namedArguments[#path] as String? ?? (id == 'n1' ? ideas.path : plan.path);
    return Saved(meta(id, path, version: v + 1));
  });
}

Future<void> pumpWorkspace(WidgetTester tester, VaultSummary vault,
    {Size size = const Size(1400, 900), List<Override> overrides = const []}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true), ...overrides],
    retry: (_, _) => null,
    child: MaterialApp(home: WorkspaceScreen(vault: vault)),
  ));
  await tester.pumpAndSettle();
}

Future<void> openNote(WidgetTester tester, String title) async {
  await tester.tap(find.text(title).first);
  await tester.pumpAndSettle();
}

/// Phones: the tree lives in the drawer.
Future<void> openDrawer(WidgetTester tester) async {
  await tester.tap(find.byTooltip('Open navigation menu'));
  await tester.pumpAndSettle();
}

/// Pick [label] in the active column's menu.
Future<void> openColumnMenu(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byKey(const Key('open-note-menu')), matching: find.byTooltip('Note actions')));
  await tester.pumpAndSettle();
  await tester.tap(find.text(label));
  await tester.pumpAndSettle();
}

/// Unmount the workspace so panes flush and dispose before the test ends.
Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  // markdown_widget's VisibilityDetector reports on a 500 ms timer; let it fire.
  await tester.pump(const Duration(seconds: 1));
  await tester.pumpAndSettle();
}

void main() {
  setUp(() {
    api = MockApi();
    stubTree([ideas, plan, todo]);
    stubNote(ideas, 'Hello world. See [[Plan|the plan]] and [[New Idea]].');
    stubNote(plan, 'The plan body');
    stubNote(todo, 'todo body');
    stubSaves();
  });

  testWidgets('opening a note shows its body in the editor', (tester) async {
    await pumpWorkspace(tester, editorVault);
    expect(find.text('Write your first prompt'), findsOneWidget); // the vault's home: its prompts
    await openNote(tester, 'Ideas');
    expect(find.byKey(const Key('note-editor')), findsOneWidget);
    expect(find.text('Hello world. See [[Plan|the plan]] and [[New Idea]].'), findsOneWidget);
    expect(find.text('Ideas.md'), findsNothing); // no path line for a note at the vault root
    expect(find.text('Saved'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('editing saves 1 s after the last keystroke with If-Match = the note version',
      (tester) async {
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Changed');
    await tester.pump();
    expect(find.text('Unsaved'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 999));
    verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));
    await tester.pump(const Duration(milliseconds: 1));
    await tester.pump();
    verify(() => api.saveNote('v1', 'n1', 3, 'Changed')).called(1);
    expect(find.text('Saved'), findsOneWidget);

    // The next save carries the version the server returned.
    await tester.enterText(find.byKey(const Key('note-editor')), 'Changed again');
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    verify(() => api.saveNote('v1', 'n1', 4, 'Changed again')).called(1);
    await unmount(tester);
  });

  testWidgets('switching notes flushes pending text immediately', (tester) async {
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Unsaved text');
    await tester.pump(const Duration(milliseconds: 200));
    await openNote(tester, 'Todo');
    verify(() => api.saveNote('v1', 'n1', 3, 'Unsaved text')).called(1);
    expect(find.text('todo body'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('closing the app within the debounce saves pending text before exiting', (tester) async {
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Last words');
    await tester.pump(const Duration(milliseconds: 200));
    final response = tester.binding.handleRequestAppExit();
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 3, 'Last words')).called(1);
    expect(find.textContaining('quit anyway?'), findsNothing);
    expect(await response, AppExitResponse.exit);
    await unmount(tester);
  });

  testWidgets('closing the app with a failed save asks before quitting', (tester) async {
    when(() => api.saveNote('v1', 'n1', 3, 'x')).thenThrow(ApiException(503, 'busy'));
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'x');
    await tester.pump(const Duration(milliseconds: 200));
    var response = tester.binding.handleRequestAppExit();
    await tester.pumpAndSettle();
    expect(find.text('Unsaved changes — quit anyway?'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(await response, AppExitResponse.cancel);

    response = tester.binding.handleRequestAppExit();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Quit'));
    await tester.pumpAndSettle();
    expect(await response, AppExitResponse.exit);
    await unmount(tester);
  });

  Future<void> failSaves(WidgetTester tester) async {
    when(() => api.saveNote('v1', 'n1', 3, 'x')).thenThrow(ApiException(503, 'busy'));
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'x');
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(find.text('Not saved — try again'), findsOneWidget);
  }

  Future<void> pumpPushedWorkspace(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1400, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true)],
      retry: (_, _) => null,
      child: MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(builder: (_) => const WorkspaceScreen(vault: editorVault)),
              ),
              child: const Text('launch'),
            ),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('launch'));
    await tester.pumpAndSettle();
  }

  testWidgets('opening another note while the save failed asks; Stay keeps the text', (tester) async {
    await pumpWorkspace(tester, editorVault);
    await failSaves(tester);
    await openNote(tester, 'Todo');
    expect(find.text('Discard unsaved changes to Ideas?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await tester.pumpAndSettle();
    expect(find.text('x'), findsOneWidget);
    expect(find.text('todo body'), findsNothing);

    await openNote(tester, 'Todo');
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.text('todo body'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a backlink away from a note in conflict asks before discarding', (tester) async {
    when(() => api.backlinks('v1', 'n1')).thenAnswer((_) async => [todo]);
    when(() => api.saveNote('v1', 'n1', 3, 'Mine')).thenAnswer(
      (_) async => Conflict(note(meta('n1', 'Ideas.md', version: 7), 'Theirs')),
    );
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Mine');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(5, 5)); // dismiss the conflict dialog: stays in conflict
    await tester.pumpAndSettle();
    expect(find.text('Conflict'), findsOneWidget);
    // "Linked from 1 note" at the bottom of the column opens to list it.
    expect(find.text('Linked from 1 note'), findsOneWidget);
    await tester.tap(find.byKey(const Key('linked-from-toggle')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('backlink-n3')));
    await tester.pumpAndSettle();
    expect(find.text('Discard unsaved changes to Ideas?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await tester.pumpAndSettle();
    expect(find.text('Mine'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a search hit away from a note whose save failed asks first', (tester) async {
    when(() => api.search('v1', 'todo', limit: any(named: 'limit'))).thenAnswer(
      (_) async => [SearchHit(note: todo, snippet: '', highlights: const [], score: 1)],
    );
    await pumpWorkspace(tester, editorVault);
    await failSaves(tester);
    // M13: the Search button opens the command sheet; full-text search is its "Search in notes".
    await tester.tap(find.byTooltip('Search'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('command-field')), '>search in');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('cmd:searchText')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('search-field')), 'todo');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('hit-n3')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('search-field')), findsNothing);
    expect(find.text('Discard unsaved changes to Ideas?'), findsOneWidget);
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.text('todo body'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('popping the workspace route with a failed save asks first', (tester) async {
    await pumpPushedWorkspace(tester);
    await failSaves(tester);
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.text('Discard unsaved changes to Ideas?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await tester.pumpAndSettle();
    expect(find.text('launch'), findsNothing);
    expect(find.text('x'), findsOneWidget);

    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.text('launch'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('popping the workspace route with pending text saves it without asking', (tester) async {
    await pumpPushedWorkspace(tester);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'pending');
    await tester.pump(const Duration(milliseconds: 100));
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 3, 'pending')).called(1);
    expect(find.textContaining('Discard unsaved'), findsNothing);
    expect(find.text('launch'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a save that changes tags refreshes the tags panel; one that doesn\'t, doesn\'t',
      (tester) async {
    when(() => api.tags('v1')).thenAnswer((_) async => const []);
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Projects');
    await openNote(tester, 'Plan'); // plan has no tags; the stubbed save answers no tags
    clearInteractions(api);
    await tester.enterText(find.byKey(const Key('note-editor')), 'same tags');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verifyNever(() => api.tags('v1'));

    await openNote(tester, 'Ideas'); // tagged #work; the save answers no tags
    clearInteractions(api);
    await tester.enterText(find.byKey(const Key('note-editor')), 'no more tags');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verify(() => api.tags('v1')).called(1);
    await unmount(tester);
  });

  testWidgets('creating a note refreshes the tags panel', (tester) async {
    when(() => api.tags('v1')).thenAnswer((_) async => const []);
    final created = meta('n7', 'Groceries.md');
    when(() => api.createNote('v1', 'Groceries.md', body: any(named: 'body')))
        .thenAnswer((_) async => note(created, ''));
    stubNote(created, '');
    await pumpWorkspace(tester, editorVault);
    clearInteractions(api);
    await tester.tap(find.byKey(const Key('new-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('prompt-field')), 'Groceries');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    verify(() => api.tags('v1')).called(1);
    await unmount(tester);
  });

  testWidgets('a save that changes links refreshes backlinks', (tester) async {
    when(() => api.backlinks('v1', any())).thenAnswer((_) async => const []);
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Projects');
    await openNote(tester, 'Plan');
    clearInteractions(api);
    await tester.enterText(find.byKey(const Key('note-editor')), 'The plan body, longer');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verifyNever(() => api.backlinks('v1', any()));

    await tester.enterText(find.byKey(const Key('note-editor')), 'Links to [[Plan]] now');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    verify(() => api.backlinks('v1', 'n2')).called(1);
    await unmount(tester);
  });

  testWidgets('reopening the vault in the same session fetches a fresh tree', (tester) async {
    tester.view.physicalSize = const Size(1400, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final show = ValueNotifier(true);
    addTearDown(show.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true)],
      retry: (_, _) => null,
      child: MaterialApp(
        home: ValueListenableBuilder<bool>(
          valueListenable: show,
          builder: (_, on, _) => on ? const WorkspaceScreen(vault: editorVault) : const Text('picker'),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Todo'), findsOneWidget);
    show.value = false;
    await tester.pumpAndSettle();
    stubTree([ideas, plan]);
    show.value = true;
    await tester.pumpAndSettle();
    expect(find.text('Todo'), findsNothing);
    verify(() => api.tree('v1')).called(2);
  });

  testWidgets('the tree is fetched again when the app resumes', (tester) async {
    await pumpWorkspace(tester, editorVault);
    clearInteractions(api);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    verify(() => api.tree('v1')).called(1);
  });

  testWidgets('the refresh action fetches the tree again', (tester) async {
    await pumpWorkspace(tester, editorVault);
    clearInteractions(api);
    stubTree([ideas, plan]);
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Refresh notes'));
    await tester.pumpAndSettle();
    verify(() => api.tree('v1')).called(1);
    expect(find.text('Todo'), findsNothing);
  });

  testWidgets('viewer sees no edit, create, rename or delete controls', (tester) async {
    await pumpWorkspace(tester, viewerVault);
    expect(find.byKey(const Key('new-note')), findsNothing);
    expect(find.byKey(const Key('new-folder')), findsNothing);
    expect(find.byKey(const Key('new-from-template')), findsNothing);
    expect(find.byKey(const Key('daily-empty')), findsNothing);
    expect(find.byTooltip('Today’s note'), findsNothing);
    // The folder menu only offers the download.
    await tester.tap(find.byTooltip('Folder actions'));
    await tester.pumpAndSettle();
    expect(find.text('Download folder (.zip)'), findsOneWidget);
    for (final w in ['New note here', 'New folder here', 'Delete folder']) {
      expect(find.text(w), findsNothing);
    }
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    // The note menu offers only what doesn't write to the vault.
    await tester.tap(find.byKey(const ValueKey('note-menu:n1')));
    await tester.pumpAndSettle();
    expect(find.text('Pin'), findsOneWidget);
    expect(find.text('Share…'), findsOneWidget);
    for (final w in ['Rename or move', 'Publish to the web', 'Stop publishing', 'Move to trash']) {
      expect(find.text(w), findsNothing);
    }
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Library menu'));
    await tester.pumpAndSettle();
    expect(find.text('Tasks'), findsOneWidget);
    expect(find.text('Trash'), findsOneWidget);
    expect(find.text('Export library'), findsOneWidget);
    expect(find.text('Import zip…'), findsNothing);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    await openNote(tester, 'Ideas');
    expect(find.byKey(const Key('note-editor')), findsNothing);
    expect(find.byKey(const Key('toggle-preview')), findsNothing);
    expect(find.byType(TextField), findsNothing);
    expect(find.text('Read-only'), findsOneWidget);
    expect(find.text('the plan'), findsOneWidget); // rendered preview
    await tester.pump(const Duration(seconds: 3));
    verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));
    await unmount(tester);
  });

  testWidgets('note menu → Download… → Markdown saves the open note’s text as <title>.md', (tester) async {
    final saver = FakeSaver();
    await pumpWorkspace(tester, editorVault, overrides: [fileSaverProvider.overrideWithValue(saver)]);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Typed just now');
    await tester.tap(find.byKey(const ValueKey('note-menu:n1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Download…'));
    await tester.pumpAndSettle();
    expect(find.text('Markdown with attachments (.zip)'), findsNothing); // no embeds
    await tester.tap(find.text('Markdown (.md)'));
    await tester.pumpAndSettle();
    expect(saver.saved.single.$1, 'Ideas.md');
    expect(utf8.decode(saver.saved.single.$2), 'Typed just now');
    expect(find.text('Saved Ideas.md'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('Download… on a closed note reads its body; embeds offer the zip', (tester) async {
    final saver = FakeSaver();
    stubNote(todo, 'see ![[cat.png]]');
    await pumpWorkspace(tester, editorVault, overrides: [fileSaverProvider.overrideWithValue(saver)]);
    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Download…'));
    await tester.pumpAndSettle();
    expect(find.text('Markdown with attachments (.zip)'), findsOneWidget);
    await tester.tap(find.text('Markdown (.md)'));
    await tester.pumpAndSettle();
    expect(saver.saved.single.$1, 'Todo.md');
    expect(utf8.decode(saver.saved.single.$2), 'see ![[cat.png]]');
    await unmount(tester);
  });

  testWidgets('folder menu → Download folder starts a folder export', (tester) async {
    when(() => api.startExport('v1', folder: 'Projects')).thenAnswer((_) async =>
        const Job(id: 'j1', kind: 'export', status: JobStatus.failed, createdAt: '', error: 'boom'));
    await pumpWorkspace(tester, editorVault);
    await tester.tap(find.byTooltip('Folder actions'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Download folder (.zip)'));
    await tester.pumpAndSettle();
    expect(find.text('Download “Projects”'), findsOneWidget);
    expect(find.text('The job failed (boom).'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    verify(() => api.startExport('v1', folder: 'Projects')).called(1);
    await unmount(tester);
  });

  testWidgets('tapping a wikilink in preview opens the target note', (tester) async {
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.tap(find.byKey(const Key('toggle-preview')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('note-editor')), findsNothing);
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    verify(() => api.getNote('v1', 'n2')).called(1);
    expect(find.text('The plan body'), findsOneWidget);
    expect(find.text('Projects/Plan.md'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('an unresolved wikilink creates the note at newNotePathFor and opens it', (tester) async {
    final created = meta('n9', 'New Idea.md');
    when(() => api.createNote('v1', 'New Idea.md', body: any(named: 'body')))
        .thenAnswer((_) async => note(created, ''));
    stubNote(created, '');
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.tap(find.byKey(const Key('toggle-preview')));
    await tester.pumpAndSettle();
    stubTree([ideas, plan, todo, created]);
    await tester.tap(find.text('New Idea'));
    await tester.pumpAndSettle();
    verify(() => api.createNote('v1', 'New Idea.md')).called(1);
    expect(find.text('New Idea'), findsWidgets);
    await unmount(tester);
  });

  testWidgets('a viewer tapping an unresolved wikilink creates nothing', (tester) async {
    await pumpWorkspace(tester, viewerVault);
    await openNote(tester, 'Ideas');
    await tester.tap(find.text('New Idea'));
    await tester.pumpAndSettle();
    verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
    expect(find.textContaining('read-only for you'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a save conflict opens the dialog; Take theirs loads the server note', (tester) async {
    when(() => api.saveNote('v1', 'n1', 3, 'Mine')).thenAnswer(
      (_) async => Conflict(note(meta('n1', 'Ideas.md', version: 7), 'Theirs')),
    );
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Mine');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('This note changed somewhere else'), findsOneWidget);
    await tester.tap(find.text('Take theirs'));
    await tester.pumpAndSettle();
    expect(find.text('Theirs'), findsOneWidget);
    expect(find.text('Saved'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('note-editor')), 'Theirs, edited');
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    verify(() => api.saveNote('v1', 'n1', 7, 'Theirs, edited')).called(1);
    await unmount(tester);
  });

  testWidgets('a save conflict: Keep mine re-saves my text with the server version', (tester) async {
    when(() => api.saveNote('v1', 'n1', 3, 'Mine')).thenAnswer(
      (_) async => Conflict(note(meta('n1', 'Ideas.md', version: 7), 'Theirs')),
    );
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'Mine');
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Keep mine'));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 7, 'Mine')).called(1);
    expect(find.text('Saved'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a failed save shows Not saved — try again, and retry re-sends', (tester) async {
    var fail = true;
    when(() => api.saveNote('v1', 'n1', 3, 'x')).thenAnswer((_) async {
      if (fail) throw ApiException(503, 'busy');
      return Saved(meta('n1', 'Ideas.md', version: 4));
    });
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.enterText(find.byKey(const Key('note-editor')), 'x');
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(find.text('Not saved — try again'), findsOneWidget);
    fail = false;
    await tester.tap(find.text('Not saved — try again'));
    await tester.pumpAndSettle();
    expect(find.text('Saved'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('rename to a taken path shows that the name is taken', (tester) async {
    when(() => api.saveNote('v1', 'n3', 1, 'todo body', path: 'Ideas.md'))
        .thenThrow(PathTakenException(409, 'path_taken'));
    await pumpWorkspace(tester, editorVault);
    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Rename or move'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('prompt-field')), 'Ideas');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.textContaining('name is taken'), findsOneWidget);
  });

  testWidgets('renaming the open note goes through its pane and refreshes the tree', (tester) async {
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    await tester.tap(find.byKey(const ValueKey('note-menu:n1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Rename or move'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('prompt-field')), 'Archive/Ideas 2');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n1', 3, any(), path: 'Archive/Ideas 2.md')).called(1);
    expect(find.text('Archive/Ideas 2.md'), findsOneWidget);
    verify(() => api.tree('v1')).called(greaterThan(1));
    await unmount(tester);
  });

  testWidgets('move to trash is version-guarded; a conflict asks before trashing anyway', (tester) async {
    when(() => api.deleteNote('v1', 'n3', version: 1))
        .thenAnswer((_) async => Conflict(note(meta('n3', 'Todo.md', version: 2), 'newer')));
    when(() => api.deleteNote('v1', 'n3')).thenAnswer((_) async => const Deleted());
    await pumpWorkspace(tester, editorVault);
    await tester.tap(find.byKey(const ValueKey('note-menu:n3')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Move to trash'));
    await tester.pumpAndSettle();
    expect(find.text('This note changed since you opened it'), findsOneWidget);
    await tester.tap(find.text('Move to trash anyway'));
    await tester.pumpAndSettle();
    verify(() => api.deleteNote('v1', 'n3')).called(1);
  });

  testWidgets('deleting a folder with notes in it trashes them, then the folder, with Undo', (tester) async {
    when(() => api.deleteNote('v1', 'n2', version: 5)).thenAnswer((_) async => const Deleted());
    when(() => api.deleteFolder('v1', 'Projects')).thenAnswer((_) async {});
    when(() => api.restoreNote('v1', 'n2')).thenAnswer((_) async => plan);
    when(() => api.createFolder('v1', 'Projects')).thenThrow(ApiException(409, 'path_taken'));
    await pumpWorkspace(tester, editorVault);
    await tester.tap(find.byKey(const ValueKey('folder-menu:Projects')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete folder…'));
    await tester.pumpAndSettle();
    expect(find.text('“Projects” and everything in it go to the trash: 1 note.'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Delete folder'));
    await tester.pumpAndSettle();
    verify(() => api.deleteNote('v1', 'n2', version: 5)).called(1);
    verify(() => api.deleteFolder('v1', 'Projects')).called(1);
    expect(find.text('Moved “Projects” to the trash.'), findsOneWidget);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    verify(() => api.restoreNote('v1', 'n2')).called(1);
  });

  testWidgets('new note creates it in the vault root and opens it', (tester) async {
    final created = meta('n7', 'Groceries.md');
    when(() => api.createNote('v1', 'Groceries.md', body: any(named: 'body')))
        .thenAnswer((_) async => note(created, ''));
    stubNote(created, '');
    await pumpWorkspace(tester, editorVault);
    await tester.tap(find.byKey(const Key('new-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('prompt-field')), 'Groceries');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    expect(find.text('Groceries'), findsWidgets);
    await unmount(tester);
  });

  testWidgets('a tag from the tags panel filters the tree until cleared', (tester) async {
    await pumpWorkspace(tester, editorVault);
    expect(find.text('Todo'), findsOneWidget);
    tester.widget<TagsPanel>(find.byType(TagsPanel)).onTag('work');
    await tester.pumpAndSettle();
    expect(find.text('#work'), findsOneWidget);
    expect(find.text('Todo'), findsNothing);
    expect(find.text('Ideas'), findsOneWidget);
    await tester.tap(find.byTooltip('Clear tag filter'));
    await tester.pumpAndSettle();
    expect(find.text('Todo'), findsOneWidget);
  });

  testWidgets('phones open on the prompt library, the tree in the drawer; back returns to the library',
      (tester) async {
    await pumpWorkspace(tester, editorVault, size: const Size(600, 900));
    expect(find.byKey(const Key('trail-strip')), findsNothing);
    expect(find.byKey(const Key('trail-empty')), findsOneWidget);
    expect(find.byKey(const Key('new-prompt-fab')), findsOneWidget);
    expect(find.byKey(const ValueKey('note:n3')), findsNothing); // the tree is in the drawer
    await openDrawer(tester);
    await openNote(tester, 'Todo');
    expect(find.text('todo body'), findsOneWidget);
    expect(find.byKey(const Key('trail-strip')), findsOneWidget);
    expect(find.byKey(const Key('new-prompt-fab')), findsNothing);
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    expect(find.byType(Drawer), findsOneWidget);
    await openNote(tester, 'Ideas');
    expect(find.byType(Drawer), findsNothing);
    expect(find.text('Hello world. See [[Plan|the plan]] and [[New Idea]].'), findsOneWidget);

    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('trail-strip')), findsNothing);
    expect(find.byKey(const Key('trail-empty')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('phones: backlinks sit at the bottom of the column, history in its menu', (tester) async {
    when(() => api.backlinks('v1', any())).thenAnswer((_) async => [todo]);
    await pumpWorkspace(tester, editorVault, size: const Size(400, 800));
    expect(find.byTooltip('History'), findsNothing);
    await openDrawer(tester);
    await openNote(tester, 'Ideas');
    expect(find.text('Linked from 1 note'), findsOneWidget);
    await tester.tap(find.descendant(
        of: find.byKey(const Key('open-note-menu')), matching: find.byTooltip('Note actions')));
    await tester.pumpAndSettle();
    expect(find.text('History'), findsOneWidget);
    expect(find.text('Focus'), findsOneWidget);
    expect(find.text('Close column'), findsOneWidget);
    await tester.tap(find.text('Close column'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('trail-strip')), findsNothing);
    await unmount(tester);
  });

  testWidgets('the empty library offers New prompt, which creates one in Prompts/ and opens it', (tester) async {
    final created = meta('n8', 'Prompts/Summarise.md');
    when(() => api.createNote('v1', 'Prompts/Summarise.md', body: any(named: 'body')))
        .thenAnswer((_) async => note(created, ''));
    stubNote(created, 'Summarise {{topic}}');
    await pumpWorkspace(tester, editorVault);
    await tester.tap(find.byKey(const Key('new-prompt-empty')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('prompt-field')), 'Summarise');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    verify(() => api.createNote('v1', 'Prompts/Summarise.md', body: newPromptBody)).called(1);
    expect(find.text('Summarise {{topic}}'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a vault with no tags shows no tags panel', (tester) async {
    when(() => api.tags('v1')).thenAnswer((_) async => const []);
    await pumpWorkspace(tester, editorVault);
    expect(find.byType(TagsPanel), findsNothing);
    expect(find.text('No tags'), findsNothing);
    await unmount(tester);
  });

  testWidgets('phones: a wikilink opens the next column; back goes to the one before', (tester) async {
    await pumpWorkspace(tester, editorVault, size: const Size(600, 900));
    await openDrawer(tester);
    await openNote(tester, 'Ideas');
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.byKey(const Key('toggle-preview')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
    expect(find.text('The plan body'), findsOneWidget);
    expect(find.byKey(const ValueKey('pill:1')), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    // Column 1 again, still in read mode (remembered for the note).
    expect(find.text('the plan'), findsOneWidget);
    expect(find.byKey(const ValueKey('pill:1')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('history restores a version and adopts it', (tester) async {
    when(() => api.history('v1', 'n1')).thenAnswer((_) async => const [
          HistoryEntry(version: 3, updatedAt: '', updatedBy: ''),
          HistoryEntry(version: 2, updatedAt: '', updatedBy: ''),
        ]);
    when(() => api.historyVersion('v1', 'n1', 2))
        .thenAnswer((_) async => note(meta('n1', 'Ideas.md', version: 2), 'Old text'));
    when(() => api.restore('v1', 'n1', 3, 2)).thenAnswer((_) async => Saved(meta('n1', 'Ideas.md', version: 4)));
    await pumpWorkspace(tester, editorVault);
    await openNote(tester, 'Ideas');
    stubNote(meta('n1', 'Ideas.md', version: 4), 'Old text');
    await openColumnMenu(tester, 'History');
    await tester.pumpAndSettle();
    expect(find.text('Old text'), findsOneWidget);
    await tester.tap(find.text('Restore version 2'));
    await tester.pumpAndSettle();
    verify(() => api.restore('v1', 'n1', 3, 2)).called(1);
    expect(find.byKey(const Key('note-editor')), findsOneWidget);
    expect(find.text('Old text'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('note-editor')), 'Old text!');
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    verify(() => api.saveNote('v1', 'n1', 4, 'Old text!')).called(1);
    await unmount(tester);
  });

  testWidgets('viewer history has no restore button', (tester) async {
    when(() => api.history('v1', 'n1')).thenAnswer((_) async => const [
          HistoryEntry(version: 3, updatedAt: '', updatedBy: ''),
          HistoryEntry(version: 2, updatedAt: '', updatedBy: ''),
        ]);
    when(() => api.historyVersion('v1', 'n1', 2))
        .thenAnswer((_) async => note(meta('n1', 'Ideas.md', version: 2), 'Old text'));
    await pumpWorkspace(tester, viewerVault);
    await openNote(tester, 'Ideas');
    await openColumnMenu(tester, 'History');
    await tester.pumpAndSettle();
    expect(find.text('Old text'), findsOneWidget);
    expect(find.textContaining('Restore'), findsNothing);
    await unmount(tester);
  });
}
