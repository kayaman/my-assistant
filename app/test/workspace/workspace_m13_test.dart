// M13 "Trail": links open as columns, spines, tiers, focus and read modes, the folder panel,
// and the commands the palette uses.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/trail.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_pane.dart';
import 'package:notes_app/workspace/trail/trail_columns.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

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
  updatedAt: m.updatedAt,
  updatedBy: m.updatedBy,
  body: body,
);

final ideas = meta('n1', 'Ideas.md');
final plan = meta('n2', 'Projects/Plan.md');
final todo = meta('n3', 'Todo.md');
final extra = meta('n4', 'Extra.md');

late MockApi api;
late ProviderContainer container;

Future<void> pump(WidgetTester tester, {Size size = const Size(1440, 900), bool keepContainer = false}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  if (!keepContainer) {
    container = ProviderContainer(
      overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true)],
      retry: (_, _) => null,
    );
  }
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: WorkspaceScreen(vault: editorVault)),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
  await tester.pumpAndSettle();
}

Future<void> openNote(WidgetTester tester, String title) async {
  await tester.tap(find.text(title).first);
  await tester.pumpAndSettle();
}

Trail trail() => container.read(trailProvider('v1'));

Future<void> readMode(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('toggle-preview')));
  await tester.pumpAndSettle();
}

void main() {
  setUp(() {
    api = MockApi();
    when(() => api.tree('v1'))
        .thenAnswer((_) async => Tree(folders: const ['Projects'], notes: [ideas, plan, todo, extra]));
    when(() => api.getNote('v1', 'n1')).thenAnswer((_) async => note(ideas, 'See [[Plan|the plan]].'));
    when(() => api.getNote('v1', 'n2')).thenAnswer((_) async => note(plan, 'Next: [[Todo]]'));
    when(() => api.getNote('v1', 'n3')).thenAnswer((_) async => note(todo, 'todo body, back to [[Ideas]]'));
    when(() => api.getNote('v1', 'n4')).thenAnswer((_) async => note(extra, 'extra body'));
    when(() => api.backlinks('v1', any())).thenAnswer((_) async => const []);
    when(() => api.tags('v1')).thenAnswer((_) async => const []);
  });

  testWidgets('desktop: a link opens the note as the next column; both stay open', (tester) async {
    await pump(tester);
    expect(find.byKey(const Key('trail-rail')), findsOneWidget);
    expect(find.byKey(const Key('folder-panel')), findsOneWidget);
    await openNote(tester, 'Ideas');
    await readMode(tester);
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n2'], 1, 0));
    // Column 2 edits; column 1 shows the note read-only.
    expect(find.byType(NotePane), findsOneWidget);
    expect(find.byKey(const Key('note-editor')), findsOneWidget);
    expect(find.byKey(const ValueKey('read-column:n1')), findsOneWidget);
    expect(find.byKey(const ValueKey('column-number:1')), findsOneWidget);
    expect(find.byKey(const ValueKey('column-number:2')), findsOneWidget);
    // The active column's number sits in an ink square; the other's has no fill.
    BoxDecoration number(int n) =>
        tester.widget<Container>(find.byKey(ValueKey('column-number:$n'))).decoration! as BoxDecoration;
    expect(number(2).color, isNotNull);
    expect(number(1).color, isNull);
    await unmount(tester);
  });

  testWidgets('phone: Back walks the trail, then returns to the prompt library', (tester) async {
    await pump(tester, size: const Size(390, 844));
    await tester.tap(find.byTooltip('Open navigation menu')); // the tree is in the drawer
    await tester.pumpAndSettle();
    await openNote(tester, 'Ideas');
    await readMode(tester);
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n2'], 1, 0));
    await tester.tap(find.byKey(const Key('trail-back')));
    await tester.pumpAndSettle();
    expect(trail().active, 0);
    await tester.tap(find.byKey(const Key('trail-back')));
    await tester.pumpAndSettle();
    expect(trail().ids, isEmpty);
    expect(find.byKey(const Key('trail-back')), findsNothing);
    expect(find.byKey(const Key('trail-empty')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a link followed from an earlier column drops the columns after it', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    await readMode(tester);
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    // Plan (active) links to Todo.
    await readMode(tester);
    await tester.tap(find.text('Todo').last);
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n2', 'n3'], 2, 1));
    // Column 1 folded into a spine; activating it moves the open pair back.
    expect(find.byKey(const ValueKey('spine:1')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('spine:1')));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n2', 'n3'], 0, 0));
    expect(find.byKey(const ValueKey('spine:3')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('tapping a read-only column, or its Edit button, makes it the active one', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    await readMode(tester);
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('activate-column:1')));
    await tester.pumpAndSettle();
    expect(trail().active, 0);
    expect(find.byKey(const ValueKey('read-column:n2')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('read-column:n2')));
    await tester.pumpAndSettle();
    expect(trail().active, 1);
    await unmount(tester);
  });

  testWidgets('a link in a read-only column follows from that column', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    WorkspaceScreen.commandsOf(tester.element(find.byType(NotePane)))!.openBeside('n4');
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n4'], 1, 0));
    await tester.tap(find.text('the plan'));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n2'], 1, 0));
    expect(find.text('Next: [[Todo]]'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('the tree starts a fresh trail; Open beside appends', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    await tester.tap(find.byKey(const ValueKey('note-menu:n4')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Open beside'));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n4'], 1, 0));
    await openNote(tester, 'Todo');
    expect(trail(), Trail(['n3'], 0, 0));
    await unmount(tester);
  });

  testWidgets('closing the active column activates the one before; the last leaves the empty state', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    WorkspaceScreen.commandsOf(tester.element(find.byType(NotePane)))!.openBeside('n4');
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1', 'n4'], 1, 0));
    await tester.tap(find.byKey(const ValueKey('close-column:2')));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1'], 0, 0));
    await tester.tap(find.byKey(const ValueKey('close-column:1')));
    await tester.pumpAndSettle();
    expect(trail().isEmpty, isTrue);
    expect(find.text('Write your first prompt'), findsOneWidget); // the vault's home: its prompts
    await unmount(tester);
  });

  testWidgets('focus mode: only the active column; Ctrl+. toggles, Esc leaves', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    await tester.tap(find.byKey(const Key('toggle-focus')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('trail-rail')), findsNothing);
    expect(find.byKey(const Key('folder-panel')), findsNothing);
    expect(tester.getSize(find.byKey(const ValueKey('column:n1'))).width, lessThanOrEqualTo(44 * 16));
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('trail-rail')), findsOneWidget);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.period);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('trail-rail')), findsNothing);
    await unmount(tester);
  });

  testWidgets('read mode: Ctrl+E toggles it and it is remembered for the note', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    expect(find.byKey(const Key('note-editor')), findsOneWidget);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyE);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('note-editor')), findsNothing);
    expect(find.text('the plan'), findsOneWidget);
    await openNote(tester, 'Todo');
    expect(find.byKey(const Key('note-editor')), findsOneWidget);
    await openNote(tester, 'Ideas');
    expect(find.byKey(const Key('note-editor')), findsNothing);
    expect(container.read(readModeProvider), {'n1'});
    await unmount(tester);
  });

  testWidgets('go to heading puts the cursor on the heading', (tester) async {
    when(() => api.getNote('v1', 'n4')).thenAnswer((_) async => note(extra, 'intro\n## Plans\nbody\n## Later'));
    await pump(tester);
    await openNote(tester, 'Extra');
    final commands = WorkspaceScreen.commandsOf(tester.element(find.byType(NotePane)))!;
    commands.goToHeading();
    await tester.pumpAndSettle();
    expect(find.text('Go to heading'), findsOneWidget);
    await tester.tap(find.text('Later'));
    await tester.pumpAndSettle();
    final field = tester.widget<TextField>(find.byKey(const Key('note-editor')));
    expect(field.controller!.selection.baseOffset, 'intro\n## Plans\nbody\n'.length);
    await unmount(tester);
  });

  testWidgets('the folder panel hides from the rail and stays hidden (a device setting)', (tester) async {
    await pump(tester);
    await tester.tap(find.byKey(const Key('rail-folders')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('folder-panel')), findsNothing);
    await unmount(tester);
    await pump(tester, keepContainer: true);
    expect(find.byKey(const Key('folder-panel')), findsNothing);
    await unmount(tester);
  });

  testWidgets('the trail is kept per vault while the app runs', (tester) async {
    await pump(tester);
    await openNote(tester, 'Ideas');
    await unmount(tester);
    await pump(tester, keepContainer: true);
    expect(find.byKey(const Key('note-editor')), findsOneWidget);
    expect(trail(), Trail(['n1'], 0, 0));
    await unmount(tester);
  });

  testWidgets('tablet: one open column and spines; the folder panel overlays', (tester) async {
    await pump(tester, size: const Size(900, 900));
    expect(find.byKey(const Key('folder-panel')), findsOneWidget); // nothing open yet: inline
    await openNote(tester, 'Ideas');
    expect(find.byKey(const Key('folder-panel')), findsNothing);
    WorkspaceScreen.commandsOf(tester.element(find.byType(NotePane)))!.openBeside('n4');
    await tester.pumpAndSettle();
    expect(find.byType(ReadColumn), findsNothing);
    expect(find.byKey(const ValueKey('spine:1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('rail-folders')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('folder-panel')), findsOneWidget);
    expect(find.byKey(const Key('folder-scrim')), findsOneWidget);
    await tester.tap(find.byKey(const Key('folder-scrim')), warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('folder-panel')), findsNothing);
    await unmount(tester);
  });

  testWidgets('desktop search opens as a dialog over the trail', (tester) async {
    await pump(tester);
    // M13: the Search button opens the command sheet; full-text search is its "Search in notes".
    await tester.tap(find.byTooltip('Search'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('command-field')), '>search in');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('cmd:searchText')));
    await tester.pumpAndSettle();
    expect(find.byType(Dialog), findsOneWidget);
    expect(find.byKey(const Key('search-field')), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('a shell-supplied palette opens from the rail and Ctrl+K', (tester) async {
    TrailCommands? got;
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    container = ProviderContainer(overrides: [apiProvider.overrideWithValue(api)], retry: (_, _) => null);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          home: WorkspaceScreen(vault: editorVault, onOpenCommands: (_, c) => got = c),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Search'));
    await tester.pumpAndSettle();
    expect(got?.vaultId, 'v1');
    got = null;
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(got, isNotNull);
    await unmount(tester);
  });

  testWidgets('a trashed note leaves the trail', (tester) async {
    when(() => api.deleteNote('v1', 'n4', version: 1)).thenAnswer((_) async => const Deleted());
    await pump(tester);
    await openNote(tester, 'Ideas');
    WorkspaceScreen.commandsOf(tester.element(find.byType(NotePane)))!.openBeside('n4');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('note-menu:n4')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Move to trash'));
    await tester.pumpAndSettle();
    expect(trail(), Trail(['n1'], 0, 0));
    await unmount(tester);
  });
}
