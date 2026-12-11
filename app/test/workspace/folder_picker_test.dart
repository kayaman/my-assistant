// M12: the shared "Move to folder…" picker (notes, folders, attachments).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/folder_picker.dart';

NoteMeta note(String path) =>
    NoteMeta(id: path, path: path, title: path, tags: const [], version: 1, updatedAt: '', updatedBy: '');

void main() {
  String? picked;
  var closed = false;

  Future<void> open(WidgetTester tester, List<String> folders, {String? excludeSubtreeOf, String? current}) async {
    picked = null;
    closed = false;
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () async {
              picked = await showFolderPicker(context, folders,
                  title: 'Move “X” to', excludeSubtreeOf: excludeSubtreeOf, current: current);
              closed = true;
            },
            child: const Text('go'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('go'));
    await tester.pumpAndSettle();
  }

  List<String> shown(WidgetTester tester) => [
        for (final o in tester.widgetList<SimpleDialogOption>(find.byType(SimpleDialogOption)))
          ((o.key! as ValueKey<String>).value).substring('pick-folder:'.length),
      ];

  testWidgets('lists the vault root first, then every folder; a tap picks it', (tester) async {
    await open(tester, ['b', 'A', 'A/x']);
    expect(find.text('Move “X” to'), findsOneWidget);
    expect(shown(tester), ['', 'A', 'A/x', 'b']);
    expect(find.text('Library root'), findsOneWidget);
    await tester.tap(find.text('A/x'));
    await tester.pumpAndSettle();
    expect(picked, 'A/x');
  });

  testWidgets('a folder being moved hides itself and its subtree, not look-alike names', (tester) async {
    await open(tester, ['Projects', 'Projects/Old', 'Projects/Old/2026', 'Projects/Older', 'Archive'],
        excludeSubtreeOf: 'projects/old');
    expect(shown(tester), ['', 'Archive', 'Projects', 'Projects/Older']);
  });

  testWidgets('the current folder is left out (nothing would move)', (tester) async {
    await open(tester, ['A', 'B'], current: 'a');
    expect(shown(tester), ['', 'B']);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    await open(tester, ['A', 'B'], current: '');
    expect(shown(tester), ['A', 'B']);
  });

  testWidgets('dismissed: null', (tester) async {
    await open(tester, ['A']);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    expect(closed, isTrue);
    expect(picked, isNull);
  });

  test('allFolders: the tree’s folders plus those notes and files are in, one per casing, sorted', () {
    final tree = Tree(
      folders: const ['Trip', 'Empty'],
      notes: [note('trip/Plan.md'), note('Work/2026/Q1.md'), note('Root.md')],
      files: const [TreeFile(id: 'f', name: 'a.png', folder: 'Pics', size: 1, contentType: 'image/png')],
      filesListed: true,
    );
    expect(allFolders(tree), ['', 'Empty', 'Pics', 'Trip', 'Work', 'Work/2026']);
  });
}
