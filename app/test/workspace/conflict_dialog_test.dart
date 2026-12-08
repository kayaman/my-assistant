import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/conflict_dialog.dart';

const server = Note(
  id: 'n1',
  path: 'a.md',
  title: 'a',
  tags: [],
  version: 7,
  updatedAt: '',
  updatedBy: 'other',
  body: 'their text',
);

Future<ConflictAction? Function()> open(WidgetTester tester) async {
  ConflictAction? result;
  var closed = false;
  await tester.pumpWidget(MaterialApp(
    home: Builder(
      builder: (context) => TextButton(
        onPressed: () async {
          result = await showConflictDialog(context, local: 'my text', server: server);
          closed = true;
        },
        child: const Text('open'),
      ),
    ),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  return () {
    expect(closed, isTrue, reason: 'dialog should be closed');
    return result;
  };
}

void main() {
  testWidgets('Keep mine pops keepMine', (tester) async {
    final result = await open(tester);
    expect(find.textContaining('v7'), findsOneWidget);
    await tester.tap(find.text('Keep mine'));
    await tester.pumpAndSettle();
    expect(result(), ConflictAction.keepMine);
  });

  testWidgets('Take theirs pops takeTheirs', (tester) async {
    final result = await open(tester);
    await tester.tap(find.text('Take theirs'));
    await tester.pumpAndSettle();
    expect(result(), ConflictAction.takeTheirs);
  });

  testWidgets('Compare shows both texts without closing', (tester) async {
    await open(tester);
    expect(find.text('my text'), findsNothing);
    await tester.tap(find.text('Compare'));
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('conflict-mine')), matching: find.text('my text')),
        findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('conflict-theirs')), matching: find.text('their text')),
        findsOneWidget);
    expect(find.text('Saved version 7'), findsOneWidget);
    await tester.tap(find.text('Hide comparison'));
    await tester.pumpAndSettle();
    expect(find.text('my text'), findsNothing);
  });
}
