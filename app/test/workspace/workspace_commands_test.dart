// M13 in the workspace: the command sheet goes to notes and runs the workspace's actions.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const viewerVault = VaultSummary(id: 'v1', name: 'Work', role: Role.viewer);

NoteMeta meta(String id, String path) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: const [],
      version: 1,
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

final ideas = meta('n1', 'Ideas.md');
final plan = meta('n2', 'Projects/Plan.md');

late MockApi api;

Future<void> pump(WidgetTester tester, VaultSummary vault, {Size size = const Size(1400, 900)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [apiProvider.overrideWithValue(api)],
    retry: (_, _) => null,
    child: MaterialApp(home: WorkspaceScreen(vault: vault)),
  ));
  await tester.pumpAndSettle();
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
  await tester.pumpAndSettle();
}

Future<void> openSheet(WidgetTester tester, [String query = '']) async {
  await tester.tap(find.byKey(const Key('command-sheet-button')));
  await tester.pumpAndSettle();
  if (query.isNotEmpty) {
    await tester.enterText(find.byKey(const Key('command-field')), query);
    await tester.pumpAndSettle();
  }
}

void main() {
  setUp(() {
    api = MockApi();
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(folders: const ['Projects'], notes: [ideas, plan]));
    when(() => api.getNote('v1', 'n1')).thenAnswer((_) async => note(ideas, 'Ideas body with [[Plan]].'));
    when(() => api.getNote('v1', 'n2')).thenAnswer((_) async => note(plan, 'The plan body'));
    when(() => api.tags(any())).thenAnswer((_) async => const []);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
  });

  testWidgets('typing a title and Enter opens the note', (tester) async {
    await pump(tester, editorVault);
    await openSheet(tester, 'plan');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.text('The plan body'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('> runs a workspace action on the open note', (tester) async {
    await pump(tester, editorVault);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await openSheet(tester, '>rename');
    await tester.tap(find.byKey(const ValueKey('cmd:rename')));
    await tester.pumpAndSettle();
    expect(find.text('Rename or move note'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    await unmount(tester);
  });

  testWidgets('a viewer is offered no rename, but pin and share', (tester) async {
    await pump(tester, viewerVault);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await openSheet(tester, '>');
    expect(find.byKey(const ValueKey('cmd:rename')), findsNothing);
    expect(find.byKey(const ValueKey('cmd:newNote')), findsNothing);
    expect(find.byKey(const ValueKey('cmd:pin')), findsOneWidget);
    expect(find.byKey(const ValueKey('cmd:share')), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    await unmount(tester);
  });

  testWidgets('long-press on a link peeks at the note; Open follows it', (tester) async {
    await pump(tester, editorVault);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('toggle-preview')));
    await tester.pumpAndSettle();
    await tester.longPress(find.byKey(const ValueKey('wikilink:Plan')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('peek-sheet')), findsOneWidget);
    expect(find.text('The plan body'), findsOneWidget);
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('peek-sheet')), findsNothing);
    expect(find.text('The plan body'), findsOneWidget); // now open in the editor
    await unmount(tester);
  });

  testWidgets('Show keyboard shortcuts lists them', (tester) async {
    await pump(tester, editorVault);
    await openSheet(tester, '>shortcuts');
    await tester.tap(find.byKey(const ValueKey('cmd:shortcuts')));
    await tester.pumpAndSettle();
    expect(find.text('Keyboard shortcuts'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    await unmount(tester);
  });
}
