import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_preview.dart';

class MockApi extends Mock implements NotesApi {}

const vault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

void main() {
  late MockApi api;
  setUp(() {
    api = MockApi();
    when(() => api.listFiles('v1')).thenAnswer((_) async => const []);
  });

  Future<List<(int, String, bool)>> pump(WidgetTester tester, String body, {bool interactive = true}) async {
    final toggled = <(int, String, bool)>[];
    await tester.pumpWidget(ProviderScope(
      overrides: [apiProvider.overrideWithValue(api)],
      retry: (_, _) => null,
      child: MaterialApp(
        home: Scaffold(
          body: NotePreview(
            vault: vault,
            body: body,
            isResolved: (_) => true,
            onWikilink: (_) {},
            onToggleTask: interactive ? (line, text, done) => toggled.add((line, text, done)) : null,
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    return toggled;
  }

  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }

  testWidgets('each checkbox toggles its own source line, reporting the state it shows', (tester) async {
    final toggled = await pump(tester, '# T\n\n- [ ] one\n- [x] two\n\n```\n- [ ] code\n```\n\n- [ ] three');
    final boxes = find.byKey(const ValueKey('task-box'));
    expect(boxes, findsNWidgets(3));
    await tester.tap(boxes.at(0));
    await tester.tap(boxes.at(1));
    await tester.tap(boxes.at(2));
    expect(toggled, [(3, 'one', false), (4, 'two', true), (10, 'three', false)]);
    await unmount(tester);
  });

  testWidgets('read-only previews show plain, untappable boxes', (tester) async {
    await pump(tester, '- [ ] one', interactive: false);
    expect(find.byKey(const ValueKey('task-box')), findsNothing);
    expect(find.byIcon(Icons.check_box_outline_blank), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('when rendered boxes and source tasks disagree, nothing is tappable', (tester) async {
    // A task in a blockquote renders a box but is not a task line in the source.
    await pump(tester, '> - [ ] quoted\n\n- [ ] real');
    expect(find.byKey(const ValueKey('task-box')), findsNothing);
    await unmount(tester);
  });
}
