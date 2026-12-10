// M13 link peek (long-press) and hover preview (desktop mouse) on wikilink chips.

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/note_preview.dart';
import 'package:notes_app/workspace/peek_sheet.dart';

late List<String> calls;

Future<void> pumpChip(
  WidgetTester tester, {
  String raw = 'Plan',
  bool resolved = true,
  int? column = 3,
  Future<String> Function()? excerpt,
  bool withReplace = true,
  bool withCreate = true,
}) async {
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      body: Center(
        child: WikilinkChip(
          raw: raw,
          resolved: resolved,
          onTap: () => calls.add('follow'),
          onReplace: withReplace ? () => calls.add('replace') : null,
          onCreate: withCreate ? () => calls.add('create') : null,
          column: column,
          excerpt: excerpt ?? () async => 'The plan body, in short.',
        ),
      ),
    ),
  ));
  await tester.pump();
}

Finder get chip => find.byKey(const ValueKey('wikilink:Plan'));

void main() {
  setUp(() => calls = []);

  group('peek sheet (long-press)', () {
    testWidgets('title, excerpt, Open as N follows, Close closes', (tester) async {
      await pumpChip(tester);
      await tester.longPress(chip);
      await tester.pumpAndSettle();
      expect(find.byType(BottomSheet), findsOneWidget);
      expect(find.text('Plan'), findsNWidgets(2)); // the chip and the sheet's title
      expect(find.text('The plan body, in short.'), findsOneWidget);
      await tester.tap(find.text('Open as 3'));
      await tester.pumpAndSettle();
      expect(calls, ['follow']);
      expect(find.byType(BottomSheet), findsNothing);

      await tester.longPress(chip);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      expect(calls, ['follow']);
      expect(find.byType(BottomSheet), findsNothing);
    });

    testWidgets('without a column number the button says Open', (tester) async {
      await pumpChip(tester, column: null);
      await tester.longPress(chip);
      await tester.pumpAndSettle();
      expect(find.text('Open'), findsOneWidget);
    });

    testWidgets('a missing note offers Create it', (tester) async {
      await pumpChip(tester, resolved: false);
      await tester.longPress(chip);
      await tester.pumpAndSettle();
      expect(find.text('No note called Plan yet.'), findsOneWidget);
      await tester.tap(find.text('Create it'));
      await tester.pumpAndSettle();
      expect(calls, ['create']);
    });

    testWidgets('an empty note and a failed read say so, without raw errors', (tester) async {
      await pumpChip(tester, excerpt: () async => '');
      await tester.longPress(chip);
      await tester.pumpAndSettle();
      expect(find.text('This note is empty.'), findsOneWidget);
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();

      await pumpChip(tester, excerpt: () => Future.error(StateError('Bad state: boom')));
      await tester.longPress(chip);
      await tester.pumpAndSettle();
      expect(find.textContaining('Couldn’t load the preview.'), findsOneWidget);
      expect(find.textContaining('Bad state'), findsNothing);
    });
  });

  group('hover preview (mouse)', () {
    Future<TestGesture> hover(WidgetTester tester) async {
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: Offset.zero);
      addTearDown(mouse.removePointer);
      await mouse.moveTo(tester.getCenter(chip));
      await tester.pump();
      return mouse;
    }

    testWidgets('after 350 ms a card shows the excerpt and the hint; moving away closes it', (tester) async {
      await pumpChip(tester);
      final mouse = await hover(tester);
      await tester.pump(const Duration(milliseconds: 200));
      expect(find.byKey(const Key('link-preview')), findsNothing);
      await tester.pump(const Duration(milliseconds: 200));
      await tester.pump();
      expect(find.byKey(const Key('link-preview')), findsOneWidget);
      expect(find.text('The plan body, in short.'), findsOneWidget);
      expect(find.text('Click to open as column 3. Shift-click to replace this one.'), findsOneWidget);
      await mouse.moveTo(Offset.zero);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('link-preview')), findsNothing);
    });

    testWidgets('Esc closes it', (tester) async {
      await pumpChip(tester);
      await hover(tester);
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump();
      expect(find.byKey(const Key('link-preview')), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pump();
      expect(find.byKey(const Key('link-preview')), findsNothing);
    });

    testWidgets('a missing note: No note called X yet. Click to create it.', (tester) async {
      await pumpChip(tester, resolved: false);
      await hover(tester);
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump();
      expect(find.text('No note called Plan yet. Click to create it.'), findsOneWidget);
    });

    testWidgets('leaving before 350 ms shows nothing', (tester) async {
      await pumpChip(tester);
      final mouse = await hover(tester);
      await tester.pump(const Duration(milliseconds: 100));
      await mouse.moveTo(Offset.zero);
      await tester.pump(const Duration(milliseconds: 500));
      expect(find.byKey(const Key('link-preview')), findsNothing);
    });
  });

  testWidgets('shift-click replaces, a plain click follows', (tester) async {
    await pumpChip(tester);
    await tester.tap(chip);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.tap(chip);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    expect(calls, ['follow', 'replace']);
  });

  testWidgets('no excerpt loader: no peek (as before M13)', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(body: Center(child: WikilinkChip(raw: 'Plan', resolved: true, onTap: () {}))),
    ));
    await tester.longPress(chip);
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsNothing);
  });

  testWidgets('NotePreview passes peek through to its chips', (tester) async {
    await tester.pumpWidget(ProviderScope(
      child: MaterialApp(
        home: Scaffold(
          body: NotePreview(
            vault: const VaultSummary(id: 'v1', name: 'Work', role: Role.editor),
            body: 'See [[Plan]].',
            isResolved: (_) => true,
            onWikilink: (raw) => calls.add('follow:$raw'),
            peek: (raw) async => 'Excerpt of $raw',
            nextColumn: 2,
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.longPress(chip);
    await tester.pumpAndSettle();
    expect(find.text('Excerpt of Plan'), findsOneWidget);
    await tester.tap(find.text('Open as 2'));
    await tester.pumpAndSettle();
    expect(calls, ['follow:Plan']);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  });

  test('peekExcerpt reads the note and cuts it', () async {
    final note = Future.value(const Note(
      id: 'n',
      path: 'n.md',
      title: 'n',
      tags: [],
      version: 1,
      updatedAt: '',
      updatedBy: '',
      body: '# Head\nSome **text**.',
    ));
    expect(await peekExcerpt(note), 'Head. Some text.');
  });
}
