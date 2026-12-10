// M13 in the tree: comfortable rows, long-press menus on touch (the menu buttons only with a
// mouse), a long press that moves still drags (M12), and the designed empty state.
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/tree.dart';
import 'package:notes_app/workspace/note_tree.dart';

NoteMeta note(String id, String path) => NoteMeta(
    id: id,
    path: path,
    title: path.split('/').last.replaceAll('.md', ''),
    tags: const [],
    version: 1,
    updatedAt: '',
    updatedBy: '');

final plan = note('n1', 'A/Plan.md');
final loose = note('n2', 'Loose.md');

void main() {
  final menus = <(String, Offset)>[];
  final drops = <(TreeDragItem, String)>[];
  final created = <String>[];

  setUp(() {
    menus.clear();
    drops.clear();
    created.clear();
  });

  Future<void> pump(WidgetTester tester,
      {bool menuButtons = false, bool canEdit = true, List<NoteMeta>? notes, List<String>? folders}) async {
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: NoteTreeView(
          nodes: buildTree(folders ?? const ['A', 'B'], notes ?? [plan, loose]),
          selectedId: null,
          canEdit: canEdit,
          expandAll: false,
          menuButtons: menuButtons,
          onOpen: (_) {},
          onNewNote: created.add,
          onNewFolder: (_) {},
          onDeleteFolder: (_) {},
          onDownloadFolder: (_) {},
          onDrop: (item, folder) => drops.add((item, folder)),
          noteMenu: (n) => IconButton(tooltip: 'Note actions', onPressed: () {}, icon: const Icon(Icons.more_vert)),
          onNoteMenuAt: (n, at) => menus.add((n.id, at)),
        ),
      ),
    ));
    await tester.pumpAndSettle();
  }

  Future<void> longPress(WidgetTester tester, Finder f) async {
    final g = await tester.startGesture(tester.getCenter(f));
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
    await g.up();
    await tester.pumpAndSettle();
  }

  testWidgets('rows are at least 48 high', (tester) async {
    await pump(tester);
    expect(tester.getSize(find.byKey(const ValueKey('note:n2'))).height, greaterThanOrEqualTo(48));
    expect(tester.getSize(find.byKey(const ValueKey('folder-row:A'))).height, greaterThan(0));
    final folderTile = find.ancestor(of: find.byKey(const ValueKey('folder-row:A')), matching: find.byType(ListTile));
    expect(tester.getSize(folderTile.first).height, greaterThanOrEqualTo(48));
  });

  testWidgets('on touch the row menu buttons are hidden; a long press opens the note menu, drops nothing',
      (tester) async {
    await pump(tester);
    expect(find.byKey(const ValueKey('note-menu:n2')), findsNothing);
    expect(find.byTooltip('Folder actions'), findsNothing);
    await longPress(tester, find.byKey(const ValueKey('note:n2')));
    expect(menus.single.$1, 'n2');
    expect(drops, isEmpty);
  });

  testWidgets('a long press on a folder opens its menu', (tester) async {
    await pump(tester);
    await longPress(tester, find.byKey(const ValueKey('folder-row:B')));
    expect(find.text('New note here'), findsOneWidget);
    await tester.tap(find.text('New note here'));
    await tester.pumpAndSettle();
    expect(created, ['B']);
    expect(drops, isEmpty);
  });

  testWidgets('a long press on a note inside a folder opens only the note menu', (tester) async {
    await pump(tester);
    await tester.tap(find.byKey(const ValueKey('folder-row:A')));
    await tester.pumpAndSettle();
    await longPress(tester, find.byKey(const ValueKey('note:n1')));
    expect(menus.single.$1, 'n1');
    expect(find.text('New note here'), findsNothing);
  });

  testWidgets('a long press that moves still drags (M12), and opens no menu', (tester) async {
    await pump(tester);
    final g = await tester.startGesture(tester.getCenter(find.byKey(const ValueKey('note:n2'))));
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
    await g.moveBy(const Offset(0, 5));
    await tester.pump();
    // A, not B: B sits where the row was once the root drop zone pushes the rows down.
    await g.moveTo(tester.getCenter(find.byKey(const ValueKey('folder-row:A'))));
    await tester.pump();
    await g.up();
    await tester.pumpAndSettle();
    expect(drops.single.$2, 'A');
    expect(menus, isEmpty);
  });

  testWidgets('with a mouse the menu buttons show', (tester) async {
    await pump(tester, menuButtons: true);
    expect(find.byKey(const ValueKey('note-menu:n2')), findsOneWidget);
    expect(find.byTooltip('Folder actions'), findsNWidgets(2));
  });

  testWidgets('viewers: a long press opens the menu too (nothing drags)', (tester) async {
    await pump(tester, canEdit: false);
    await longPress(tester, find.byKey(const ValueKey('note:n2')));
    expect(menus.single.$1, 'n2');
  });

  testWidgets('an empty vault shows one action: New note', (tester) async {
    await pump(tester, notes: const [], folders: const []);
    expect(find.text('No notes yet'), findsOneWidget);
    await tester.tap(find.byKey(const Key('new-note-tree-empty')));
    expect(created, ['']);
  });

  testWidgets('viewers get the empty state without an action', (tester) async {
    await pump(tester, notes: const [], folders: const [], canEdit: false);
    expect(find.text('No notes yet'), findsOneWidget);
    expect(find.byKey(const Key('new-note-tree-empty')), findsNothing);
  });
}
