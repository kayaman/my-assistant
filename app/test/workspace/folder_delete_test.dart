import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/folder_delete.dart';

NoteMeta n(String id, String path) => NoteMeta(
      id: id,
      path: path,
      title: id,
      tags: const [],
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );
TreeFile f(String id, String folder) =>
    TreeFile(id: id, name: '$id.png', folder: folder, size: 1, contentType: 'image/png');

void main() {
  group('folderContents (port of packages/core folderContents)', () {
    final tree = Tree(
      folders: const ['Trips', 'Trips/2026', 'Trips/2026/Empty', 'Tripsy', 'Work'],
      notes: [n('a', 'Trips/Plan.md'), n('b', 'Trips/2026/Rome.md'), n('c', 'Tripsy/x.md'), n('e', 'trips/Lower.md')],
      files: [f('p', 'Trips/2026'), f('q', 'Tripsy')],
    );

    test('every note and file at any depth, and nothing beside it', () {
      final c = folderContents(tree, 'Trips');
      expect(c.notes.map((x) => x.id), ['a', 'b', 'e']);
      expect(c.files.map((x) => x.id), ['p']);
      expect(c.folders, ['Trips/2026/Empty', 'Trips/2026', 'Trips']);
    });

    test('subfolders implied only by a path count too', () {
      final t = Tree(folders: const ['A'], notes: [n('x', 'A/B/C/n.md')], files: [f('y', 'A/D')]);
      expect(folderContents(t, 'A').folders, ['A/B/C', 'A/B', 'A/D', 'A']);
    });
  });

  test('the summary says what goes to the trash', () {
    expect(folderDeleteSummary(const FolderContents([], [], ['A'])), 'The empty folder “A” will be removed.');
    expect(
      folderDeleteSummary(FolderContents([n('a', 'A/a.md'), n('b', 'A/B/b.md')], [f('p', 'A')], const ['A/B', 'A'])),
      '“A” and everything in it go to the trash: 2 notes, 1 attachment and 1 subfolder.',
    );
  });

  test('trashes notes and files, keeps changed notes and the folders holding them', () async {
    final order = <String>[];
    final r = await trashFolder(
      FolderContents([n('a', 'A/a.md'), n('b', 'A/B/b.md')], [f('p', 'A/B')], const ['A/B', 'A']),
      trashNote: (x) async {
        order.add('note ${x.id}');
        return x.id != 'a';
      },
      trashFile: (x) async => order.add('file ${x.id}'),
      deleteFolder: (p) async {
        order.add('folder $p');
        if (p == 'A') throw ApiException(409, 'folder_not_empty');
      },
    );
    expect(order, ['note a', 'note b', 'file p', 'folder A/B', 'folder A']);
    expect(r.kept.map((x) => x.id), ['a']);
    expect(r.notes.map((x) => x.id), ['b']);
    expect(r.folderGone, isFalse);
  });

  test('undo: notes, then folders outermost first, then files', () async {
    final order = <String>[];
    await restoreFolderContents(
      notes: [n('a', 'A/a.md')],
      files: [f('p', 'A/B')],
      folders: const ['A/B', 'A'],
      restoreNote: (x) async => order.add('note ${x.id}'),
      createFolder: (p) async {
        order.add('folder $p');
        if (p == 'A') throw ApiException(409, 'path_taken');
      },
      restoreFile: (x) async => order.add('file ${x.id}'),
    );
    expect(order, ['note a', 'folder A', 'folder A/B', 'file p']);
  });
}
