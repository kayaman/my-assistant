import 'package:flutter_test/flutter_test.dart';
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
}
