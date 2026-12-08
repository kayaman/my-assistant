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
        },
    ];

void main() {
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
}
