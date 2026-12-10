import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/command_sheet.dart';
import 'package:notes_app/workspace/commands.dart';

NoteMeta n(String id, String path) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll('.md', ''),
      tags: const [],
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );

final notes = [n('a', 'Architecture.md'), n('b', 'Reading list.md'), n('c', 'Buildings.md')];

late List<String> ran;
late List<String> opened;

CommandCtx ctx() => CommandCtx(
      role: Role.editor,
      noteId: 'a',
      rename: () => ran.add('rename'),
      trash: () => ran.add('trash'),
      toggleRead: () => ran.add('read'),
      showShortcuts: () => ran.add('shortcuts'),
      settings: () => ran.add('settings'),
    );

Future<void> pumpHost(WidgetTester tester, {required Size size, bool shortcuts = true}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    home: Builder(
      builder: (context) => Scaffold(
        body: Center(
          child: TextButton(
            onPressed: () => showCommandSheet(
              context,
              notes: notes,
              recent: const ['c'],
              commands: buildCommands(ctx()),
              ctx: ctx(),
              onOpen: opened.add,
              showShortcuts: shortcuts,
            ),
            child: const Text('open'),
          ),
        ),
      ),
    ),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

Finder get field => find.byKey(const Key('command-field'));

void main() {
  setUp(() {
    ran = [];
    opened = [];
  });

  testWidgets('desktop: a centred dialog at most 640 wide; plain text lists notes, recent first', (tester) async {
    await pumpHost(tester, size: const Size(1400, 900));
    expect(find.byType(Dialog), findsOneWidget);
    expect(tester.getSize(find.byKey(const Key('command-sheet'))).width, lessThanOrEqualTo(640));
    final rows = tester.widgetList<ListTile>(find.byType(ListTile)).map((t) => t.key).toList();
    expect(rows.first, const ValueKey('note:c')); // recent first
    await tester.enterText(field, 'arch');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('note:a')), findsOneWidget);
    expect(find.byKey(const ValueKey('note:b')), findsNothing);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(opened, ['a']);
    expect(find.byKey(const Key('command-sheet')), findsNothing);
  });

  testWidgets('phone: a bottom sheet', (tester) async {
    await pumpHost(tester, size: const Size(390, 800), shortcuts: false);
    expect(find.byType(Dialog), findsNothing);
    expect(find.byType(BottomSheet), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('note:b')));
    await tester.pumpAndSettle();
    expect(opened, ['b']);
  });

  testWidgets('> lists commands with their shortcuts; arrows and Enter run one', (tester) async {
    await pumpHost(tester, size: const Size(1400, 900));
    await tester.enterText(field, '>');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('cmd:rename')), findsOneWidget);
    expect(find.byKey(const ValueKey('note:a')), findsNothing);
    expect(find.text('Ctrl E'), findsOneWidget); // Read mode's shortcut, on desktop
    await tester.enterText(field, '>ren');
    await tester.pumpAndSettle();
    final first = tester.widgetList<ListTile>(find.byType(ListTile)).first;
    expect(first.key, const ValueKey('cmd:rename'));
    expect(first.selected, isTrue);
    await tester.enterText(field, '>');
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pumpAndSettle();
    final second = tester.widgetList<ListTile>(find.byType(ListTile)).elementAt(1);
    expect(second.selected, isTrue);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(ran, ['trash']); // registry order: rename, trash, read, settings, shortcuts
    expect(find.byKey(const Key('command-sheet')), findsNothing);
  });

  testWidgets('no shortcut labels on phones', (tester) async {
    await pumpHost(tester, size: const Size(390, 800), shortcuts: false);
    await tester.enterText(field, '>');
    await tester.pumpAndSettle();
    expect(find.text('Ctrl E'), findsNothing);
  });

  testWidgets('nothing matches: says so', (tester) async {
    await pumpHost(tester, size: const Size(1400, 900));
    await tester.enterText(field, 'zzzz');
    await tester.pumpAndSettle();
    expect(find.text('No notes match.'), findsOneWidget);
    await tester.enterText(field, '>zzzz');
    await tester.pumpAndSettle();
    expect(find.text('No commands match.'), findsOneWidget);
  });

  testWidgets('Esc closes it', (tester) async {
    await pumpHost(tester, size: const Size(1400, 900));
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('command-sheet')), findsNothing);
    expect(opened, isEmpty);
  });

  group('CommandShortcuts', () {
    late int palettes;

    Future<void> pumpShortcuts(WidgetTester tester) async {
      palettes = 0;
      await tester.pumpWidget(MaterialApp(
        home: CommandShortcuts(
          ctx: ctx(),
          onPalette: () => palettes++,
          child: const Scaffold(body: Center(child: SizedBox(width: 200, child: TextField(key: Key('editor'))))),
        ),
      ));
      await tester.pump();
    }

    testWidgets('Ctrl-K opens the sheet; a command shortcut runs the command', (tester) async {
      await pumpShortcuts(tester);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyE);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pump();
      expect(palettes, 1);
      expect(ran, ['read']);
    });

    testWidgets('Ctrl-K works while typing in the editor', (tester) async {
      await pumpShortcuts(tester);
      await tester.tap(find.byKey(const Key('editor')));
      await tester.pump();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pump();
      expect(palettes, 1);
    });

    testWidgets('? shows the shortcuts, but not while typing', (tester) async {
      await pumpShortcuts(tester);
      await tester.sendKeyEvent(LogicalKeyboardKey.slash, character: '?');
      await tester.pump();
      expect(ran, ['shortcuts']);
      await tester.tap(find.byKey(const Key('editor')));
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.slash, character: '?');
      await tester.pump();
      expect(ran, ['shortcuts']);
    });
  });

  testWidgets('the shortcuts dialog lists the sheet and every command shortcut', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => TextButton(
          onPressed: () => showShortcutsDialog(context, commands: buildCommands(ctx()), apple: false),
          child: const Text('open'),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('Keyboard shortcuts'), findsOneWidget);
    expect(find.text('Go to a note or run a command'), findsOneWidget);
    expect(find.text('Ctrl K'), findsOneWidget);
    expect(find.text('Read mode'), findsOneWidget);
    expect(find.text('Ctrl E'), findsOneWidget);
    expect(find.text('?'), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    expect(find.text('Keyboard shortcuts'), findsNothing);
  });
}
