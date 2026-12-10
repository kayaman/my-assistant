import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/search/search_screen.dart';

import 'helpers.dart';

SearchHit hit(String id, {String snippet = '', List<(int, int)> highlights = const []}) =>
    SearchHit(note: meta(id, title: 'Title $id', path: 'dir/$id.md'), snippet: snippet, highlights: highlights, score: 1);

void main() {
  late MockApi api;
  setUp(() => api = MockApi());

  group('highlightSegments', () {
    test('splits into plain and hit runs', () {
      expect(highlightSegments('hello world', [(0, 5)]), [
        (text: 'hello', hit: true),
        (text: ' world', hit: false),
      ]);
    });

    test('clamps out-of-range, drops reversed/empty, merges overlaps, sorts', () {
      final s = highlightSegments('abcdefghij', [(8, 1000), (-5, 2), (6, 4), (1, 3), (3, 3), (5, 7), (6, 8)]);
      expect(s, [
        (text: 'abc', hit: true),
        (text: 'de', hit: false),
        (text: 'fghij', hit: true),
      ]);
    });

    test('empty text and ranges entirely outside', () {
      expect(highlightSegments('', [(0, 4)]), isEmpty);
      expect(highlightSegments('abc', [(10, 20), (-9, -1)]), [(text: 'abc', hit: false)]);
    });
  });

  testWidgets('debounces 250 ms and only sends the settled query', (tester) async {
    when(() => api.search(any(), any(), limit: any(named: 'limit'))).thenAnswer((_) async => []);
    await pumpScreen(tester, api, SearchScreen(vault: viewerVault, onOpen: (_) {}));

    await tester.enterText(find.byKey(const Key('search-field')), 'a');
    await tester.pump(const Duration(milliseconds: 100));
    await tester.enterText(find.byKey(const Key('search-field')), 'ab');
    await tester.pump(const Duration(milliseconds: 249));
    verifyNever(() => api.search(any(), any(), limit: any(named: 'limit')));

    await tester.pump(const Duration(milliseconds: 1));
    verify(() => api.search('v1', 'ab', limit: any(named: 'limit'))).called(1);
    verifyNever(() => api.search('v1', 'a', limit: any(named: 'limit')));
    await tester.pumpAndSettle();
    expect(find.text('No matching notes.'), findsOneWidget);
  });

  testWidgets('blank or whitespace queries never call the API', (tester) async {
    await pumpScreen(tester, api, SearchScreen(vault: viewerVault, onOpen: (_) {}));
    await tester.enterText(find.byKey(const Key('search-field')), '   ');
    await tester.pump(const Duration(seconds: 1));
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pump(const Duration(seconds: 1));
    verifyNever(() => api.search(any(), any(), limit: any(named: 'limit')));
    expect(find.textContaining('Results can lag'), findsOneWidget);
  });

  testWidgets('a stale response arriving last is ignored', (tester) async {
    final first = Completer<List<SearchHit>>();
    final second = Completer<List<SearchHit>>();
    when(() => api.search('v1', 'one', limit: any(named: 'limit'))).thenAnswer((_) => first.future);
    when(() => api.search('v1', 'two', limit: any(named: 'limit'))).thenAnswer((_) => second.future);
    await pumpScreen(tester, api, SearchScreen(vault: viewerVault, onOpen: (_) {}));

    await tester.enterText(find.byKey(const Key('search-field')), 'one');
    await tester.pump(searchDebounce);
    await tester.enterText(find.byKey(const Key('search-field')), 'two');
    await tester.pump(searchDebounce);

    second.complete([hit('n2')]);
    await tester.pump();
    first.complete([hit('n1')]);
    await tester.pump();

    expect(find.text('Title n2'), findsOneWidget);
    expect(find.text('Title n1'), findsNothing);
  });

  testWidgets('renders title, path and highlighted snippet spans', (tester) async {
    when(() => api.search(any(), any(), limit: any(named: 'limit'))).thenAnswer((_) async => [
          hit('n1', snippet: 'the quick brown fox', highlights: [(4, 9), (16, 99), (-3, -1)]),
        ]);
    await pumpScreen(tester, api, SearchScreen(vault: viewerVault, onOpen: (_) {}));
    await tester.enterText(find.byKey(const Key('search-field')), 'quick');
    await tester.pump(searchDebounce);
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.text('Title n1'), findsOneWidget);
    expect(find.text('dir/n1.md'), findsOneWidget);
    final rich = tester.widget<RichText>(
      find.descendant(of: find.byKey(const ValueKey('snippet-n1')), matching: find.byType(RichText)),
    );
    final spans = (rich.text as TextSpan).children!.cast<TextSpan>();
    expect([for (final s in spans) s.text], ['the ', 'quick', ' brown ', 'fox']);
    expect([for (final s in spans) s.style?.fontWeight == FontWeight.bold], [false, true, false, true]);
  });

  testWidgets('error state offers retry', (tester) async {
    var calls = 0;
    when(() => api.search(any(), any(), limit: any(named: 'limit'))).thenAnswer((_) async {
      if (calls++ == 0) throw ApiException(500, 'boom');
      return [hit('n1')];
    });
    await pumpScreen(tester, api, SearchScreen(vault: viewerVault, onOpen: (_) {}));
    await tester.enterText(find.byKey(const Key('search-field')), 'x');
    await tester.pump(searchDebounce);
    await tester.pump();
    expect(find.textContaining('Couldn’t search'), findsOneWidget);

    await tester.tap(find.text('Try again'));
    await tester.pump();
    expect(find.text('Title n1'), findsOneWidget);
  });

  testWidgets('tapping a hit calls onOpen and pops', (tester) async {
    when(() => api.search(any(), any(), limit: any(named: 'limit'))).thenAnswer((_) async => [hit('n7')]);
    String? opened;
    await pumpScreen(tester, api, SearchScreen(vault: viewerVault, onOpen: (id) => opened = id), pushed: true);
    await tester.enterText(find.byKey(const Key('search-field')), 'x');
    await tester.pump(searchDebounce);
    await tester.pump();
    await tester.tap(find.text('Title n7'));
    await tester.pumpAndSettle();
    expect(opened, 'n7');
    expect(find.text('launch'), findsOneWidget);
    expect(find.byType(SearchScreen), findsNothing);
  });
}
