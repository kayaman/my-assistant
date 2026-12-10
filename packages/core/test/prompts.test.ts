import { describe, expect, it } from 'vitest';
import { fillPrompt, isPromptPath, promptArgs, promptFileNames, promptText } from '../src/prompts';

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
});
