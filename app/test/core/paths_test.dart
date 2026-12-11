// Port of packages/core/test/paths.test.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/core/paths.dart';

void main() {
  group('normalizePath', () {
    test('trims, collapses and strips slashes', () {
      expect(normalizePath('  /a//b///c.md/ '), 'a/b/c.md');
    });
    test('converts Windows separators', () {
      expect(normalizePath(r'a\b\c.md'), 'a/b/c.md');
      expect(normalizePath(r'a\/b'), 'a/b');
    });
    test('removes . segments', () {
      expect(normalizePath('./a/./b.md'), 'a/b.md');
    });
    test('does not change case', () {
      expect(normalizePath('Café/Notes.MD'), 'Café/Notes.MD');
    });
    test('trims whitespace around segments', () {
      expect(normalizePath(' a / b.md '), 'a/b.md');
    });
    test('allows dots inside names', () {
      expect(normalizePath('a/b.c.md'), 'a/b.c.md');
    });
    const bad = {
      '..': 'dotdot',
      'a/../b': 'dotdot mid',
      r'a\..\b': 'dotdot windows',
      '': 'empty',
      '   ': 'blank',
      '/': 'only slash',
      './.': 'only dots',
      'a/ /b': 'blank segment',
      '.hidden/a.md': 'dot dir',
      'a/.env': 'dot file',
      'a/b:c.md': 'colon',
      'a/b*.md': 'star',
      'a/b?.md': 'question',
      'a/"b".md': 'quote',
      'a/<b>.md': 'angle',
      'a/b|c.md': 'pipe',
      'a/b\u0000.md': 'nul',
      'a/b\tc.md': 'tab',
      'a/b\u007f.md': 'del',
    };
    bad.forEach((input, name) {
      test('rejects ${input.codeUnits} ($name)', () {
        expect(() => normalizePath(input), throwsA(isA<InvalidPathException>()));
      });
    });
  });

  group('isNotePath', () {
    test('accepts .md case-insensitively', () {
      expect(isNotePath('a/b.md'), isTrue);
      expect(isNotePath('a/b.MD'), isTrue);
    });
    test('rejects other extensions and empty basenames', () {
      expect(isNotePath('a/b.txt'), isFalse);
      expect(isNotePath('a/b'), isFalse);
      expect(isNotePath('a/.md'), isFalse);
      expect(isNotePath('.md'), isFalse);
      expect(isNotePath('a/ .md'), isFalse);
    });
  });

  group('titleFromPath', () {
    test('strips the folder and .md', () {
      expect(titleFromPath('a/b/Hello world.md'), 'Hello world');
      expect(titleFromPath('Café notes.md'), 'Café notes');
      expect(titleFromPath('x/Y.MD'), 'Y');
    });
    test('keeps other extensions and inner dots', () {
      expect(titleFromPath('a/pic.png'), 'pic.png');
      expect(titleFromPath('a/v1.2.md'), 'v1.2');
    });
  });

  group('parentFolder / ancestorFolders', () {
    test('root level', () {
      expect(parentFolder('a.md'), '');
      expect(ancestorFolders('a.md'), isEmpty);
    });
    test('nested', () {
      expect(parentFolder('a/b/c.md'), 'a/b');
      expect(ancestorFolders('a/b/c.md'), ['a', 'a/b']);
      expect(ancestorFolders('a/b'), ['a']);
    });
  });

  group('pathKey', () {
    test('lowercases', () {
      expect(pathKey('Café/Notes.MD'), 'café/notes.md');
    });
  });

  group('uploadFolder', () {
    test("is the note's folder; the top level and nothing open mean Files/", () {
      expect(filesFolder, 'Files');
      expect(uploadFolder('Trip/Day 1'), 'Trip/Day 1');
      expect(uploadFolder(''), 'Files');
      expect(uploadFolder(null), 'Files');
    });
  });
}
