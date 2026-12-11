// M12 in the tree: "Move to folder…" / "Rename folder…" / "Upload here…" / "Take a photo…"
// in the folder menu (online only), "Move to folder…" in the note menu, and drag-and-drop of notes, attachments
// and folders (attachments never to the vault root).
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/tree.dart';
import 'package:notes_app/workspace/note_actions.dart';
import 'package:notes_app/workspace/note_tree.dart';

NoteMeta note(String id, String path) =>
    NoteMeta(id: id, path: path, title: path.split('/').last.replaceAll('.md', ''), tags: const [], version: 1, updatedAt: '', updatedBy: '');

final plan = note('n1', 'A/Plan.md');
final loose = note('n2', 'Loose.md');
final deep = note('n3', 'A/Sub/Deep.md');
const photo = TreeFile(id: 'f1', name: 'photo.png', folder: 'A', size: 10, contentType: 'image/png');

void main() {
  final drops = <(TreeDragItem, String)>[];
  final moved = <String>[];
  final renamed = <String>[];
  final uploads = <String>[];
  final photos = <String>[];

  setUp(() {
    photos.clear();
    drops.clear();
    moved.clear();
    renamed.clear();
    uploads.clear();
  });

  Future<void> pump(WidgetTester tester, {bool canEdit = true, bool online = true, bool camera = true}) async {
    tester.view.physicalSize = const Size(600, 1600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: NoteTreeView(
          nodes: buildTree(const ['A', 'A/Sub', 'B'], [plan, loose, deep], files: const [photo]),
          selectedId: null,
          canEdit: canEdit,
          online: online,
          expandAll: true,
          onOpen: (_) {},
          onNewNote: (_) {},
          onNewFolder: (_) {},
          onDeleteFolder: (_) {},
          onDownloadFolder: (_) {},
          onMoveFolder: moved.add,
          onRenameFolder: renamed.add,
          onUploadTo: uploads.add,
          onTakePhoto: camera ? photos.add : null,
          onDrop: (item, folder) => drops.add((item, folder)),
          noteMenu: (_) => const SizedBox(),
        ),
      ),
    ));
    await tester.pumpAndSettle();
  }

  Future<void> openFolderMenu(WidgetTester tester, String folder) async {
    await tester.tap(find.byKey(ValueKey('folder-menu:$folder')));
    await tester.pumpAndSettle();
  }

  PopupMenuItem<Object?> menuItem(WidgetTester tester, String text) => tester.widget<PopupMenuItem<Object?>>(
      find.ancestor(of: find.textContaining(text), matching: find.byWidgetPredicate((w) => w is PopupMenuItem)));

  /// Long-press [from], drag it over [to] and drop it there.
  Future<void> drag(WidgetTester tester, Finder from, Finder to) async {
    final g = await tester.startGesture(tester.getCenter(from));
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
    await g.moveBy(const Offset(0, 5));
    await tester.pump();
    await g.moveTo(tester.getCenter(to));
    await tester.pump();
    await g.up();
    await tester.pumpAndSettle();
  }

  Finder folderRow(String path) => find.byKey(ValueKey('folder-row:$path'));

  group('folder menu', () {
    testWidgets('editors get Move to folder… and Rename folder…', (tester) async {
      await pump(tester);
      await openFolderMenu(tester, 'A/Sub');
      await tester.tap(find.text('Move to folder…'));
      await tester.pumpAndSettle();
      expect(moved, ['A/Sub']);
      await openFolderMenu(tester, 'A/Sub');
      await tester.tap(find.text('Rename folder…'));
      await tester.pumpAndSettle();
      expect(renamed, ['A/Sub']);
    });

    testWidgets('offline both are off and say why', (tester) async {
      await pump(tester, online: false);
      await openFolderMenu(tester, 'A');
      expect(menuItem(tester, 'Move to folder…').enabled, isFalse);
      expect(menuItem(tester, 'Rename folder…').enabled, isFalse);
      expect(find.text('Move to folder… (available when online)'), findsOneWidget);
      expect(find.text('Rename folder… (available when online)'), findsOneWidget);
    });

    testWidgets('viewers don’t get them', (tester) async {
      await pump(tester, canEdit: false);
      await openFolderMenu(tester, 'A');
      expect(find.textContaining('Move to folder'), findsNothing);
      expect(find.textContaining('Rename folder'), findsNothing);
      expect(find.textContaining('Upload here'), findsNothing);
      expect(find.textContaining('Take a photo'), findsNothing);
    });

    testWidgets('Take a photo… puts the picture in that folder; offline it is off and says why', (tester) async {
      await pump(tester);
      await openFolderMenu(tester, 'B');
      await tester.tap(find.text('Take a photo…'));
      await tester.pumpAndSettle();
      expect(photos, ['B']);
      await pump(tester, online: false);
      await openFolderMenu(tester, 'B');
      expect(menuItem(tester, 'Take a photo…').enabled, isFalse);
      expect(find.text('Take a photo… (available when online)'), findsOneWidget);
    });

    testWidgets('no camera (desktop): no Take a photo…, Upload here… stays', (tester) async {
      await pump(tester, camera: false);
      await openFolderMenu(tester, 'B');
      expect(find.textContaining('Take a photo'), findsNothing);
      expect(find.text('Upload here…'), findsOneWidget);
    });

    testWidgets('Upload here… uploads into that folder; offline it is off and says why', (tester) async {
      await pump(tester);
      await openFolderMenu(tester, 'A/Sub');
      await tester.tap(find.text('Upload here…'));
      await tester.pumpAndSettle();
      expect(uploads, ['A/Sub']);
      await pump(tester, online: false);
      await openFolderMenu(tester, 'A');
      expect(menuItem(tester, 'Upload here…').enabled, isFalse);
      expect(find.text('Upload here… (available when online)'), findsOneWidget);
    });
  });

  group('note menu', () {
    Future<void> pumpMenu(WidgetTester tester, {bool canMove = true}) async {
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: NoteActionsMenu(note: plan, canEdit: true, pinned: false, canMove: canMove, onSelected: (_) {}),
        ),
      ));
      await tester.tap(find.byType(PopupMenuButton<NoteAction>));
      await tester.pumpAndSettle();
    }

    testWidgets('Move to folder… comes right after Rename or move', (tester) async {
      await pumpMenu(tester);
      final items = tester
          .widgetList<PopupMenuItem<NoteAction>>(find.byWidgetPredicate((w) => w is PopupMenuItem<NoteAction>))
          .map((i) => i.value)
          .toList();
      final i = items.indexOf(NoteAction.rename);
      expect(items[i + 1], NoteAction.moveToFolder);
      expect(find.text('Move to folder…'), findsOneWidget);
    });

    testWidgets('blocked note: off with the hint, like Rename or move', (tester) async {
      await pumpMenu(tester, canMove: false);
      final item = tester.widget<PopupMenuItem<NoteAction>>(
          find.byWidgetPredicate((w) => w is PopupMenuItem<NoteAction> && w.value == NoteAction.moveToFolder));
      expect(item.enabled, isFalse);
    });
  });

  group('drop rules', () {
    test('a note or file can go anywhere but where it is', () {
      expect(canDropInto(DraggedNote(plan), 'B'), isTrue);
      expect(canDropInto(DraggedNote(plan), ''), isTrue);
      expect(canDropInto(DraggedNote(plan), 'a'), isFalse);
      expect(canDropInto(DraggedNote(loose), ''), isFalse);
      expect(canDropInto(const DraggedFile(photo), 'A/Sub'), isTrue);
      expect(canDropInto(const DraggedFile(photo), 'A'), isFalse);
    });

    test('an attachment never goes to the vault root (files live in folders)', () {
      expect(canDropInto(const DraggedFile(photo), ''), isFalse);
      const top = TreeFile(id: 'f0', name: 'old.png', size: 1, contentType: 'image/png');
      expect(canDropInto(const DraggedFile(top), ''), isFalse);
      expect(canDropInto(const DraggedFile(top), 'B'), isTrue);
    });

    test('a folder never into itself, a descendant, or its own parent', () {
      expect(canDropInto(const DraggedFolder('A/Sub'), 'B'), isTrue);
      expect(canDropInto(const DraggedFolder('A/Sub'), ''), isTrue);
      expect(canDropInto(const DraggedFolder('A/Sub'), 'A'), isFalse);
      expect(canDropInto(const DraggedFolder('A'), 'A'), isFalse);
      expect(canDropInto(const DraggedFolder('A'), 'a/sub'), isFalse);
      expect(canDropInto(const DraggedFolder('A'), ''), isFalse);
      // Look-alike names are other folders.
      expect(canDropInto(const DraggedFolder('A'), 'AB'), isTrue);
    });
  });

  group('drag and drop', () {
    testWidgets('a note dropped on a folder row moves there', (tester) async {
      await pump(tester);
      await drag(tester, find.byKey(const ValueKey('note:n2')), folderRow('B'));
      expect(drops.single.$1, isA<DraggedNote>().having((d) => d.note.id, 'id', 'n2'));
      expect(drops.single.$2, 'B');
    });

    testWidgets('an attachment dropped on a folder row moves there', (tester) async {
      await pump(tester);
      await drag(tester, find.byKey(const ValueKey('file:f1')), folderRow('B'));
      expect(drops.single.$1, isA<DraggedFile>().having((d) => d.file.id, 'id', 'f1'));
      expect(drops.single.$2, 'B');
    });

    testWidgets('a folder dropped on another folder moves into it', (tester) async {
      await pump(tester);
      await drag(tester, folderRow('B'), folderRow('A/Sub'));
      expect(drops.single.$1, isA<DraggedFolder>().having((d) => d.path, 'path', 'B'));
      expect(drops.single.$2, 'A/Sub');
    });

    testWidgets('the vault root shows while dragging and takes the drop', (tester) async {
      await pump(tester);
      expect(find.byKey(const Key('drop-root')), findsNothing);
      final g = await tester.startGesture(tester.getCenter(find.byKey(const ValueKey('note:n1'))));
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
      await g.moveBy(const Offset(0, 5));
      await tester.pump();
      expect(find.byKey(const Key('drop-root')), findsOneWidget);
      await g.moveTo(tester.getCenter(find.byKey(const Key('drop-root'))));
      await tester.pump();
      await g.up();
      await tester.pumpAndSettle();
      expect(drops.single.$2, '');
      expect(find.byKey(const Key('drop-root')), findsNothing);
    });

    testWidgets('dragging an attachment shows no vault root drop zone', (tester) async {
      await pump(tester);
      final g = await tester.startGesture(tester.getCenter(find.byKey(const ValueKey('file:f1'))));
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
      await g.moveBy(const Offset(0, 5));
      await tester.pump();
      expect(find.byKey(const Key('drop-root')), findsNothing);
      await g.moveTo(tester.getCenter(folderRow('B')));
      await tester.pump();
      await g.up();
      await tester.pumpAndSettle();
      expect(drops.single.$2, 'B');
    });

    testWidgets('refused: a folder into its own subfolder, a note into its own folder', (tester) async {
      await pump(tester);
      await drag(tester, folderRow('A'), folderRow('A/Sub'));
      await drag(tester, find.byKey(const ValueKey('note:n1')), folderRow('A'));
      expect(drops, isEmpty);
    });

    testWidgets('a refused drop over a subfolder doesn’t fall through to its parent', (tester) async {
      await pump(tester);
      // Deep is in A/Sub already; A around it would accept it, but the drop is over A/Sub.
      await drag(tester, find.byKey(const ValueKey('note:n3')), folderRow('A/Sub'));
      expect(drops, isEmpty);
    });

    testWidgets('a valid target is highlighted while hovered, a refused one isn’t', (tester) async {
      await pump(tester);
      Color zone(String path) => tester.widget<Material>(find.byKey(ValueKey('drop-zone:$path'))).color!;
      expect(zone('B'), Colors.transparent);
      final g = await tester.startGesture(tester.getCenter(find.byKey(const ValueKey('note:n1'))));
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
      await g.moveTo(tester.getCenter(folderRow('B')));
      await tester.pump();
      expect(zone('B'), isNot(Colors.transparent));
      await g.moveTo(tester.getCenter(folderRow('A')));
      await tester.pump();
      expect(zone('B'), Colors.transparent);
      expect(zone('A'), Colors.transparent); // n1 is in A already
      await g.up();
      await tester.pumpAndSettle();
      expect(drops, isEmpty);
    });

    testWidgets('offline: notes still drag (queued), folders and attachments don’t', (tester) async {
      await pump(tester, online: false);
      await drag(tester, folderRow('B'), folderRow('A'));
      // Moving the finger opens no menu either.
      expect(find.text('New note here'), findsNothing);
      await drag(tester, find.byKey(const ValueKey('file:f1')), folderRow('B'));
      expect(drops, isEmpty);
      await drag(tester, find.byKey(const ValueKey('note:n2')), folderRow('A'));
      expect(drops.single.$2, 'A');
    });

    testWidgets('viewers can’t drag', (tester) async {
      await pump(tester, canEdit: false);
      await drag(tester, find.byKey(const ValueKey('note:n2')), folderRow('B'));
      expect(drops, isEmpty);
    });
  });
}
