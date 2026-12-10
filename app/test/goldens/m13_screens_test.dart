// M13 screenshots of the trail workspace at the spec's widths, light and dark, with the
// bundled fonts loaded (otherwise text renders as boxes). Not a regression gate: it only runs
// with `flutter test --update-goldens test/goldens/m13_screens_test.dart`, which writes the
// PNGs to test/goldens/m13/ for a person to look at.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/trail.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/theme/app_theme.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const vault = VaultSummary(id: 'v1', name: 'Field notes', role: Role.editor, pins: ['n1']);

NoteMeta meta(String id, String path, {List<String> tags = const []}) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: tags,
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );

final notes = [
  meta('n1', 'Reading list.md', tags: ['books']),
  meta('n2', 'Architecture/Architecture.md'),
  meta('n3', 'Architecture/Buildings.md'),
  meta('n4', 'Architecture/Brutalism.md'),
  meta('n5', 'Journal/2026-12-10.md'),
  meta('n6', 'Recipes/Bread.md'),
];

const bodies = {
  'n1': 'Books and essays to read this winter.\n\n'
      '- [ ] *A Pattern Language*, see [[Architecture]]\n'
      '- [x] *The Timeless Way of Building*\n'
      '- [ ] Essays on [[Brutalism]]\n\n'
      '## Notes\nStart with the short ones. Keep a quote from each.',
  'n2': 'How places shape what we do in them.\n\n'
      '## Ideas\nA room with light on two sides. Paths that are also places. '
      'See [[Buildings]] for the ones I visited.\n\n'
      '> Every building is a theory about how to live.\n',
  'n3': 'Buildings I want to see, and what I noticed in the ones I did.\n\n'
      '## Visited\n- Barbican, London: the conservatory at noon\n- Kunsthal, Rotterdam\n\n'
      '## Next\n- Sesc Pompéia, São Paulo\n- La Tourette\n\n'
      'More in [[Brutalism]].',
  'n4': 'Raw concrete, honest structure.',
  'n5': 'Walked to the market.',
  'n6': 'Flour, water, salt, time.',
};

Future<void> _font(String family, List<String> files) async {
  final loader = FontLoader(family);
  for (final f in files) {
    loader.addFont(Future.value(ByteData.sublistView(File(f).readAsBytesSync())));
  }
  await loader.load();
}

Future<void> loadFonts() async {
  await _font('Figtree', ['assets/fonts/Figtree.ttf', 'assets/fonts/Figtree-Italic.ttf']);
  await _font('Bricolage Grotesque', ['assets/fonts/BricolageGrotesque.ttf']);
  final flutterRoot = Platform.environment['FLUTTER_ROOT'] ?? '/home/kayaman/flutter';
  await _font('MaterialIcons', ['$flutterRoot/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf']);
}

void main() {
  setUpAll(loadFonts);

  late MockApi api;
  setUp(() {
    api = MockApi();
    when(() => api.tree('v1')).thenAnswer((_) async => Tree(folders: const ['Architecture', 'Journal', 'Recipes'], notes: notes));
    for (final n in notes) {
      when(() => api.getNote('v1', n.id)).thenAnswer((_) async => Note(
            id: n.id,
            path: n.path,
            title: n.title,
            tags: n.tags,
            version: 1,
            updatedAt: '',
            updatedBy: '',
            body: bodies[n.id]!,
          ));
    }
    when(() => api.backlinks('v1', any())).thenAnswer((_) async => [notes[0], notes[1]]);
    when(() => api.tags('v1')).thenAnswer((_) async => const [TagCount('books', 3), TagCount('travel', 2)]);
  });

  Future<void> shoot(WidgetTester tester, String name, Size size, Brightness b, Trail trail,
      {bool readFirst = false}) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final container = ProviderContainer(
      overrides: [apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(size.width >= 1200)],
      retry: (_, _) => null,
    );
    addTearDown(container.dispose);
    container.read(trailProvider('v1').notifier).set(trail);
    if (readFirst && trail.activeId != null) container.read(readModeProvider.notifier).set(trail.activeId!, true);
    const accent = Color(0xFF2545D3);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: buildTheme(accent, Brightness.light),
        darkTheme: buildTheme(accent, Brightness.dark, darkAccent: const Color(0xFF8FA5FF)),
        themeMode: b == Brightness.dark ? ThemeMode.dark : ThemeMode.light,
        home: const WorkspaceScreen(vault: vault),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    await expectLater(find.byType(WorkspaceScreen), matchesGoldenFile('m13/$name.png'));
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }

  final skip = !autoUpdateGoldenFiles;
  for (final b in Brightness.values) {
    final mode = b.name;
    testWidgets('desktop $mode', (tester) async {
      await shoot(tester, 'desktop-$mode', const Size(1440, 900), b, Trail(const ['n1', 'n2', 'n3'], 2, 1));
    }, skip: skip);
    testWidgets('tablet $mode', (tester) async {
      await shoot(tester, 'tablet-$mode', const Size(820, 1180), b, Trail(const ['n1', 'n2'], 1, 0), readFirst: true);
    }, skip: skip);
    testWidgets('phone $mode', (tester) async {
      await shoot(tester, 'phone-$mode', const Size(390, 844), b, Trail(const ['n1', 'n2', 'n3'], 2, 1), readFirst: true);
    }, skip: skip);
    testWidgets('phone tree $mode', (tester) async {
      await shoot(tester, 'phone-tree-$mode', const Size(390, 844), b, Trail.empty);
    }, skip: skip);
    testWidgets('desktop empty $mode', (tester) async {
      await shoot(tester, 'desktop-empty-$mode', const Size(1440, 900), b, Trail.empty);
    }, skip: skip);
  }
}
