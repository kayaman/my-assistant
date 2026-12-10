import type { NoteMeta, TreeFile } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import {
  folderDeleteSummary,
  restoreFolderContents,
  trashFolder,
} from '../src/workspace/folderDelete';

const n = (id: string, path: string) => ({ id, path, title: id }) as NoteMeta;
const f = (id: string, folder: string) => ({ id, name: `${id}.png`, folder }) as TreeFile;

describe('deleting a folder with what is in it', () => {
  it('says what goes to the trash', () => {
    expect(folderDeleteSummary({ notes: [], files: [], folders: ['A'] })).toBe(
      'The empty folder “A” will be removed.',
    );
    expect(
      folderDeleteSummary({
        notes: [n('a', 'A/a.md'), n('b', 'A/B/b.md')],
        files: [f('p', 'A')],
        folders: ['A/B', 'A'],
      }),
    ).toBe('“A” and everything in it go to the trash: 2 notes, 1 attachment and 1 subfolder.');
    expect(folderDeleteSummary({ notes: [n('a', 'A/a.md')], files: [], folders: ['A'] })).toBe(
      '“A” and everything in it go to the trash: 1 note.',
    );
  });

  it('trashes notes and files, then removes the folders deepest first', async () => {
    const order: string[] = [];
    const r = await trashFolder(
      { notes: [n('a', 'A/a.md')], files: [f('p', 'A/B')], folders: ['A/B', 'A'] },
      {
        trashNote: async (x) => (order.push(`note ${x.id}`), 'ok'),
        trashFile: async (x) => void order.push(`file ${x.id}`),
        deleteFolder: async (p) => void order.push(`folder ${p}`),
      },
    );
    expect(order).toEqual(['note a', 'file p', 'folder A/B', 'folder A']);
    expect(r).toEqual({
      notes: [n('a', 'A/a.md')],
      files: [f('p', 'A/B')],
      kept: [],
      folderGone: true,
    });
  });

  it('keeps a note that changed meanwhile, and the folders that still hold it', async () => {
    const deleteFolder = vi.fn(async (p: string) => {
      if (p === 'A') throw Object.assign(new Error('not empty'), { status: 409 });
    });
    const r = await trashFolder(
      { notes: [n('a', 'A/a.md'), n('b', 'A/B/b.md')], files: [], folders: ['A/B', 'A'] },
      {
        trashNote: async (x) => (x.id === 'a' ? 'kept' : 'ok'),
        trashFile: async () => {},
        deleteFolder,
      },
    );
    expect(r.kept.map((x) => x.id)).toEqual(['a']);
    expect(r.notes.map((x) => x.id)).toEqual(['b']);
    expect(r.folderGone).toBe(false);
    expect(deleteFolder).toHaveBeenCalledTimes(2);
  });

  it('stops at an error other than a folder still holding something', async () => {
    await expect(
      trashFolder(
        { notes: [], files: [f('p', 'A')], folders: ['A'] },
        {
          trashNote: async () => 'ok',
          trashFile: async () => {
            throw new Error('offline');
          },
          deleteFolder: async () => {},
        },
      ),
    ).rejects.toThrow('offline');
  });
});

describe('undoing a folder delete', () => {
  it('restores the notes, recreates the folders outermost first, then restores the files into them', async () => {
    const order: string[] = [];
    await restoreFolderContents(
      { notes: [n('a', 'A/a.md')], files: [f('p', 'A/B')] },
      ['A/B/C', 'A/B', 'A'],
      {
        restoreNote: async (x) => void order.push(`note ${x.id}`),
        createFolder: async (p) => {
          order.push(`folder ${p}`);
          if (p === 'A') throw Object.assign(new Error('exists'), { status: 409 });
        },
        restoreFile: async (x) => void order.push(`file ${x.id}`),
      },
    );
    expect(order).toEqual(['note a', 'folder A', 'folder A/B', 'folder A/B/C', 'file p']);
  });
});
