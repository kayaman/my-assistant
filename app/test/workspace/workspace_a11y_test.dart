// M13 accessibility: every tappable control in the workspace has a label (tooltip or
// Semantics) and a 48x48 tap target, wide and narrow, with and without a note open.
import 'package:flutter/material.dart';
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

Future<void> pump(WidgetTester tester, VaultSummary vault, Size size) async {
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

Future<void> meetsGuidelines(WidgetTester tester) async {
  await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
  await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
}

void main() {
  setUp(() {
    api = MockApi();
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(folders: const ['Projects'], notes: [ideas, plan]));
    when(() => api.getNote('v1', 'n1')).thenAnswer((_) async => note(ideas, '# Ideas\nSee [[Plan]].'));
    when(() => api.getNote('v1', 'n2')).thenAnswer((_) async => note(plan, 'The plan body'));
    when(() => api.tags(any())).thenAnswer((_) async => [const TagCount('work', 2)]);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => [ideas]);
  });

  testWidgets('wide: tree, editor and backlinks', (tester) async {
    final handle = tester.ensureSemantics();
    await pump(tester, editorVault, const Size(1400, 900));
    await meetsGuidelines(tester);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await meetsGuidelines(tester);
    await unmount(tester);
    handle.dispose();
  });

  testWidgets('narrow: the note and the drawer', (tester) async {
    final handle = tester.ensureSemantics();
    // With no note open the phone shows the prompt library; the tree is in the drawer, opened
    // from the app bar there and from the trail strip's menu once a note is open.
    await pump(tester, editorVault, const Size(400, 800));
    await meetsGuidelines(tester);
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    await meetsGuidelines(tester);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await meetsGuidelines(tester);
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    await meetsGuidelines(tester);
    await unmount(tester);
    handle.dispose();
  });

  testWidgets('a viewer reading a note', (tester) async {
    final handle = tester.ensureSemantics();
    await pump(tester, viewerVault, const Size(1400, 900));
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await meetsGuidelines(tester);
    await unmount(tester);
    handle.dispose();
  });
}
