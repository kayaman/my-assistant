import { describe, expect, it } from 'vitest';
import type { NoteMeta, Tree, TreeFile } from '../src/api';
import { folderContents } from '../src/paths';

const n = (id: string, path: string) => ({ id, path }) as NoteMeta;
const f = (id: string, folder: string) => ({ id, name: `${id}.png`, folder }) as TreeFile;

describe('folderContents: what deleting a folder takes with it', () => {
  const tree: Tree = {
    folders: ['Trips', 'Trips/2026', 'Trips/2026/Empty', 'Tripsy', 'Work'],
    notes: [
      n('a', 'Trips/Plan.md'),
      n('b', 'Trips/2026/Rome.md'),
      n('c', 'Tripsy/x.md'),
      n('d', 'Other.md'),
      n('e', 'trips/Lower.md'),
    ],
    files: [f('p', 'Trips/2026'), f('q', 'Tripsy'), f('r', '')],
  };

  it('every note and file at any depth, case-insensitively, and nothing beside it', () => {
    const c = folderContents(tree, 'Trips');
    expect(c.notes.map((x) => x.id)).toEqual(['a', 'b', 'e']);
    expect(c.files.map((x) => x.id)).toEqual(['p']);
  });

  it('the folder and its subfolders, deepest first, so each is empty when deleted', () => {
    expect(folderContents(tree, 'Trips').folders).toEqual([
      'Trips/2026/Empty',
      'Trips/2026',
      'Trips',
    ]);
  });

  it('counts subfolders only implied by a note or a file path too', () => {
    const t: Tree = { folders: ['A'], notes: [n('x', 'A/B/C/n.md')], files: [f('y', 'A/D')] };
    expect(folderContents(t, 'A').folders).toEqual(['A/B/C', 'A/B', 'A/D', 'A']);
  });

  it('an empty folder holds only itself', () => {
    expect(folderContents(tree, 'Work')).toEqual({ notes: [], files: [], folders: ['Work'] });
  });
});
