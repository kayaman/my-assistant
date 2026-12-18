import { describe, expect, it } from 'vitest';
import { BRAND, BRAND_SCHEME } from '../src/brand';
import {
  fillPrompt,
  filterPrompts,
  isPromptPath,
  placeholderKind,
  promptArgs,
  promptDescription,
  promptFileNames,
  promptRow,
  promptText,
  promptWithDescription,
  sortPrompts,
} from '../src/prompts';

const now = new Date(2026, 11, 8, 9, 5);

describe('prompts', () => {
  it('knows prompt paths, any case and depth', () => {
    expect(isPromptPath('Prompts/Apply.md')).toBe(true);
    expect(isPromptPath('prompts/Jobs/Apply.md')).toBe(true);
    expect(isPromptPath('Notes/Prompts/Apply.md')).toBe(false);
    expect(isPromptPath('Prompts.md')).toBe(false);
  });

  it('lists arguments once, in order, without built-ins', () => {
    expect(
      promptArgs('{{company}} {{ role }} {{date}} {{company}} {{Title}} {{date:YYYY}}'),
    ).toEqual(['company', 'role']);
  });

  it('drops frontmatter and lists embedded files once', () => {
    const body =
      '---\ndescription: x\n---\n\nUse ![[cv.pdf]] and ![[logo.png|200]] and ![[cv.pdf]]\n';
    expect(promptText(body)).toBe('Use ![[cv.pdf]] and ![[logo.png|200]] and ![[cv.pdf]]');
    expect(promptFileNames(promptText(body))).toEqual(['cv.pdf', 'logo.png']);
  });

  it('fills given values and built-ins; empty ones stay as placeholders by default', () => {
    const t = 'To {{company}} as {{role}} on {{date}} re {{title}}';
    expect(fillPrompt(t, { company: 'Acme', role: '  ' }, { now, title: 'Apply' })).toBe(
      'To Acme as {{role}} on 2026-12-08 re Apply',
    );
    expect(fillPrompt(t, {}, { now, title: 'Apply', missing: (n) => `[${n}?]` })).toBe(
      'To [company?] as [role?] on 2026-12-08 re Apply',
    );
  });

  it('can rewrite embeds for pasting elsewhere', () => {
    expect(
      fillPrompt('See ![[cv.pdf|CV]].', {}, { now, title: 'x', embed: (n) => `(attached: ${n})` }),
    ).toBe('See (attached: cv.pdf).');
  });

  it('describes a prompt by its frontmatter, else its first line, cut at 100', () => {
    expect(promptDescription('---\ndescription: Short one\n---\nBody')).toBe('Short one');
    expect(promptDescription("---\ndescription: 'It''s: short'\n---\nBody")).toBe("It's: short");
    expect(promptDescription('\n\n## Write a letter\nmore')).toBe('Write a letter');
    expect(promptDescription('')).toBe('');
    const long = promptDescription('x'.repeat(150));
    expect(long).toHaveLength(100);
    expect(long.endsWith('…')).toBe(true);
  });

  it('tells built-in placeholders from arguments', () => {
    expect(placeholderKind('date')).toBe('builtin');
    expect(placeholderKind('Date:YYYY')).toBe('builtin');
    expect(placeholderKind('TITLE')).toBe('builtin');
    expect(placeholderKind('company')).toBe('arg');
  });

  const meta = (path: string, id = path) => ({
    id,
    path,
    title: path.split('/').pop()?.replace(/\.md$/, '') ?? '',
    tags: [],
    version: 1,
    updatedAt: '2026-12-10T10:00:00Z',
    updatedBy: 'u1',
  });

  it('builds a library row from a note and its body', () => {
    const r = promptRow(
      meta('Prompts/Jobs/Cover letter.md', 'n1'),
      'Write to {{company}} as {{role}} on {{date}}.\n\n![[cv.pdf]] ![[cv.pdf]] ![[style.md]]',
    );
    expect(r).toEqual({
      id: 'n1',
      path: 'Prompts/Jobs/Cover letter.md',
      title: 'Cover letter',
      folder: 'Jobs',
      description: 'Write to {{company}} as {{role}} on {{date}}.',
      args: ['company', 'role'],
      files: ['cv.pdf', 'style.md'],
      updatedAt: '2026-12-10T10:00:00Z',
      loaded: true,
    });
  });

  it('builds a title-only row when the body is not on this device', () => {
    const r = promptRow(meta('Prompts/Summarise.md', 'n2'));
    expect(r).toMatchObject({
      title: 'Summarise',
      folder: '',
      description: '',
      args: [],
      files: [],
      loaded: false,
    });
  });

  it('filters rows by title, description, argument and folder, every word must match', () => {
    const rows = [
      promptRow(meta('Prompts/Jobs/Cover letter.md', 'a'), 'Write to {{company}}'),
      promptRow(meta('Prompts/Summarise.md', 'b'), 'Summarise {{topic}} briefly'),
    ];
    expect(filterPrompts(rows, '').map((r) => r.id)).toEqual(['a', 'b']);
    expect(filterPrompts(rows, 'cover').map((r) => r.id)).toEqual(['a']);
    expect(filterPrompts(rows, 'BRIEFLY').map((r) => r.id)).toEqual(['b']);
    expect(filterPrompts(rows, 'topic').map((r) => r.id)).toEqual(['b']);
    expect(filterPrompts(rows, 'jobs company').map((r) => r.id)).toEqual(['a']);
    expect(filterPrompts(rows, 'jobs topic')).toEqual([]);
  });

  describe('sortPrompts', () => {
    const r = (id: string, title: string) => ({ id, title });
    const rows = [
      r('c', 'Cover letter'),
      r('a', 'Apply'),
      r('s', 'Summarise'),
      r('b', 'Bug report'),
    ];

    it('returns every row exactly once and leaves its input alone', () => {
      const before = rows.map((x) => x.id);
      const out = sortPrompts(rows, { pinned: ['s'], recent: ['b', 'zz'] });
      expect(out.map((x) => x.id).sort()).toEqual(['a', 'b', 'c', 's']);
      expect(rows.map((x) => x.id)).toEqual(before);
    });

    // TODO(owner): these describe one possible order (pinned, then recent, then A-Z).
    // Write sortPrompts in packages/core/src/prompts.ts, adjust these to the order you chose,
    // and remove `.skip`.
    it.skip('puts pinned prompts first, in pin order', () => {
      expect(sortPrompts(rows, { pinned: ['s', 'c'], recent: [] }).map((x) => x.id)).toEqual([
        's',
        'c',
        'a',
        'b',
      ]);
    });
    it.skip('then recently used ones, most recent first', () => {
      expect(
        sortPrompts(rows, { pinned: ['s'], recent: ['b', 's', 'a'] }).map((x) => x.id),
      ).toEqual(['s', 'b', 'a', 'c']);
    });
    it.skip('then the rest by title, ignoring case', () => {
      expect(
        sortPrompts([r('1', 'beta'), r('2', 'Alpha')], { pinned: [], recent: [] }).map((x) => x.id),
      ).toEqual(['2', '1']);
    });
  });

  it('names the product in one place', () => {
    expect(BRAND).toBe('My Assistant');
    expect(BRAND_SCHEME).toBe('assistant');
  });
});

describe('promptWithDescription', () => {
  it('puts the description in frontmatter, on one line, quoted for YAML', () => {
    const text = promptWithDescription('Write to {{company}}.', " The company's\n  letter: short ");
    expect(text).toBe(
      "---\ndescription: 'The company''s letter: short'\n---\nWrite to {{company}}.",
    );
    expect(promptDescription(text)).toBe("The company's letter: short");
    expect(promptArgs(text)).toEqual(['company']);
  });

  it('no description: the text as given', () => {
    expect(promptWithDescription('Do {{x}}', '  ')).toBe('Do {{x}}');
    expect(promptWithDescription('Do {{x}}')).toBe('Do {{x}}');
  });
});
