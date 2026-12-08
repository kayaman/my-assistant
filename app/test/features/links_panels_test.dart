import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/links/backlinks_panel.dart';
import 'package:notes_app/features/links/tags_panel.dart';

import 'helpers.dart';

void main() {
  late MockApi api;
  setUp(() => api = MockApi());

  group('BacklinksPanel', () {
    testWidgets('lists backlinks; tap opens', (tester) async {
      when(() => api.backlinks('v1', 'n1')).thenAnswer((_) async => [meta('a', title: 'Alpha', path: 'x/Alpha.md')]);
      String? opened;
      await pumpScreen(tester, api, BacklinksPanel(vault: viewerVault, noteId: 'n1', onOpen: (id) => opened = id));
      await tester.pumpAndSettle();
      expect(find.text('Alpha'), findsOneWidget);
      expect(find.text('x/Alpha.md'), findsOneWidget);
      await tester.tap(find.text('Alpha'));
      expect(opened, 'a');
    });

    testWidgets('empty state', (tester) async {
      when(() => api.backlinks('v1', 'n1')).thenAnswer((_) async => []);
      await pumpScreen(tester, api, BacklinksPanel(vault: viewerVault, noteId: 'n1', onOpen: (_) {}));
      await tester.pumpAndSettle();
      expect(find.text('No backlinks'), findsOneWidget);
    });

    testWidgets('reloads when noteId changes', (tester) async {
      when(() => api.backlinks('v1', 'n1')).thenAnswer((_) async => [meta('a', title: 'Alpha')]);
      when(() => api.backlinks('v1', 'n2')).thenAnswer((_) async => [meta('b', title: 'Beta')]);
      var noteId = 'n1';
      late StateSetter set;
      await pumpScreen(
        tester,
        api,
        StatefulBuilder(builder: (context, s) {
          set = s;
          return BacklinksPanel(vault: viewerVault, noteId: noteId, onOpen: (_) {});
        }),
      );
      await tester.pumpAndSettle();
      expect(find.text('Alpha'), findsOneWidget);

      set(() => noteId = 'n2');
      await tester.pumpAndSettle();
      verify(() => api.backlinks('v1', 'n2')).called(1);
      expect(find.text('Beta'), findsOneWidget);
      expect(find.text('Alpha'), findsNothing);
    });
  });

  group('TagsPanel', () {
    test('sortTags: count desc, then name', () {
      final s = sortTags(const [TagCount('b', 2), TagCount('a', 2), TagCount('z', 9), TagCount('c', 1)]);
      expect([for (final t in s) t.tag], ['z', 'a', 'b', 'c']);
    });

    testWidgets('renders sorted chips with counts; tap calls onTag', (tester) async {
      when(() => api.tags('v1')).thenAnswer(
        (_) async => const [TagCount('work', 3), TagCount('idea', 7), TagCount('art', 3)],
      );
      String? tagged;
      await pumpScreen(tester, api, TagsPanel(vault: viewerVault, onTag: (t) => tagged = t));
      await tester.pumpAndSettle();
      final labels = tester
          .widgetList<ActionChip>(find.byType(ActionChip))
          .map((c) => (c.label as Text).data)
          .toList();
      expect(labels, ['#idea  7', '#art  3', '#work  3']);
      await tester.tap(find.text('#art  3'));
      expect(tagged, 'art');
    });

    testWidgets('empty state', (tester) async {
      when(() => api.tags('v1')).thenAnswer((_) async => const []);
      await pumpScreen(tester, api, TagsPanel(vault: viewerVault, onTag: (_) {}));
      await tester.pumpAndSettle();
      expect(find.text('No tags'), findsOneWidget);
    });
  });
}
