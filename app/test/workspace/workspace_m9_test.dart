// M9 in the workspace: trash with undo, daily notes, templates, pins, recent, publish,
// share and task checkboxes through the open note's autosave.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/notetext.dart';
import 'package:notes_app/features/share/share_out.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/settings/app_settings.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

NoteMeta meta(String id, String path, {int version = 1, String? token}) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: const [],
      version: version,
      updatedAt: '',
      updatedBy: '',
      publicToken: token,
    );

Note note(NoteMeta m, String body) => Note(
      id: m.id,
      path: m.path,
      title: m.title,
      tags: m.tags,
      version: m.version,
      updatedAt: '',
      updatedBy: '',
      publicToken: m.publicToken,
      body: body,
    );

final ideas = meta('n1', 'Ideas.md', version: 3);
final todo = meta('n3', 'Todo.md');
final daily = meta('t1', 'Templates/Daily.md');
final pub = meta('n4', 'Public.md', token: 'tok123');

late MockApi api;
late List<String> copied;
late List<(String, String?)> shared;

void stubTree(List<NoteMeta> notes) =>
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(folders: const ['Templates'], notes: notes));

Future<ProviderContainer> pump(WidgetTester tester, VaultSummary vault) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [
      apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true),
      copyTextProvider.overrideWithValue((t) async => copied.add(t)),
      shareTextProvider.overrideWithValue((t, {subject}) async => shared.add((t, subject))),
    ],
    retry: (_, _) => null,
    child: MaterialApp(home: WorkspaceScreen(vault: vault)),
  ));
  await tester.pumpAndSettle();
  return ProviderScope.containerOf(tester.element(find.byType(WorkspaceScreen)));
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
  await tester.pumpAndSettle();
}

Future<void> noteMenu(WidgetTester tester, String id, String item) async {
  await tester.tap(find.byKey(ValueKey('note-menu:$id')));
  await tester.pumpAndSettle();
  await tester.tap(find.text(item));
  await tester.pumpAndSettle();
}

void main() {
  setUp(() {
    api = MockApi();
    copied = [];
    shared = [];
    stubTree([ideas, todo, daily, pub]);
    when(() => api.getNote('v1', 'n1')).thenAnswer((_) async => note(ideas, '# Ideas\n- [ ] first\n- [x] second'));
    when(() => api.getNote('v1', 'n3')).thenAnswer((_) async => note(todo, 'todo body'));
    when(() => api.getNote('v1', 't1'))
        .thenAnswer((_) async => note(daily, '# {{title}}\n{{date:dddd}}'));
    when(() => api.tags(any())).thenAnswer((_) async => const []);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
    when(() => api.listFiles(any())).thenAnswer((_) async => const []);
    when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path'))).thenAnswer((inv) async {
      final v = inv.positionalArguments[2] as int;
      return Saved(meta(inv.positionalArguments[1] as String, 'Ideas.md', version: v + 1));
    });
  });

  testWidgets('move to trash, then Undo restores it', (tester) async {
    when(() => api.deleteNote('v1', 'n3', version: 1)).thenAnswer((_) async => const Deleted());
    when(() => api.restoreNote('v1', 'n3')).thenAnswer((_) async => todo);
    await pump(tester, editorVault);
    await noteMenu(tester, 'n3', 'Move to trash');
    verify(() => api.deleteNote('v1', 'n3', version: 1)).called(1);
    expect(find.text('Moved “Todo” to the trash.'), findsOneWidget);
    await tester.tap(find.text('Undo'));
    await tester.pumpAndSettle();
    verify(() => api.restoreNote('v1', 'n3')).called(1);
  });

  testWidgets('trashing the open note flushes it first and closes it', (tester) async {
    when(() => api.deleteNote('v1', 'n1', version: 4)).thenAnswer((_) async => const Deleted());
    await pump(tester, editorVault);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('note-editor')), 'edited');
    await noteMenu(tester, 'n1', 'Move to trash');
    verify(() => api.saveNote('v1', 'n1', 3, 'edited')).called(1);
    verify(() => api.deleteNote('v1', 'n1', version: 4)).called(1);
    expect(find.text('Write your first prompt'), findsOneWidget); // the vault's home: its prompts
    await unmount(tester);
  });

  testWidgets('today’s note is created from the daily template, then opened', (tester) async {
    final now = DateTime.now();
    final path = dailyNotePath(VaultSettings.defaults, now);
    final created = meta('d1', path);
    const vault = VaultSummary(
      id: 'v1',
      name: 'Work',
      role: Role.editor,
      settings: VaultSettings(
        dailyFolder: 'Journal',
        dailyFormat: 'YYYY-MM-DD',
        dailyTemplate: 'Templates/Daily.md',
        templatesFolder: 'Templates',
      ),
    );
    final body = applyTemplate('# {{title}}\n{{date:dddd}}', now: now, title: created.title);
    when(() => api.createNote('v1', path, body: body)).thenAnswer((_) async => note(created, body));
    when(() => api.getNote('v1', 'd1')).thenAnswer((_) async => note(created, body));
    await pump(tester, vault);
    await tester.tap(find.byTooltip('Today’s note'));
    await tester.pumpAndSettle();
    verify(() => api.createNote('v1', path, body: body)).called(1);
    expect(find.text(path), findsOneWidget); // the open note's path header
    await unmount(tester);
  });

  testWidgets('today’s note opens when it exists; nothing is created', (tester) async {
    final path = dailyNotePath(VaultSettings.defaults, DateTime.now());
    final existing = meta('d1', path);
    stubTree([ideas, existing]);
    when(() => api.getNote('v1', 'd1')).thenAnswer((_) async => note(existing, 'hi'));
    await pump(tester, editorVault);
    await tester.tap(find.byTooltip('Today’s note'));
    await tester.pumpAndSettle();
    verifyNever(() => api.createNote(any(), any(), body: any(named: 'body')));
    expect(find.text(path), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('new from template lists the templates folder and applies the template', (tester) async {
    final created = meta('n9', 'Trip.md');
    when(() => api.createNote('v1', 'Trip.md', body: any(named: 'body')))
        .thenAnswer((_) async => note(created, ''));
    when(() => api.getNote('v1', 'n9')).thenAnswer((_) async => note(created, ''));
    await pump(tester, editorVault);
    await tester.tap(find.byKey(const Key('tree-more')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('new-from-template')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('template:t1')), findsOneWidget);
    expect(find.byKey(const ValueKey('template:n1')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('template:t1')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('prompt-field')), 'Trip');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    final body = verify(() => api.createNote('v1', 'Trip.md', body: captureAny(named: 'body'))).captured.single;
    expect(body, startsWith('# Trip\n'));
    await unmount(tester);
  });

  testWidgets('pin is optimistic; a refused pin reverts', (tester) async {
    when(() => api.setPins('v1', ['n3'])).thenAnswer((_) async => ['n3']);
    await pump(tester, editorVault);
    await noteMenu(tester, 'n3', 'Pin');
    expect(find.byKey(const ValueKey('pinned:n3')), findsOneWidget);
    verify(() => api.setPins('v1', ['n3'])).called(1);

    when(() => api.setPins('v1', ['n3', 'n1'])).thenThrow(ApiException(400, 'too_many_pins'));
    await noteMenu(tester, 'n1', 'Pin');
    expect(find.byKey(const ValueKey('pinned:n1')), findsNothing);
    expect(find.textContaining('pinned as many notes'), findsOneWidget);

    when(() => api.setPins('v1', <String>[])).thenAnswer((_) async => []);
    await noteMenu(tester, 'n3', 'Unpin');
    expect(find.byKey(const ValueKey('pinned:n3')), findsNothing);
  });

  testWidgets('pins from /me show first; recent notes follow opening', (tester) async {
    const vault = VaultSummary(id: 'v1', name: 'Work', role: Role.viewer, pins: ['n4', 'gone']);
    when(() => api.getNote('v1', 'n4')).thenAnswer((_) async => note(pub, 'p'));
    final c = await pump(tester, vault);
    expect(find.byKey(const ValueKey('pinned:n4')), findsOneWidget);
    expect(find.byKey(const ValueKey('recent:n3')), findsNothing);
    await tester.tap(find.text('Todo').first);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('recent:n3')), findsOneWidget);
    expect(c.read(settingsProvider).recentIn('v1'), ['n3']);
    await tester.tap(find.byKey(const ValueKey('pinned:n4')));
    await tester.pumpAndSettle();
    // Pinned notes aren't repeated under Recent.
    expect(find.byKey(const ValueKey('recent:n4')), findsNothing);
    expect(c.read(settingsProvider).recentIn('v1'), ['n4', 'n3']);
    await unmount(tester);
  });

  testWidgets('publish copies the link; published notes offer copy link and stop publishing', (tester) async {
    when(() => api.publish('v1', 'n3'))
        .thenAnswer((_) async => const PublishRes(token: 'x', url: 'https://notes.test/p/x'));
    when(() => api.unpublish('v1', 'n4')).thenAnswer((_) async {});
    await pump(tester, editorVault);
    expect(find.byTooltip('Published: anyone with the link can read it'), findsOneWidget);
    await noteMenu(tester, 'n3', 'Publish to the web');
    expect(copied, ['https://notes.test/p/x']);
    await noteMenu(tester, 'n4', 'Copy public link');
    expect(copied.last, endsWith('/p/tok123'));
    await noteMenu(tester, 'n4', 'Stop publishing');
    verify(() => api.unpublish('v1', 'n4')).called(1);
  });

  testWidgets('share sends the public URL when published, else the Markdown', (tester) async {
    await pump(tester, editorVault);
    await noteMenu(tester, 'n4', 'Share…');
    expect(shared.single.$1, endsWith('/p/tok123'));
    expect(shared.single.$2, 'Public');
    await noteMenu(tester, 'n3', 'Share…');
    expect(shared.last, ('todo body', 'Todo'));
  });

  testWidgets('a preview checkbox edits the open note through its autosave', (tester) async {
    await pump(tester, editorVault);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('note-editor')), '# Ideas!\n- [ ] first\n- [x] second');
    await tester.tap(find.byKey(const Key('toggle-preview')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('task-box')).first);
    await tester.pumpAndSettle();
    // Local edits and the tick go out together, saved straight away.
    verify(() => api.saveNote('v1', 'n1', 3, '# Ideas!\n- [x] first\n- [x] second')).called(1);
    await unmount(tester);
  });

  testWidgets('the tasks screen ticks the open note through its pane, others directly', (tester) async {
    when(() => api.tasks('v1')).thenAnswer((_) async => const [
          VaultTask(noteId: 'n1', path: 'Ideas.md', title: 'Ideas', line: 2, text: 'first', done: false),
          VaultTask(noteId: 'n3', path: 'Todo.md', title: 'Todo', line: 1, text: 'buy', done: false),
        ]);
    when(() => api.getNote('v1', 'n3')).thenAnswer((_) async => note(todo, '- [ ] buy'));
    await pump(tester, editorVault);
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('note-editor')), '# Ideas\n- [ ] first\n- [x] second\nmore');
    await tester.tap(find.byTooltip('Library menu'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tasks'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('first'));
    await tester.pumpAndSettle();
    // The typed text autosaved meanwhile (v3 -> v4); the tick builds on it.
    verify(() => api.saveNote('v1', 'n1', 4, '# Ideas\n- [x] first\n- [x] second\nmore')).called(1);
    await tester.tap(find.text('buy'));
    await tester.pumpAndSettle();
    verify(() => api.saveNote('v1', 'n3', 1, '- [x] buy')).called(1);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('# Ideas\n- [x] first\n- [x] second\nmore'), findsOneWidget); // the editor shows it
    await unmount(tester);
  });

  testWidgets('viewer previews have no tappable checkboxes', (tester) async {
    await pump(tester, const VaultSummary(id: 'v1', name: 'Work', role: Role.viewer));
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('task-box')), findsNothing);
    expect(find.byIcon(Icons.check_box), findsOneWidget);
    await unmount(tester);
  });
}
