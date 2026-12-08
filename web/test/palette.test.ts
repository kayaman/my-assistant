import type { NoteMeta } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { isCommandQuery, paletteOptions } from '../src/workspace/QuickSwitcher';

const n = (id: string, path: string): NoteMeta => ({
  id,
  path,
  title: path.replace(/\.md$/, '').split('/').pop() ?? '',
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: '',
});
const notes = [
  n('a', 'Alpha.md'),
  n('b', 'Beta.md'),
  n('c', 'Gamma.md'),
  n('t1', 'Templates/Daily.md'),
  n('t2', 'Templates/Meeting.md'),
];
const base = {
  mode: 'title' as const,
  notes,
  hits: [],
  recent: [] as string[],
  templatesFolder: 'Templates',
  canCreate: true,
};
const ids = (o: ReturnType<typeof paletteOptions>['titleOptions']) =>
  o.map((x) =>
    x.kind === 'note' ? x.note.id : x.kind === 'template' ? `tpl:${x.note.id}` : x.kind,
  );

describe('palette options', () => {
  it('lists recent notes first when the query is empty', () => {
    const { titleOptions } = paletteOptions({ ...base, query: '', recent: ['c', 'gone', 'b'] });
    expect(ids(titleOptions).slice(0, 3)).toEqual(['c', 'b', 'a']);
  });

  it('">" switches to templates: new note from each template in the templates folder', () => {
    expect(isCommandQuery('> mee')).toBe(true);
    expect(isCommandQuery('meet')).toBe(false);
    expect(ids(paletteOptions({ ...base, query: '>' }).titleOptions)).toEqual(['tpl:t1', 'tpl:t2']);
    expect(ids(paletteOptions({ ...base, query: '>mee' }).titleOptions)).toEqual(['tpl:t2']);
  });

  it('offers no templates to viewers', () => {
    expect(paletteOptions({ ...base, canCreate: false, query: '>' }).titleOptions).toEqual([]);
  });

  it('still offers "create" for an unknown title', () => {
    expect(ids(paletteOptions({ ...base, query: 'Delta' }).titleOptions)).toContain('create');
  });
});
