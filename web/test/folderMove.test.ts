/** M12: the rules behind "Move to folder…", "Rename folder…" and drag-and-drop. */
import type { Job } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, NotFoundError, PathTakenError } from '../src/api';
import {
  dropRule,
  fileTargets,
  folderExists,
  folderMoveErrorText,
  movedNotePath,
  pickerFolders,
  prunePins,
  remapPins,
  renameTarget,
  runFolderMove,
} from '../src/folderMove';

describe('pickerFolders', () => {
  const folders = ['Work', 'Projects/2026', 'Projects', 'Projects/2026/Q1', 'Archive', 'projectsX'];

  it('lists the root first, then the folders alphabetically', () => {
    expect(pickerFolders(folders)).toEqual([
      '',
      'Archive',
      'Projects',
      'Projects/2026',
      'Projects/2026/Q1',
      'projectsX',
      'Work',
    ]);
  });

  it('hides the folder being moved and its whole subtree', () => {
    expect(pickerFolders(folders, 'Projects')).toEqual(['', 'Archive', 'projectsX', 'Work']);
    expect(pickerFolders(folders, 'projects/2026')).toEqual([
      '',
      'Archive',
      'Projects',
      'projectsX',
      'Work',
    ]);
  });

  it('adds folders only implied by note paths', () => {
    expect(pickerFolders([], undefined, ['Inbox/Today.md', 'Top.md'])).toEqual(['', 'Inbox']);
  });
});

describe('dropRule', () => {
  const note = { kind: 'note' as const, id: 'n1', path: 'Work/Plan.md', title: 'Plan' };
  const file = { kind: 'file' as const, id: 'f1', name: 'pic.png', folder: 'Work' };
  const folder = { kind: 'folder' as const, path: 'Work/Q1' };

  it('accepts a note, file or folder dropped on another folder or the root', () => {
    expect(dropRule(note, 'Archive')).toBe('ok');
    expect(dropRule(note, '')).toBe('ok');
    expect(dropRule(file, 'Archive')).toBe('ok');
    expect(dropRule(folder, '')).toBe('ok');
    expect(dropRule(folder, 'Archive')).toBe('ok');
  });

  it('a drop on the current folder is a no-op', () => {
    expect(dropRule(note, 'Work')).toBe('same');
    expect(dropRule(note, 'work')).toBe('same');
    expect(dropRule(file, 'Work')).toBe('same');
    expect(dropRule(folder, 'Work')).toBe('same');
    expect(dropRule({ kind: 'note', id: 'n2', path: 'Top.md', title: 'Top' }, '')).toBe('same');
  });

  it('refuses an attachment dropped on the vault root (files live in folders)', () => {
    expect(dropRule(file, '')).toBe('invalid');
    expect(dropRule({ ...file, folder: '' }, '')).toBe('invalid');
  });

  it('refuses a folder dropped on itself or inside its subtree', () => {
    expect(dropRule(folder, 'Work/Q1')).toBe('invalid');
    expect(dropRule(folder, 'work/q1/Deep')).toBe('invalid');
    // A sibling whose name starts the same is fine.
    expect(dropRule(folder, 'Work/Q10')).toBe('ok');
  });
});

describe('paths', () => {
  it('a note keeps its name in the new folder', () => {
    expect(movedNotePath('Work/Plan.md', 'Archive/2026')).toBe('Archive/2026/Plan.md');
    expect(movedNotePath('Work/Plan.md', '')).toBe('Plan.md');
  });

  it('a renamed folder stays in its parent', () => {
    expect(renameTarget('Projects/Old', 'New')).toBe('Projects/New');
    expect(renameTarget('Old', ' New ')).toBe('New');
    expect(() => renameTarget('Old', 'a/b')).toThrow(/slash/);
  });
});

describe('pins', () => {
  it('pins under the moved folder follow it', () => {
    expect(remapPins(['Work', 'Work/Q1', 'Other', ''], 'Work', 'Archive/Work')).toEqual([
      'Archive/Work',
      'Archive/Work/Q1',
      'Other',
      '',
    ]);
    expect(remapPins(['Other'], 'Work', 'X')).toEqual(['Other']);
  });

  it('a pinned folder gone from the tree is dropped; the vault pin stays', () => {
    const tree = {
      folders: ['Kept'],
      notes: [{ path: 'Implied/Note.md' }],
      files: [{ folder: 'FilesOnly/Deep' }],
    };
    expect(folderExists(tree, 'kept')).toBe(true);
    expect(folderExists(tree, 'Implied')).toBe(true);
    expect(folderExists(tree, 'FilesOnly')).toBe(true);
    expect(folderExists(tree, 'Gone')).toBe(false);
    expect(prunePins(['', 'Kept', 'Gone', 'Implied', 'FilesOnly/Deep'], tree)).toEqual([
      '',
      'Kept',
      'Implied',
      'FilesOnly/Deep',
    ]);
  });
});

describe('folderMoveErrorText', () => {
  it('explains each refusal', () => {
    expect(folderMoveErrorText(new PathTakenError(409, 'path_taken'), 'Archive/Work')).toBe(
      'There’s already a folder or note at “Archive/Work”.',
    );
    expect(folderMoveErrorText(new NotFoundError(404, 'folder_not_found'), 'X')).toBe(
      'This folder no longer exists. It may have been moved or deleted on another device.',
    );
    expect(folderMoveErrorText(new ApiError(400, 'invalid_path'), 'X')).toBe(
      'A folder can’t be moved into itself, and folder names can’t use : * ? " < > | or start with a dot.',
    );
    expect(folderMoveErrorText(new ApiError(409, 'job_running'), 'X')).toBe(
      'Another folder is being moved in this library. Try again when it’s done.',
    );
    const failed: Job = { id: 'j', kind: 'move', status: 'failed', createdAt: '', error: 'boom' };
    expect(folderMoveErrorText(failed, 'X')).toBe(
      'The folder couldn’t be moved (boom). Try again later.',
    );
  });
});

describe('runFolderMove', () => {
  const job = (status: Job['status']): Job => ({
    id: 'j1',
    kind: 'move',
    status,
    createdAt: '',
    from: 'A',
    to: 'B',
  });

  it('flushes first, starts the job and polls it to the end', async () => {
    const order: string[] = [];
    const statuses: Job['status'][] = ['running', 'done'];
    const api = {
      moveFolder: vi.fn(async () => {
        order.push('post');
        return { job: job('queued') };
      }),
      job: vi.fn(async () => {
        order.push('poll');
        return { job: job(statuses.shift() ?? 'done') };
      }),
    };
    const started = vi.fn();
    const done = await runFolderMove(api, 'v', 'A', 'B', {
      flush: async () => {
        order.push('flush');
        return true;
      },
      onStarted: started,
      sleep: async () => {},
    });
    expect(done.status).toBe('done');
    expect(order).toEqual(['flush', 'post', 'poll', 'poll']);
    expect(api.moveFolder).toHaveBeenCalledWith('v', 'A', 'B');
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('does not start while changes are still waiting to sync', async () => {
    const api = { moveFolder: vi.fn(), job: vi.fn() };
    await expect(runFolderMove(api, 'v', 'A', 'B', { flush: async () => false })).rejects.toThrow(
      'Some changes haven’t synced yet. Try again once they have.',
    );
    expect(api.moveFolder).not.toHaveBeenCalled();
  });

  it('refuses a move into itself without asking the server', async () => {
    const api = { moveFolder: vi.fn(), job: vi.fn() };
    await expect(
      runFolderMove(api, 'v', 'A', 'A/B', { flush: async () => true }),
    ).rejects.toMatchObject({ code: 'invalid_path' });
    expect(api.moveFolder).not.toHaveBeenCalled();
  });
});

describe('fileTargets', () => {
  it('the picker offers an attachment every folder but the vault root', () => {
    expect(fileTargets(['', 'Archive', 'Work'])).toEqual(['Archive', 'Work']);
  });
  it('with no folder at all, it offers Files/ (created on the move)', () => {
    expect(fileTargets([''])).toEqual(['Files']);
  });
});
