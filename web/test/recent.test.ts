import type { NoteMeta } from '@notes/core';
import { describe, expect, it } from 'vitest';
import {
  liveNotes,
  loadRecent,
  pushRecent,
  RECENT_MAX,
  recentKey,
  togglePin,
  withRecentFirst,
} from '../src/recent';

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}
const n = (id: string, title = id): NoteMeta => ({
  id,
  path: `${title}.md`,
  title,
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: '',
});

describe('recent notes', () => {
  it('keeps the last 15 opened ids per vault, newest first, without duplicates', () => {
    const s = memory();
    expect(recentKey('v1')).toBe('notes.recent.v1');
    for (let i = 0; i < 20; i++) pushRecent(s, 'v1', `n${i}`);
    pushRecent(s, 'v1', 'n10');
    const list = loadRecent(s, 'v1');
    expect(RECENT_MAX).toBe(15);
    expect(list).toHaveLength(15);
    expect(list.slice(0, 3)).toEqual(['n10', 'n19', 'n18']);
    expect(list.filter((x) => x === 'n10')).toHaveLength(1);
    expect(loadRecent(s, 'v2')).toEqual([]);
  });

  it('survives junk in storage', () => {
    const s = memory();
    s.setItem('notes.recent.v', '{"x":1}');
    expect(loadRecent(s, 'v')).toEqual([]);
    s.setItem('notes.recent.v', 'nope');
    expect(loadRecent(s, 'v')).toEqual([]);
  });

  it('drops ids that are no longer in the tree, keeping order', () => {
    expect(liveNotes(['b', 'gone', 'a'], [n('a'), n('b')]).map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('puts recent notes first for an empty switcher query', () => {
    const notes = [n('a'), n('b'), n('c'), n('d')];
    expect(withRecentFirst(notes, ['c', 'x', 'a']).map((x) => x.id)).toEqual(['c', 'a', 'b', 'd']);
  });
});

describe('pins', () => {
  it('toggles a note in or out of the pin list, appending new pins', () => {
    expect(togglePin(['a'], 'b')).toEqual(['a', 'b']);
    expect(togglePin(['a', 'b'], 'a')).toEqual(['b']);
  });
});
