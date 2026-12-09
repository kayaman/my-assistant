import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/notetext.dart';
import 'package:notes_app/features/download/download.dart';

FileMeta file(String id, String name, {String status = 'ready'}) => FileMeta(
      id: id,
      name: name,
      size: 1,
      contentType: 'image/png',
      status: status,
      createdAt: '',
      createdBy: '',
    );

void main() {
  group('sanitizeFileName', () {
    test('keeps an ordinary title', () {
      expect(sanitizeFileName('Meeting notes 2026-12-08'), 'Meeting notes 2026-12-08');
      expect(sanitizeFileName('Café ☕ plan'), 'Café ☕ plan');
    });

    test('replaces path separators and characters Windows and Android refuse', () {
      expect(sanitizeFileName(r'a/b\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
    });

    test('replaces control characters and collapses whitespace', () {
      expect(sanitizeFileName('tab\there\nnew  line'), 'tab_here_new line');
    });

    test('trims spaces and dots at the ends', () {
      expect(sanitizeFileName('  ..hidden.  '), 'hidden');
    });

    test('falls back when nothing is left', () {
      expect(sanitizeFileName(''), 'note');
      expect(sanitizeFileName(' ... '), 'note');
      expect(sanitizeFileName('', fallback: 'folder'), 'folder');
    });

    test('Windows device names get a suffix', () {
      expect(sanitizeFileName('CON'), 'CON_');
      expect(sanitizeFileName('lpt1'), 'lpt1_');
      expect(sanitizeFileName('Console'), 'Console');
    });

    test('long names are cut to 120 characters', () {
      expect(sanitizeFileName('x' * 300).length, 120);
    });

    test('noteFileName and folderZipName', () {
      expect(noteFileName('Plan: v2?'), 'Plan_ v2_.md');
      expect(folderZipName('Projects/Client: A'), 'Client_ A.zip');
      expect(folderZipName(''), 'folder.zip');
    });
  });

  group('maskInlineCode', () {
    test('blanks code spans, keeps the length', () {
      expect(maskInlineCode('a `b` c'), 'a     c');
      expect(maskInlineCode('``x ` y`` z'), '${' ' * 10}z');
      expect(maskInlineCode('lone ` tick'), 'lone ` tick');
    });
  });

  group('embedTargets', () {
    test('names in order, alias and heading dropped, first spelling kept', () {
      const body = 'See ![[cat.png|200]] and ![[Doc.pdf#page=2]]\n![[CAT.png]] ![[ cat.png ]]';
      expect(embedTargets(body), ['cat.png', 'Doc.pdf']);
    });

    test('ignores fenced and inline code, and plain links', () {
      const body = '```\n![[in-fence.png]]\n```\n`![[inline.png]]` [[link.png]] ![[real.png]]';
      expect(embedTargets(body), ['real.png']);
    });

    test('empty targets are skipped', () {
      expect(embedTargets('![[]] ![[|x]]'), isEmpty);
    });
  });

  group('embedsFiles', () {
    test('true only for embeds with a non-.md extension', () {
      expect(embedsFiles('![[photo.jpg]]'), isTrue);
      expect(embedsFiles('![[Other note]] ![[Other.md]]'), isFalse);
      expect(embedsFiles('no embeds'), isFalse);
    });
  });

  group('attachmentsFor', () {
    final files = [
      file('f1', 'cat.png'),
      file('f2', 'Doc.pdf'),
      file('f3', 'pending.png', status: 'pending'),
      file('f4', 'other.png'),
    ];

    test('ready files the note embeds, matched case-insensitively, in embed order', () {
      expect(attachmentsFor('![[doc.PDF]] ![[Cat.png]]', files).map((f) => f.id), ['f2', 'f1']);
    });

    test('M11b: resolved from the note’s folder like the preview (resolveEmbed)', () {
      final inFolders = [
        const FileMeta(
            id: 'root', name: 'cat.png', size: 1, contentType: 'image/png', status: 'ready', createdAt: '', createdBy: ''),
        const FileMeta(
            id: 'trip',
            name: 'cat.png',
            folder: 'Trip',
            size: 1,
            contentType: 'image/png',
            status: 'ready',
            createdAt: '',
            createdBy: ''),
      ];
      expect(attachmentsFor('![[cat.png]]', inFolders, noteFolder: 'Trip/Day 1').map((f) => f.id), ['trip']);
      expect(attachmentsFor('![[cat.png]]', inFolders).map((f) => f.id), ['root']);
      expect(attachmentsFor('![[Trip/cat.png]]', inFolders).map((f) => f.id), ['trip']);
    });

    test('path-style embeds that match no path fall back to the basename', () {
      expect(attachmentsFor('![[attachments/cat.png]]', files).map((f) => f.id), ['f1']);
    });

    test('unknown, pending and note embeds are left out; each file once', () {
      expect(
        attachmentsFor('![[missing.png]] ![[pending.png]] ![[Note]] ![[cat.png]] ![[CAT.PNG|x]] ![[x/cat.png]]', files)
            .map((f) => f.id),
        ['f1'],
      );
    });
  });
}
