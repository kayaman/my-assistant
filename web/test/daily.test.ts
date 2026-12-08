import { DEFAULT_VAULT_SETTINGS } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { bodyFromTemplate, planDaily, templatesIn } from '../src/daily';

const now = new Date(2026, 11, 8, 9, 5);
const notes = [
  { id: 'a', path: 'Journal/2026-12-07.md' },
  { id: 't1', path: 'Templates/Daily.md' },
  { id: 't2', path: 'templates/sub/Meeting.md' },
  { id: 'r', path: 'Root.md' },
];

describe('daily notes', () => {
  it('opens today’s note when it exists (case-insensitively)', () => {
    const list = [...notes, { id: 'today', path: 'journal/2026-12-08.md' }];
    expect(planDaily(DEFAULT_VAULT_SETTINGS, list, now)).toEqual({
      kind: 'open',
      noteId: 'today',
    });
  });

  it('creates it otherwise, from the template when that note exists', () => {
    const withTpl = { ...DEFAULT_VAULT_SETTINGS, dailyTemplate: 'Templates/Daily.md' };
    expect(planDaily(withTpl, notes, now)).toEqual({
      kind: 'create',
      path: 'Journal/2026-12-08.md',
      templatePath: 'Templates/Daily.md',
    });
    const missingTpl = { ...DEFAULT_VAULT_SETTINGS, dailyTemplate: 'Templates/Gone.md' };
    expect(planDaily(missingTpl, notes, now)).toEqual({
      kind: 'create',
      path: 'Journal/2026-12-08.md',
    });
    const root = { ...DEFAULT_VAULT_SETTINGS, dailyFolder: '', dailyFormat: 'YYYY/MM/DD' };
    expect(planDaily(root, notes, now)).toMatchObject({ path: '2026/12/08.md' });
  });

  it('fills a template with the date, time and title', () => {
    expect(bodyFromTemplate('# {{title}} {{date}} {{time}}', 'Journal/2026-12-08.md', now)).toBe(
      '# 2026-12-08 2026-12-08 09:05',
    );
    expect(bodyFromTemplate(undefined, 'x.md', now)).toBe('');
  });
});

describe('templates', () => {
  it('lists the notes under the templates folder, at any depth, case-insensitively', () => {
    expect(templatesIn(notes, 'Templates').map((n) => n.id)).toEqual(['t1', 't2']);
    expect(templatesIn(notes, '').map((n) => n.id)).toEqual(['r']);
  });
});
