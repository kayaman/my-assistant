import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/tree.dart';

NoteMeta n(String id, String path, [List<String> tags = const []]) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: tags,
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );

/// Compact shape: folders as `name/` with children, notes as their title.
Object shape(List<TreeNode> nodes) => [
      for (final node in nodes)
        switch (node) {
          FolderNode f => {'${f.name}/': shape(f.children)},
          NoteNode x => x.name,
          FileNode x => '@${x.name}',
        },
    ];

void main() {
  test('the Prompts folder comes first at the root only', () {
    final tree = buildTree(['Archive', 'prompts', 'Archive/Prompts'], [n('1', 'Archive/Prompts/x.md'), n('2', 'a.md')]);
    expect(shape(tree), [
      {'prompts/': []},
      {
        'Archive/': [
          {'Prompts/': ['x']},
        ],
      },
      'a',
    ]);
  });

  test('nests notes under their folders, folders first, each sorted by name', () {
    final tree = buildTree(
      ['Projects', 'Projects/2026', 'Empty'],
      [n('1', 'zeta.md'), n('2', 'Alpha.md'), n('3', 'Projects/b.md'), n('4', 'Projects/2026/Plan.md')],
    );
    expect(shape(tree), [
      {'Empty/': []},
      {
        'Projects/': [
          {'2026/': ['Plan']},
          'b',
        ],
      },
      'Alpha',
      'zeta',
    ]);
  });

  test('sorts case-insensitively', () {
    final tree = buildTree(const [], [n('1', 'b.md'), n('2', 'A.md'), n('3', 'c.md')]);
    expect(shape(tree), ['A', 'b', 'c']);
  });

  test('folders differing only in case share one node; the folder list casing wins', () {
    final tree = buildTree(['Projects'], [n('1', 'projects/x.md'), n('2', 'PROJECTS/y.md')]);
    expect(tree, hasLength(1));
    final f = tree.single as FolderNode;
    expect(f.name, 'Projects');
    expect(f.path, 'Projects');
    expect(shape(f.children), ['x', 'y']);
  });

  test('creates missing ancestor folders from note paths', () {
    final tree = buildTree(const [], [n('1', 'a/b/c.md')]);
    final a = tree.single as FolderNode;
    final b = a.children.single as FolderNode;
    expect(b.path, 'a/b');
    expect((b.children.single as NoteNode).note.id, '1');
  });

  test('with a tag keeps only tagged notes and the folders containing them', () {
    final tree = buildTree(
      ['Empty', 'a'],
      [n('1', 'a/x.md', ['work']), n('2', 'a/y.md'), n('3', 'z.md', ['work']), n('4', 'b/q.md')],
      tag: 'work',
    );
    expect(shape(tree), [
      {'a/': ['x']},
      'z',
    ]);
  });

  group('M11b attachments', () {
    TreeFile f(String id, String folder, String name) =>
        TreeFile(id: id, name: name, folder: folder, size: 1, contentType: 'image/png');

    test('files sit in their folders, after the notes, sorted by name', () {
      final tree = buildTree(
        ['Trip'],
        [n('1', 'Trip/Plan.md'), n('2', 'a.md')],
        files: [f('f1', 'Trip', 'z.png'), f('f2', 'trip', 'B.pdf'), f('f3', '', 'root.png'), f('f4', 'New/Deep', 'x.png')],
      );
      expect(shape(tree), [
        {
          'New/': [
            {'Deep/': ['@x.png']},
          ],
        },
        {
          'Trip/': ['Plan', '@B.pdf', '@z.png'],
        },
        'a',
        '@root.png',
      ]);
      final file = (tree[1] as FolderNode).children[1] as FileNode;
      expect(file.file.id, 'f2');
      expect(file.path, 'trip/B.pdf');
    });

    test('a tag filter leaves files out', () {
      final tree = buildTree(const [], [n('1', 'a.md', ['work'])], tag: 'work', files: [f('f1', '', 'x.png')]);
      expect(shape(tree), ['a']);
    });
  });
}
