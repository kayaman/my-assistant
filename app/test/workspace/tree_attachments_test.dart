// M11b in the tree: attachments inside their folders, and "Keep attachments offline" per
// folder with the folder's size; the sync indicator counts the downloads.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/tree.dart';
import 'package:notes_app/offline/attachment_sync.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/workspace/note_tree.dart';
import 'package:notes_app/workspace/workspace_screen.dart' show describeSync;

const photo = TreeFile(id: 'f1', name: 'photo.png', folder: 'Trip', size: 2048, contentType: 'image/png');
const sub = TreeFile(id: 'f2', name: 'map.pdf', folder: 'Trip/Day 1', size: 1024, contentType: 'application/pdf');

void main() {
  final opened = <String>[];
  final toggled = <(String, bool)>[];

  setUp(() {
    opened.clear();
    toggled.clear();
  });

  Future<void> pump(WidgetTester tester, {AttachmentState? state = const AttachmentState()}) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: NoteTreeView(
          nodes: buildTree(const ['Trip', 'Trip/Day 1'], const [], files: const [photo, sub]),
          selectedId: null,
          canEdit: false,
          expandAll: true,
          onOpen: (_) {},
          onNewNote: (_) {},
          onNewFolder: (_) {},
          onDeleteFolder: (_) {},
          onDownloadFolder: (_) {},
          noteMenu: (_) => const SizedBox(),
          onOpenFile: (f) => opened.add(f.id),
          attachments: state,
          folderSize: (folder) => folder == 'Trip' ? 3072 : 1024,
          onKeepOffline: state == null ? null : (folder, on) => toggled.add((folder, on)),
        ),
      ),
    ));
    await tester.pumpAndSettle();
  }

  testWidgets('attachments show in their folders with their own icon; a tap opens them', (tester) async {
    await pump(tester);
    expect(find.text('photo.png'), findsOneWidget);
    expect(find.text('map.pdf'), findsOneWidget);
    expect(find.byIcon(Icons.image_outlined), findsOneWidget);
    expect(find.byIcon(Icons.picture_as_pdf_outlined), findsOneWidget);
    await tester.tap(find.text('photo.png'));
    expect(opened, ['f1']);
  });

  testWidgets('a kept file is marked', (tester) async {
    await pump(tester, state: const AttachmentState(held: {'f1': '/x'}));
    expect(find.descendant(of: find.byKey(const ValueKey('file:f1')), matching: find.byIcon(Icons.offline_pin_outlined)),
        findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('file:f2')), matching: find.byIcon(Icons.offline_pin_outlined)),
        findsNothing);
  });

  testWidgets('the folder menu turns “Keep attachments offline” on, showing the size', (tester) async {
    await pump(tester);
    await tester.tap(find.byKey(const ValueKey('folder-menu:Trip')));
    await tester.pumpAndSettle();
    expect(find.text('Keep attachments offline · 3.0 KB'), findsOneWidget);
    await tester.tap(find.text('Keep attachments offline · 3.0 KB'));
    await tester.pumpAndSettle();
    expect(toggled, [('Trip', true)]);
  });

  testWidgets('on: checked, turns off; under a kept parent: checked and fixed', (tester) async {
    await pump(tester, state: const AttachmentState(folders: {'Trip'}));
    await tester.tap(find.byKey(const ValueKey('folder-menu:Trip')));
    await tester.pumpAndSettle();
    final item = tester.widget<CheckedPopupMenuItem<Object?>>(find.byWidgetPredicate((w) => w is CheckedPopupMenuItem));
    expect(item.checked, isTrue);
    expect(item.enabled, isTrue);
    await tester.tap(find.textContaining('Keep attachments offline'));
    await tester.pumpAndSettle();
    expect(toggled, [('Trip', false)]);

    await tester.tap(find.byKey(const ValueKey('folder-menu:Trip/Day 1')));
    await tester.pumpAndSettle();
    final inner = tester.widget<CheckedPopupMenuItem<Object?>>(find.byWidgetPredicate((w) => w is CheckedPopupMenuItem));
    expect(inner.checked, isTrue);
    expect(inner.enabled, isFalse);
  });

  testWidgets('without offline storage there is no toggle', (tester) async {
    await pump(tester, state: null);
    await tester.tap(find.byKey(const ValueKey('folder-menu:Trip')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Keep attachments offline'), findsNothing);
  });

  test('the sync indicator counts attachments downloading', () {
    expect(describeSync(const SyncStatus(downloading: 3))?.$2, 'Downloading 3 attachments…');
    expect(describeSync(const SyncStatus(downloading: 1))?.$2, 'Downloading 1 attachment…');
    expect(describeSync(const SyncStatus()), isNull);
    // Offline says offline.
    expect(describeSync(const SyncStatus(online: false, downloading: 2))?.$2, 'Offline');
  });
}
