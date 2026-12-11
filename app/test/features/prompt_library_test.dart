import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/prompts.dart';
import 'package:notes_app/features/prompts/prompt_library.dart';

import 'helpers.dart';

Note note(String id, String path, String body) =>
    Note(id: id, path: path, title: id, tags: const [], version: 1, updatedAt: '', updatedBy: '', body: body);

void main() {
  late MockApi api;
  setUpAll(registerFallbacks);
  setUp(() => api = MockApi());

  group('loadPromptRows', () {
    test('reads this device first, fetches only what is missing, in path order', () async {
      final asked = <List<String>>[];
      final rows = await loadPromptRows(
        [meta('b', path: 'Prompts/B.md'), meta('x', path: 'Journal/x.md'), meta('a', path: 'Prompts/A.md')],
        local: (id) async => id == 'a' ? 'Do {{thing}}' : null,
        fetch: (ids) async {
          asked.add(ids);
          return NotesBatchRes(notes: [note('b', 'Prompts/B.md', 'Write {{to}}')], missing: const [], deferred: const []);
        },
      );
      expect([for (final r in rows) r.id], ['a', 'b']);
      expect(rows.first.args, ['thing']);
      expect(rows.last.args, ['to']);
      expect(asked, [
        ['b'],
      ]);
    });

    test('without a way to fetch, or with no progress, rows are title-only', () async {
      final rows = await loadPromptRows(
        [meta('a', path: 'Prompts/A.md')],
        local: (_) async => null,
        fetch: (ids) async => NotesBatchRes(notes: const [], missing: const [], deferred: ids),
      );
      expect(rows.single.loaded, isFalse);
      expect(rows.single.title, 'A');
    });
  });

  Future<List<String>> pump(WidgetTester tester, VaultSummary vault, List<NoteMeta> notes,
      {Map<String, String> bodies = const {}, List<String>? actions, bool newButton = true}) async {
    final opened = <String>[];
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(folders: const [], notes: notes));
    when(() => api.notesBatch('v1', any())).thenAnswer((inv) async {
      final ids = inv.positionalArguments[1] as List<String>;
      return NotesBatchRes(
        notes: [
          for (final n in notes)
            if (ids.contains(n.id) && bodies.containsKey(n.id)) note(n.id, n.path, bodies[n.id]!),
        ],
        missing: const [],
        deferred: const [],
      );
    });
    await pumpScreen(
      tester,
      api,
      PromptLibrary(
        vault: vault,
        onOpen: opened.add,
        onNewPrompt: () => actions?.add('new'),
        onGoToNote: () => actions?.add('go'),
        newButton: newButton,
      ),
    );
    await tester.pumpAndSettle();
    return opened;
  }

  testWidgets('lists prompts with description, fields and file count; a tap opens one', (tester) async {
    final opened = await pump(
      tester,
      ownerVault,
      [meta('c', path: 'Prompts/Jobs/Cover letter.md'), meta('s', path: 'Prompts/Summarise.md'), meta('n', path: 'n.md')],
      bodies: {
        'c': 'Write to {{company}} as {{role}}.\n![[cv.pdf]] ![[style.md]]',
        's': 'Summarise {{topic}}.',
      },
    );
    expect(find.text('Prompts'), findsOneWidget);
    expect(find.text('Cover letter'), findsOneWidget);
    expect(find.text('Jobs'), findsOneWidget);
    expect(find.text('Write to {{company}} as {{role}}.'), findsOneWidget);
    expect(find.text('company'), findsOneWidget);
    expect(find.text('role'), findsOneWidget);
    expect(find.text('2 files'), findsOneWidget);
    expect(find.text('Summarise'), findsOneWidget);
    expect(find.text('2 prompts in Work'), findsOneWidget);
    await tester.tap(find.text('Cover letter'));
    expect(opened, ['c']);
  });

  testWidgets('filters as you type', (tester) async {
    await pump(
      tester,
      ownerVault,
      [meta('c', path: 'Prompts/Cover letter.md'), meta('s', path: 'Prompts/Summarise.md')],
      bodies: {'c': 'Write to {{company}}', 's': 'Summarise {{topic}}'},
    );
    await tester.enterText(find.byKey(const Key('prompt-filter')), 'topic');
    await tester.pump();
    expect(find.text('Cover letter'), findsNothing);
    expect(find.text('Summarise'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('prompt-filter')), 'zzz');
    await tester.pump();
    expect(find.text('No prompt matches “zzz”.'), findsOneWidget);
  });

  testWidgets('an empty library invites an editor to write the first prompt', (tester) async {
    final actions = <String>[];
    await pump(tester, editorVault, [meta('n', path: 'n.md')], actions: actions);
    expect(find.text('Write your first prompt'), findsOneWidget);
    expect(find.text('1 note in this library.'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'New prompt'));
    await tester.tap(find.widgetWithText(OutlinedButton, 'Go to a note'));
    expect(actions, ['new', 'go']);
  });

  testWidgets('on phones the floating button is the one New prompt: none in the header', (tester) async {
    await pump(tester, ownerVault, [meta('s', path: 'Prompts/S.md')], newButton: false);
    expect(find.byKey(const Key('library-new-prompt')), findsNothing);
  });

  testWidgets('a viewer sees no create button', (tester) async {
    await pump(tester, viewerVault, const []);
    expect(find.text('No prompts here yet'), findsOneWidget);
    expect(find.text('New prompt'), findsNothing);
  });

  testWidgets('says Claude sees only the first $maxPrompts', (tester) async {
    await pump(tester, ownerVault, [
      for (var i = 0; i <= maxPrompts; i++) meta('p$i', path: 'Prompts/P$i.md'),
    ]);
    expect(find.textContaining('Claude sees the first $maxPrompts.'), findsOneWidget);
  });
}
