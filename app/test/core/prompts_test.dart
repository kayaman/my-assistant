import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/brand.dart';
import 'package:notes_app/core/prompts.dart';

final now = DateTime(2026, 12, 8, 9, 5);

// Same cases as packages/core/test/prompts.test.ts.
void main() {
  test('knows prompt paths, any case and depth', () {
    expect(isPromptPath('Prompts/Apply.md'), isTrue);
    expect(isPromptPath('prompts/Jobs/Apply.md'), isTrue);
    expect(isPromptPath('Notes/Prompts/Apply.md'), isFalse);
    expect(isPromptPath('Prompts.md'), isFalse);
  });

  test('lists arguments once, in order, without built-ins', () {
    expect(promptArgs('{{company}} {{ role }} {{date}} {{company}} {{Title}} {{date:YYYY}}'), ['company', 'role']);
  });

  test('drops frontmatter and lists embedded files once', () {
    const body = '---\ndescription: x\n---\n\nUse ![[cv.pdf]] and ![[logo.png|200]] and ![[cv.pdf]]\n';
    expect(promptText(body), 'Use ![[cv.pdf]] and ![[logo.png|200]] and ![[cv.pdf]]');
    expect(promptFileNames(promptText(body)), ['cv.pdf', 'logo.png']);
  });

  test('fills given values and built-ins; empty ones stay as placeholders by default', () {
    const t = 'To {{company}} as {{role}} on {{date}} re {{title}}';
    expect(
      fillPrompt(t, {'company': 'Acme', 'role': '  '}, now: now, title: 'Apply'),
      'To Acme as {{role}} on 2026-12-08 re Apply',
    );
    expect(
      fillPrompt(t, {}, now: now, title: 'Apply', missing: (n) => '[$n?]'),
      'To [company?] as [role?] on 2026-12-08 re Apply',
    );
  });

  test('can rewrite embeds for pasting elsewhere', () {
    expect(
      fillPrompt('See ![[cv.pdf|CV]].', {}, now: now, title: 'x', embed: (n) => '(attached: $n)'),
      'See (attached: cv.pdf).',
    );
  });

  test('describes a prompt by its frontmatter, else its first line, cut at 100', () {
    expect(promptDescription('---\ndescription: Short one\n---\nBody'), 'Short one');
    expect(promptDescription("---\ndescription: 'It''s: short'\n---\nBody"), "It's: short");
    expect(promptDescription('\n\n## Write a letter\nmore'), 'Write a letter');
    expect(promptDescription(''), '');
    final long = promptDescription('x' * 150);
    expect(long.length, 100);
    expect(long.endsWith('…'), isTrue);
  });

  test('tells built-in placeholders from arguments', () {
    expect(placeholderKind('date'), PlaceholderKind.builtin);
    expect(placeholderKind('Date:YYYY'), PlaceholderKind.builtin);
    expect(placeholderKind('TITLE'), PlaceholderKind.builtin);
    expect(placeholderKind('company'), PlaceholderKind.arg);
  });

  NoteMeta meta(String path, String id) => NoteMeta(
    id: id,
    path: path,
    title: path.split('/').last.replaceAll('.md', ''),
    tags: const [],
    version: 1,
    updatedAt: '2026-12-10T10:00:00Z',
    updatedBy: 'u1',
  );

  test('builds a library row from a note and its body', () {
    final r = promptRow(
      meta('Prompts/Jobs/Cover letter.md', 'n1'),
      'Write to {{company}} as {{role}} on {{date}}.\n\n![[cv.pdf]] ![[cv.pdf]] ![[style.md]]',
    );
    expect(r.id, 'n1');
    expect(r.title, 'Cover letter');
    expect(r.folder, 'Jobs');
    expect(r.description, 'Write to {{company}} as {{role}} on {{date}}.');
    expect(r.args, ['company', 'role']);
    expect(r.files, ['cv.pdf', 'style.md']);
    expect(r.loaded, isTrue);
  });

  test('builds a title-only row when the body is not on this device', () {
    final r = promptRow(meta('Prompts/Summarise.md', 'n2'), null);
    expect(r.title, 'Summarise');
    expect(r.folder, '');
    expect(r.description, '');
    expect(r.args, isEmpty);
    expect(r.loaded, isFalse);
  });

  test('filters rows by title, description, argument and folder, every word must match', () {
    final rows = [
      promptRow(meta('Prompts/Jobs/Cover letter.md', 'a'), 'Write to {{company}}'),
      promptRow(meta('Prompts/Summarise.md', 'b'), 'Summarise {{topic}} briefly'),
    ];
    List<String> ids(Iterable<PromptRow> rs) => [for (final r in rs) r.id];
    expect(ids(filterPrompts(rows, '')), ['a', 'b']);
    expect(ids(filterPrompts(rows, 'cover')), ['a']);
    expect(ids(filterPrompts(rows, 'BRIEFLY')), ['b']);
    expect(ids(filterPrompts(rows, 'topic')), ['b']);
    expect(ids(filterPrompts(rows, 'jobs company')), ['a']);
    expect(filterPrompts(rows, 'jobs topic'), isEmpty);
  });

  group('sortPrompts', () {
    final rows = [
      promptRow(meta('Prompts/Cover letter.md', 'c'), ''),
      promptRow(meta('Prompts/Apply.md', 'a'), ''),
      promptRow(meta('Prompts/Summarise.md', 's'), ''),
      promptRow(meta('Prompts/Bug report.md', 'b'), ''),
    ];
    List<String> ids(Iterable<PromptRow> rs) => [for (final r in rs) r.id];

    test('returns every row exactly once and leaves its input alone', () {
      final before = ids(rows);
      final out = sortPrompts(rows, pinned: ['s'], recent: ['b', 'zz']);
      expect(ids(out)..sort(), ['a', 'b', 'c', 's']);
      expect(ids(rows), before);
    });

    // TODO(owner): port of the skipped cases in packages/core/test/prompts.test.ts. Once
    // sortPrompts is written there, port it to lib/core/prompts.dart and remove `skip`.
    test('puts pinned prompts first, in pin order', () {
      expect(ids(sortPrompts(rows, pinned: ['s', 'c'], recent: [])), ['s', 'c', 'a', 'b']);
    }, skip: 'TODO(owner): the ordering rule');
    test('then recently used ones, most recent first', () {
      expect(ids(sortPrompts(rows, pinned: ['s'], recent: ['b', 's', 'a'])), ['s', 'b', 'a', 'c']);
    }, skip: 'TODO(owner): the ordering rule');
  });

  test('names the product in one place', () {
    expect(brand, 'My Assistant');
  });
}
