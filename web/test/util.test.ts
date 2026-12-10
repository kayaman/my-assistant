import type { NoteMeta } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { fuzzyFilter } from '../src/fuzzy';
import { outline } from '../src/outline';
import { formatRoute, parseRoute } from '../src/route';
import { buildTree } from '../src/tree';

const n = (path: string, tags: string[] = []): NoteMeta => ({
  id: path,
  path,
  title: path.split('/').pop()!.replace(/\.md$/, ''),
  tags,
  version: 1,
  updatedAt: '',
  updatedBy: '',
});

describe('route', () => {
  it('round-trips vault and note ids', () => {
    expect(parseRoute('/v/abc/n/n1')).toEqual({ vaultId: 'abc', noteId: 'n1' });
    expect(parseRoute('/v/abc')).toEqual({ vaultId: 'abc' });
    expect(parseRoute('/')).toEqual({});
    expect(parseRoute('/callback')).toEqual({});
    expect(formatRoute({ vaultId: 'a b', noteId: 'x' })).toBe('/v/a%20b/n/x');
    expect(parseRoute(formatRoute({ vaultId: 'a b', noteId: 'x/y' }))).toEqual({
      vaultId: 'a b',
      noteId: 'x/y',
    });
    expect(formatRoute({})).toBe('/');
  });
});

describe('fuzzyFilter', () => {
  const notes = [n('Projects/Notes App.md'), n('Daily/2026-12-07.md'), n('Ideas.md')];
  it('matches subsequences of title or path, best first', () => {
    const r = fuzzyFilter('nap', notes);
    expect(r[0]?.path).toBe('Projects/Notes App.md');
    expect(fuzzyFilter('daily', notes).map((x) => x.path)).toEqual(['Daily/2026-12-07.md']);
    expect(fuzzyFilter('zzz', notes)).toEqual([]);
  });
  it('ranks a title prefix above a scattered match', () => {
    const r = fuzzyFilter('ide', notes);
    expect(r[0]?.path).toBe('Ideas.md');
  });
  it('returns everything for an empty query', () => {
    expect(fuzzyFilter('', notes)).toHaveLength(3);
  });
});

describe('outline', () => {
  it('lists ATX headings with level and position, skipping fenced code', () => {
    const body = '# One\ntext\n## Two\n```\n# not a heading\n```\n### Three ###\n#nope';
    expect(outline(body)).toEqual([
      { level: 1, text: 'One', line: 1 },
      { level: 2, text: 'Two', line: 3 },
      { level: 3, text: 'Three', line: 7 },
    ]);
  });
});

describe('buildTree', () => {
  it('nests folders and notes, folders first, alphabetical', () => {
    const t = buildTree(['Projects', 'Projects/deep', 'Empty'], [n('b.md'), n('Projects/a.md')]);
    expect(t.map((x) => x.name)).toEqual(['Empty', 'Projects', 'b']);
    const projects = t[1]!;
    expect(projects.kind).toBe('folder');
    if (projects.kind === 'folder') {
      expect(projects.children.map((x) => x.name)).toEqual(['deep', 'a']);
    }
  });
  it('puts the Prompts folder first at the root only', () => {
    const t = buildTree(['Archive', 'prompts', 'Archive/Prompts'], [n('Archive/Prompts/x.md')]);
    expect(t.map((x) => x.name)).toEqual(['prompts', 'Archive']);
    const archive = t[1]!;
    if (archive.kind === 'folder') expect(archive.children.map((x) => x.name)).toEqual(['Prompts']);
  });
  it('infers folders missing from the folder list', () => {
    const t = buildTree([], [n('x/y/z.md')]);
    expect(t[0]).toMatchObject({ kind: 'folder', path: 'x' });
  });
  it('merges folder casings into one node, preferring the folder list casing', () => {
    const t = buildTree(['Projects'], [n('projects/x.md')]);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ kind: 'folder', name: 'Projects', path: 'Projects' });
    if (t[0]?.kind === 'folder') expect(t[0].children.map((c) => c.name)).toEqual(['x']);
  });
  it('merges nested casings, using the first-seen name when no folder lists it', () => {
    const t = buildTree([], [n('A/b/one.md'), n('a/B/two.md')]);
    expect(t).toHaveLength(1);
    const a = t[0]!;
    expect(a).toMatchObject({ name: 'A', path: 'A' });
    if (a.kind !== 'folder') throw new Error('folder expected');
    expect(a.children).toHaveLength(1);
    expect(a.children[0]).toMatchObject({ name: 'b', path: 'A/b' });
    if (a.children[0]?.kind === 'folder') {
      expect(a.children[0].children.map((c) => c.name)).toEqual(['one', 'two']);
    }
  });
  it('filters by tag, keeping only folders that contain matches', () => {
    const t = buildTree(['A', 'B'], [n('A/one.md', ['work']), n('B/two.md')], 'work');
    expect(t.map((x) => x.name)).toEqual(['A']);
  });
  it('M11b: lists attachments in their folders, after the notes', () => {
    const file = (id: string, name: string, folder: string) => ({
      id,
      name,
      folder,
      size: 1,
      contentType: 'image/png',
    });
    const t = buildTree(['Trip'], [n('Trip/plan.md'), n('a.md')], undefined, [
      file('f1', 'b.png', 'trip'),
      file('f2', 'root.png', ''),
      file('f3', 'x.png', 'New/Deep'),
    ]);
    expect(t.map((x) => `${x.kind}:${x.name}`)).toEqual([
      'folder:New',
      'folder:Trip',
      'note:a',
      'file:root.png',
    ]);
    const trip = t[1];
    if (trip?.kind !== 'folder') throw new Error('folder expected');
    expect(trip.children.map((x) => `${x.kind}:${x.name}`)).toEqual(['note:plan', 'file:b.png']);
    expect(trip.children[1]).toMatchObject({ path: 'Trip/b.png', file: { id: 'f1' } });
    // A tag filter shows notes only.
    expect(
      buildTree(['Trip'], [n('Trip/plan.md', ['x'])], 'x', [file('f1', 'b.png', 'Trip')]),
    ).toHaveLength(1);
  });
});
