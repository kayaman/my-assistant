// Ports of packages/core/test/links.test.ts (resolveWikilink) and web/test/links.test.ts
// (parseWikilink, resolveNoteLink, newNotePathFor).
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/links.dart';

List<LinkCandidate> c(List<String> paths) => [
      for (var i = 0; i < paths.length; i++) (id: 'n$i', path: paths[i]),
    ];

NoteMeta n(String id, String path) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll(RegExp(r'\.md$'), ''),
      tags: const [],
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );

void main() {
  group('resolveWikilink (core)', () {
    test('matches by title case-insensitively', () {
      expect(resolveWikilink('hello', 'x.md', c(['Hello.md'])), 'n0');
    });
    test('matches unicode titles', () {
      expect(resolveWikilink('café NOTES', 'x.md', c(['a/Café notes.md'])), 'n0');
    });
    test('returns null when nothing matches', () {
      expect(resolveWikilink('nope', 'x.md', c(['a.md'])), isNull);
      expect(resolveWikilink('a', 'x.md', const []), isNull);
    });
    test('matches by full path when target has a slash, .md optional', () {
      final cands = c(['a/x.md', 'b/x.md']);
      expect(resolveWikilink('b/x', 'a/y.md', cands), 'n1');
      expect(resolveWikilink('B/X.md', 'a/y.md', cands), 'n1');
      expect(resolveWikilink('c/x', 'a/y.md', cands), isNull);
    });
    test('a slash target does not fall back to title matching', () {
      expect(resolveWikilink('z/x', 'a/y.md', c(['a/x.md'])), isNull);
    });
    test('normalizes Windows separators and leading slashes in the target', () {
      expect(resolveWikilink(r'\b\x', 'a/y.md', c(['a/x.md', 'b/x.md'])), 'n1');
    });
    test('baseline picks the first by path sort among title ties', () {
      expect(resolveWikilink('x', 'root.md', c(['b/x.md', 'a/x.md'])), 'n1');
    });
    test('does not mutate candidates', () {
      final cands = c(['b/x.md', 'a/x.md']);
      resolveWikilink('x', 'root.md', cands);
      expect(cands.map((e) => e.path), ['b/x.md', 'a/x.md']);
    });

    // TODO(user): un-skip whichever tie-break you implement in packages/core/src/links.ts
    // (and mirror it in lib/core/links.dart).
    test('same-folder-wins: prefers the note next to the linking note', () {
      final cands = c(['a/x.md', 'b/x.md']);
      expect(resolveWikilink('x', 'b/source.md', cands), 'n1');
    }, skip: 'tie-break not chosen yet (TODO(user) in packages/core/src/links.ts)');
    test('shortest-path-wins: prefers the note closest to the vault root', () {
      final cands = c(['a/deep/x.md', 'z/x.md']);
      expect(resolveWikilink('x', 'other/source.md', cands), 'n1');
    }, skip: 'tie-break not chosen yet (TODO(user) in packages/core/src/links.ts)');
  });

  final notes = [
    n('a', 'Ideas.md'),
    n('b', 'Projects/Notes App.md'),
    n('c', 'Archive/2025/Notes App.md'),
    n('d', 'Projects/deep/Plan.md'),
  ];

  group('parseWikilink', () {
    test('splits alias and heading off the target', () {
      expect(parseWikilink('Notes App'), const Wikilink(target: 'Notes App'));
      expect(parseWikilink('Notes App|the app'), const Wikilink(target: 'Notes App', alias: 'the app'));
      expect(
        parseWikilink('Notes App#Goals|g'),
        const Wikilink(target: 'Notes App', heading: 'Goals', alias: 'g'),
      );
      expect(parseWikilink('  spaced  '), const Wikilink(target: 'spaced'));
    });
  });

  group('resolveNoteLink (web links.ts resolveWikilink)', () {
    test('matches titles case-insensitively', () {
      expect(resolveNoteLink('ideas', notes)?.id, 'a');
      expect(resolveNoteLink('IDEAS', notes)?.id, 'a');
    });
    test('follows the core tie-break when several notes share a title', () {
      expect(['b', 'c'], contains(resolveNoteLink('notes app', notes)?.id));
    });
    test('resolves by path when the target contains a slash, with or without .md', () {
      expect(resolveNoteLink('Archive/2025/Notes App', notes)?.id, 'c');
      expect(resolveNoteLink('archive/2025/notes app.md', notes)?.id, 'c');
      expect(resolveNoteLink('Projects/deep/Plan', notes)?.id, 'd');
    });
    test('ignores alias and heading parts', () {
      expect(resolveNoteLink('Ideas#Top|x', notes)?.id, 'a');
    });
    test('returns null for missing targets', () {
      expect(resolveNoteLink('Nope', notes), isNull);
      expect(resolveNoteLink('Projects/Plan', notes), isNull);
      expect(resolveNoteLink('', notes), isNull);
    });
  });

  group('newNotePathFor', () {
    test('creates title targets at the vault root and keeps explicit paths', () {
      expect(newNotePathFor('New Idea'), 'New Idea.md');
      expect(newNotePathFor('Projects/Next|alias'), 'Projects/Next.md');
      expect(newNotePathFor('Already.md'), 'Already.md');
    });
  });

  group('embedTarget', () {
    test('drops the size/alias part', () {
      expect(embedTarget(' pic.png | 300 '), 'pic.png');
      expect(embedTarget('doc.pdf'), 'doc.pdf');
    });
  });
}
