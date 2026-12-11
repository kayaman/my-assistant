import 'dart:convert';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/download/file_saver.dart';
import 'package:notes_app/features/skills/skill_library.dart';

import 'helpers.dart';

Note note(String id, String path, String body) =>
    Note(id: id, path: path, title: id, tags: const [], version: 1, updatedAt: '', updatedBy: '', body: body);

const pdf = '---\nname: pdf-forms\ndescription: Fills in PDF forms.\n---\nSteps.';

class _Saver implements FileSaver {
  final saved = <String, Uint8List>{};
  @override
  Future<SaveResult> save(String name, Uint8List bytes, {required String mimeType}) async {
    saved[name] = bytes;
    return SaveResult.saved;
  }
}

void main() {
  late MockApi api;
  setUpAll(registerFallbacks);
  setUp(() => api = MockApi());

  test('loadSkillRows: one row per Skills/<dir>/SKILL.md, with its file count', () async {
    final rows = await loadSkillRows(
      [
        meta('p', path: 'Skills/pdf/SKILL.md'),
        meta('r', path: 'Skills/pdf/ref.md'),
        meta('d', path: 'Skills/pdf/deep/SKILL.md'),
        meta('n', path: 'Skills/new/SKILL.md'),
        meta('a', path: 'Prompts/A.md'),
      ],
      const [TreeFile(id: 'f', name: 'logo.png', folder: 'Skills/pdf', size: 1, contentType: 'image/png')],
      local: (id) async => id == 'p' ? pdf : null,
    );
    expect([for (final r in rows) (r.id, r.name, r.files, r.problems.length, r.loaded)], [
      ('n', 'new', 0, 0, false),
      ('p', 'pdf-forms', 3, 0, true),
    ]);
  });

  final notes = [
    meta('p', path: 'Skills/pdf/SKILL.md'),
    meta('r', path: 'Skills/pdf/ref.md'),
    meta('b', path: 'Skills/broken/SKILL.md'),
  ];
  const bodies = {'p': pdf, 'r': 'Ref.', 'b': 'No frontmatter.'};

  Future<List<String>> pump(WidgetTester tester, VaultSummary vault, List<NoteMeta> notes,
      {List<String>? actions, List<Override> overrides = const []}) async {
    final opened = <String>[];
    when(() => api.tree('v1')).thenAnswer(
      (_) async => Tree(
        folders: const [],
        notes: notes,
        files: const [TreeFile(id: 'f1', name: 'logo.png', folder: 'Skills/pdf', size: 2, contentType: 'image/png')],
        filesListed: true,
      ),
    );
    when(() => api.notesBatch('v1', any())).thenAnswer((inv) async {
      final ids = inv.positionalArguments[1] as List<String>;
      return NotesBatchRes(
        notes: [
          for (final n in notes)
            if (ids.contains(n.id)) note(n.id, n.path, bodies[n.id]!),
        ],
        missing: const [],
        deferred: const [],
      );
    });
    await pumpScreen(
      tester,
      api,
      SkillLibrary(vault: vault, onOpen: opened.add, onNewSkill: () => actions?.add('new')),
      overrides: overrides,
    );
    await tester.pumpAndSettle();
    return opened;
  }

  testWidgets('lists skills with description and file count; a tap opens one', (tester) async {
    final opened = await pump(tester, ownerVault, notes);
    expect(find.text('Skills'), findsOneWidget);
    expect(find.text('pdf-forms'), findsOneWidget);
    expect(find.text('pdf'), findsOneWidget); // the folder, beside a name that differs
    expect(find.text('Fills in PDF forms.'), findsOneWidget);
    expect(find.text('2 files'), findsOneWidget);
    expect(find.textContaining('2 skills in Work.'), findsOneWidget);
    await tester.tap(find.text('pdf-forms'));
    expect(opened, ['p']);
  });

  testWidgets('a skill Claude would refuse gets a warning chip saying why', (tester) async {
    await pump(tester, ownerVault, notes);
    expect(find.byKey(const Key('skill-warning')), findsOneWidget);
    expect(find.text('Needs fixing'), findsOneWidget);
    final tip = tester.widget<Tooltip>(find.ancestor(of: find.byKey(const Key('skill-warning')), matching: find.byType(Tooltip)));
    expect(tip.message, 'No name in the frontmatter. No description in the frontmatter.');
  });

  testWidgets('filters by name and description', (tester) async {
    await pump(tester, ownerVault, notes);
    await tester.enterText(find.byKey(const Key('skill-filter')), 'pdf');
    await tester.pump();
    expect(find.text('broken'), findsNothing);
    await tester.enterText(find.byKey(const Key('skill-filter')), 'zzz');
    await tester.pump();
    expect(find.text('No skill matches “zzz”.'), findsOneWidget);
  });

  testWidgets('New skill for editors, in the header', (tester) async {
    final actions = <String>[];
    await pump(tester, ownerVault, notes, actions: actions);
    await tester.tap(find.byKey(const Key('library-new-skill')));
    expect(actions, ['new']);
  });

  testWidgets('none yet: an editor is invited to make one', (tester) async {
    final actions = <String>[];
    await pump(tester, ownerVault, const [], actions: actions);
    expect(find.text('Make your first skill'), findsOneWidget);
    await tester.tap(find.byKey(const Key('new-skill-empty')));
    expect(actions, ['new']);
  });

  testWidgets('none yet: a viewer is told so, with no create button', (tester) async {
    await pump(tester, viewerVault, const []);
    expect(find.text('No skills here yet'), findsOneWidget);
    expect(find.byKey(const Key('new-skill-empty')), findsNothing);
  });

  testWidgets('Download for Claude saves <dir>.zip: <dir>/SKILL.md plus its files', (tester) async {
    final saver = _Saver();
    when(() => api.getNote('v1', any())).thenAnswer((inv) async {
      final id = inv.positionalArguments[1] as String;
      final n = notes.firstWhere((m) => m.id == id);
      return note(id, n.path, bodies[id]!);
    });
    when(() => api.fileUrl('v1', 'f1')).thenAnswer((_) async => Uri.parse('https://files.example/f1'));
    await pump(tester, ownerVault, notes, overrides: [
      fileSaverProvider.overrideWithValue(saver),
      fetchBytesProvider.overrideWithValue((uri) async => Uint8List.fromList([1, 2])),
    ]);
    await tester.tap(find.byTooltip('Download for Claude (.zip)').last);
    await tester.pumpAndSettle();
    final zip = saver.saved['pdf.zip'];
    expect(zip, isNotNull);
    final files = {for (final f in ZipDecoder().decodeBytes(zip!).files) f.name: f.content};
    expect(files.keys, ['pdf/SKILL.md', 'pdf/logo.png', 'pdf/ref.md']);
    expect(utf8.decode(files['pdf/SKILL.md']!), pdf);
    expect(utf8.decode(files['pdf/ref.md']!), 'Ref.');
    expect(files['pdf/logo.png'], [1, 2]);
    expect(find.text('Saved pdf.zip'), findsOneWidget);
  });
}
