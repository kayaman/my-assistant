// Same cases as packages/core/test/excerpt.test.ts (M13 link previews).
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/core/notetext.dart';

void main() {
  group('previewExcerpt', () {
    test('returns short plain text as it is', () {
      expect(previewExcerpt('Just a line.', 240), 'Just a line.');
    });

    test('strips frontmatter', () {
      expect(previewExcerpt('---\ntags: [a]\ntitle: X\n---\nBody here.', 240), 'Body here.');
    });

    test('strips heading markup but keeps the heading text', () {
      expect(previewExcerpt('# Title\n\n## Part one\nText', 240), 'Title. Part one. Text');
    });

    test('turns wikilinks into their label and drops embeds', () {
      expect(previewExcerpt('See [[Alpha]] and [[Beta|the beta]] or [[Gamma#Intro]].', 240),
          'See Alpha and the beta or Gamma › Intro.');
      expect(previewExcerpt('Photo ![[cat.png]] here ![alt](x.png)', 240), 'Photo here');
    });

    test('turns Markdown links into their text', () {
      expect(previewExcerpt('Read [the docs](https://x.y) now', 240), 'Read the docs now');
    });

    test('drops task markers, list bullets, quotes and emphasis', () {
      expect(previewExcerpt('- [ ] buy milk\n- [x] done **bold** _it_ `code`\n> quoted', 240),
          'buy milk. done bold it code. quoted');
    });

    test('drops fenced code blocks', () {
      expect(previewExcerpt('Before\n```js\nconst a = 1;\n```\nAfter', 240), 'Before After');
    });

    test('collapses whitespace', () {
      expect(previewExcerpt('a\n\n\n  b\t\tc', 240), 'a b c');
    });

    test('cuts on a word boundary with an ellipsis', () {
      const text = 'alpha beta gamma delta epsilon';
      expect(previewExcerpt(text, 14), 'alpha beta…');
      expect(previewExcerpt(text, 14).length, lessThanOrEqualTo(15));
    });

    test('cuts a single long word hard', () {
      expect(previewExcerpt('abcdefghijklmnop', 5), 'abcde…');
    });

    test('is empty for an empty or markup-only note', () {
      expect(previewExcerpt('', 240), '');
      expect(previewExcerpt('---\na: 1\n---\n', 240), '');
    });

    test('CRLF, closing heading marks and rules', () {
      expect(previewExcerpt('# Head #\r\n***\r\nText', 240), 'Head. Text');
    });

    test('ends headings and list items with a full stop so they do not run together', () {
      expect(previewExcerpt('# Milestones\n1. Auth and vaults\n2. Notes API\n\nDone!', 240),
          'Milestones. Auth and vaults. Notes API. Done!');
      expect(previewExcerpt('## Why?\n- yes: really\n', 240), 'Why? yes: really.');
    });
  });
}
