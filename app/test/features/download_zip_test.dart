import 'dart:convert';

import 'package:archive/archive.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/features/download/download.dart';

Map<String, List<int>> unzip(List<int> bytes) {
  final a = ZipDecoder().decodeBytes(bytes);
  return {for (final f in a.files) f.name: f.content};
}

void main() {
  test('the note at the root, files under attachments/ (the vault export layout)', () {
    final zip = buildNoteZip(
      noteName: 'Plan.md',
      body: '# Plan ✓\n![[cat.png]]',
      attachments: [
        (name: 'cat.png', bytes: [1, 2, 3]),
        (name: 'Doc.pdf', bytes: [4]),
      ],
    );
    final files = unzip(zip);
    expect(files.keys, ['Plan.md', 'attachments/cat.png', 'attachments/Doc.pdf']);
    expect(utf8.decode(files['Plan.md']!), '# Plan ✓\n![[cat.png]]');
    expect(files['attachments/cat.png'], [1, 2, 3]);
    expect(files['attachments/Doc.pdf'], [4]);
  });

  test('a name used twice (any case) is kept once, the first one wins', () {
    final zip = buildNoteZip(noteName: 'N.md', body: '', attachments: [
      (name: 'a.png', bytes: [1]),
      (name: 'A.PNG', bytes: [2]),
      (name: 'a.png', bytes: [3]),
      (name: 'b.png', bytes: [4]),
    ]);
    final files = unzip(zip);
    expect(files.keys, ['N.md', 'attachments/a.png', 'attachments/b.png']);
    expect(files['attachments/a.png'], [1]);
  });

  test('separators in an attachment name cannot leave attachments/', () {
    final files = unzip(buildNoteZip(noteName: 'N.md', body: '', attachments: [
      (name: '../evil.png', bytes: [1]),
      (name: r'a\b.png', bytes: [2]),
    ]));
    expect(files.keys, ['N.md', 'attachments/.._evil.png', 'attachments/a_b.png']);
  });

  test('an empty attachment list still gives a zip with the note', () {
    expect(unzip(buildNoteZip(noteName: 'N.md', body: 'x', attachments: const [])).keys, ['N.md']);
  });
}
