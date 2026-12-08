import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/tasks/tasks_screen.dart';

import 'helpers.dart';

const a1 = VaultTask(noteId: 'na', path: 'b/A.md', title: 'A', line: 3, text: 'milk', done: false);
const a2 = VaultTask(noteId: 'na', path: 'b/A.md', title: 'A', line: 1, text: 'eggs', done: false);
const z1 = VaultTask(noteId: 'nz', path: 'a/Z.md', title: 'Z', line: 2, text: 'call', done: false);

Note noteWith(String id, String body, {int version = 4}) =>
    Note(id: id, path: '$id.md', title: id, tags: const [], version: version, updatedAt: '', updatedBy: '', body: body);

void main() {
  late MockApi api;
  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    when(() => api.tasks('v1', status: TaskStatus.open)).thenAnswer((_) async => [a1, a2, z1]);
    when(() => api.tasks('v1', status: TaskStatus.done)).thenAnswer((_) async => const []);
  });

  group('toggleTaskInNote', () {
    test('flips the line and saves with If-Match', () async {
      when(() => api.getNote('v1', 'na')).thenAnswer((_) async => noteWith('na', '- [ ] eggs\nx\n- [ ] milk'));
      when(() => api.saveNote('v1', 'na', 4, '- [ ] eggs\nx\n- [x] milk'))
          .thenAnswer((_) async => Saved(meta('na')));
      expect(await toggleTaskInNote(api, 'v1', a1), ToggleOutcome.toggled);
      verify(() => api.saveNote('v1', 'na', 4, '- [ ] eggs\nx\n- [x] milk')).called(1);
    });

    test('stale when the line no longer holds the task', () async {
      when(() => api.getNote('v1', 'na')).thenAnswer((_) async => noteWith('na', 'new first line\n- [ ] eggs'));
      expect(await toggleTaskInNote(api, 'v1', a1), ToggleOutcome.stale);
      verifyNever(() => api.saveNote(any(), any(), any(), any()));
    });

    test('a version conflict retries once on the server text', () async {
      when(() => api.getNote('v1', 'na')).thenAnswer((_) async => noteWith('na', 'a\nb\n- [ ] milk'));
      when(() => api.saveNote('v1', 'na', 4, any()))
          .thenAnswer((_) async => Conflict(noteWith('na', 'A\nB\n- [ ] milk', version: 5)));
      when(() => api.saveNote('v1', 'na', 5, 'A\nB\n- [x] milk')).thenAnswer((_) async => Saved(meta('na')));
      expect(await toggleTaskInNote(api, 'v1', a1), ToggleOutcome.toggled);
    });

    test('already in the wanted state: nothing is saved', () async {
      when(() => api.getNote('v1', 'na')).thenAnswer((_) async => noteWith('na', 'a\nb\n- [x] milk'));
      expect(await toggleTaskInNote(api, 'v1', a1), ToggleOutcome.toggled);
      verifyNever(() => api.saveNote(any(), any(), any(), any()));
    });
  });

  Future<List<VaultTask>> pump(WidgetTester tester, VaultSummary vault,
      {Future<ToggleOutcome> Function(VaultTask)? onToggle, List<String>? opened}) async {
    final toggled = <VaultTask>[];
    await pumpScreen(
      tester,
      api,
      TasksScreen(
        vault: vault,
        onOpen: (id) => opened?.add(id),
        onToggle: onToggle ??
            (t) async {
              toggled.add(t);
              return ToggleOutcome.toggled;
            },
      ),
      pushed: true,
    );
    await tester.pumpAndSettle();
    return toggled;
  }

  testWidgets('groups by note in path order, tasks in line order', (tester) async {
    await pump(tester, editorVault);
    final titles = tester
        .widgetList<ListTile>(find.byType(ListTile))
        .map((t) => (t.key as ValueKey<String>?)?.value)
        .whereType<String>()
        .toList();
    expect(titles, ['task-note:nz', 'task-note:na']);
    final boxes = tester.widgetList<CheckboxListTile>(find.byType(CheckboxListTile)).map((t) => t.key).toList();
    expect(boxes, const [ValueKey('task:nz:2'), ValueKey('task:na:1'), ValueKey('task:na:3')]);
  });

  testWidgets('ticking calls onToggle with the shown state and keeps the tick', (tester) async {
    final toggled = await pump(tester, editorVault);
    await tester.tap(find.text('milk'));
    await tester.pumpAndSettle();
    expect(toggled.single.line, 3);
    expect(toggled.single.done, isFalse);
    expect(tester.widget<CheckboxListTile>(find.byKey(const ValueKey('task:na:3'))).value, isTrue);
  });

  testWidgets('a stale tick reloads the list', (tester) async {
    await pump(tester, editorVault, onToggle: (_) async => ToggleOutcome.stale);
    await tester.tap(find.text('milk'));
    await tester.pumpAndSettle();
    expect(find.textContaining('changed since this list was made'), findsOneWidget);
    verify(() => api.tasks('v1', status: TaskStatus.open)).called(2);
  });

  testWidgets('a failed tick reverts', (tester) async {
    await pump(tester, editorVault, onToggle: (_) async => throw ApiException(503, 'busy'));
    await tester.tap(find.text('milk'));
    await tester.pumpAndSettle();
    expect(tester.widget<CheckboxListTile>(find.byKey(const ValueKey('task:na:3'))).value, isFalse);
    expect(find.textContaining('busy'), findsOneWidget);
  });

  testWidgets('viewers see the list but cannot tick', (tester) async {
    final toggled = await pump(tester, viewerVault);
    expect(tester.widget<CheckboxListTile>(find.byKey(const ValueKey('task:na:3'))).onChanged, isNull);
    await tester.tap(find.text('milk'));
    await tester.pumpAndSettle();
    expect(toggled, isEmpty);
  });

  testWidgets('filters and opening a note', (tester) async {
    final opened = <String>[];
    await pump(tester, editorVault, opened: opened);
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(find.text('No finished tasks yet.'), findsOneWidget);
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Z'));
    await tester.pumpAndSettle();
    expect(opened, ['nz']);
    expect(find.text('launch'), findsOneWidget); // popped
  });
}
