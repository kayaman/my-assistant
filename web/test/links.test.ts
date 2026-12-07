import type { NoteMeta } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { newNotePathFor, parseWikilink, resolveWikilink } from '../src/links';

const n = (id: string, path: string): NoteMeta => ({
  id,
  path,
  title: path.split('/').pop()!.replace(/\.md$/, ''),
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: '',
});

const notes = [
  n('a', 'Ideas.md'),
  n('b', 'Projects/Notes App.md'),
  n('c', 'Archive/2025/Notes App.md'),
  n('d', 'Projects/deep/Plan.md'),
];

describe('parseWikilink', () => {
  it('splits alias and heading off the target', () => {
    expect(parseWikilink('Notes App')).toEqual({ target: 'Notes App' });
    expect(parseWikilink('Notes App|the app')).toEqual({ target: 'Notes App', alias: 'the app' });
    expect(parseWikilink('Notes App#Goals|g')).toEqual({
      target: 'Notes App',
      heading: 'Goals',
      alias: 'g',
    });
    expect(parseWikilink('  spaced  ')).toEqual({ target: 'spaced' });
  });
});

describe('resolveWikilink', () => {
  it('matches titles case-insensitively', () => {
    expect(resolveWikilink('ideas', notes)?.id).toBe('a');
    expect(resolveWikilink('IDEAS', notes)?.id).toBe('a');
  });

  it('follows the @notes/core tie-break when several notes share a title', () => {
    const hit = resolveWikilink('notes app', notes);
    expect(['b', 'c']).toContain(hit?.id);
  });

  it('resolves by path when the target contains a slash, with or without .md', () => {
    expect(resolveWikilink('Archive/2025/Notes App', notes)?.id).toBe('c');
    expect(resolveWikilink('archive/2025/notes app.md', notes)?.id).toBe('c');
    expect(resolveWikilink('Projects/deep/Plan', notes)?.id).toBe('d');
  });

  it('ignores alias and heading parts', () => {
    expect(resolveWikilink('Ideas#Top|x', notes)?.id).toBe('a');
  });

  it('returns undefined for missing targets', () => {
    expect(resolveWikilink('Nope', notes)).toBeUndefined();
    expect(resolveWikilink('Projects/Plan', notes)).toBeUndefined();
    expect(resolveWikilink('', notes)).toBeUndefined();
  });
});

describe('newNotePathFor', () => {
  it('creates title targets at the vault root and keeps explicit paths', () => {
    expect(newNotePathFor('New Idea')).toBe('New Idea.md');
    expect(newNotePathFor('Projects/Next|alias')).toBe('Projects/Next.md');
    expect(newNotePathFor('Already.md')).toBe('Already.md');
  });
});
