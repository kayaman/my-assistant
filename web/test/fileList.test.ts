import type { FileMeta, TreeFile } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { ApiError, NotFoundError, PathTakenError } from '../src/api';
import {
  fileFolders,
  folderLabel,
  inlineType,
  mergeFiles,
  moveErrorText,
  noteFolderOf,
} from '../src/files/fileList';

const meta = (id: string, folder: string, status: FileMeta['status'] = 'ready'): FileMeta => ({
  id,
  name: `${id}.png`,
  folder,
  size: 3,
  contentType: 'image/png',
  status,
  createdAt: '2026-12-09T00:00:00Z',
  createdBy: 'u1',
});
const tf = (id: string, folder: string): TreeFile => ({
  id,
  name: `${id}.png`,
  folder,
  size: 3,
  contentType: 'image/png',
});

describe('the vault’s file list', () => {
  it('prefers the tree’s files (held offline), adding pending uploads from the list', () => {
    const listed = [meta('a', 'Old'), meta('p', '', 'pending')];
    const out = mergeFiles([tf('a', 'New'), tf('b', '')], listed);
    expect(out?.map((f) => [f.id, f.folder, f.status])).toEqual([
      ['a', 'New', 'ready'],
      ['b', '', 'ready'],
      ['p', '', 'pending'],
    ]);
    // Full metadata from the list is kept where it has it.
    expect(out?.[0]?.createdBy).toBe('u1');
  });

  it('falls back to the list when the tree has no files (pre-M11b), and waits for both', () => {
    expect(mergeFiles(undefined, [meta('a', '')])?.map((f) => f.id)).toEqual(['a']);
    expect(mergeFiles([tf('a', '')], undefined)?.map((f) => f.id)).toEqual(['a']);
    expect(mergeFiles(undefined, undefined)).toBeUndefined();
  });

  it('reads a missing folder (pre-M11b item) as the root', () => {
    const old = { ...meta('a', ''), folder: undefined } as unknown as FileMeta;
    expect(mergeFiles(undefined, [old])?.[0]?.folder).toBe('');
  });
});

describe('folders of files', () => {
  it('lists the folders that hold files, root first, then alphabetically', () => {
    expect(
      fileFolders([meta('a', 'Trip'), meta('b', ''), meta('c', 'Art'), meta('d', 'Trip')]),
    ).toEqual(['', 'Art', 'Trip']);
  });
  it('labels the root', () => {
    expect(folderLabel('')).toBe('Library root');
    expect(folderLabel('Trip/Day 1')).toBe('Trip/Day 1');
  });
  it('a note’s folder from its path', () => {
    expect(noteFolderOf('Trip/Day 1/Plan.md')).toBe('Trip/Day 1');
    expect(noteFolderOf('Plan.md')).toBe('');
    expect(noteFolderOf(undefined)).toBe('');
  });
});

describe('move errors', () => {
  it('explains a taken name and a missing folder', () => {
    expect(moveErrorText(new PathTakenError(409, 'path_taken'), 'a.png', 'Trip')).toBe(
      '“Trip” already has a file named “a.png”.',
    );
    expect(moveErrorText(new PathTakenError(409, 'path_taken'), 'a.png', '')).toBe(
      'The library root already has a file named “a.png”.',
    );
    expect(moveErrorText(new NotFoundError(404, 'folder_not_found'), 'a.png', 'Trip')).toBe(
      'The folder “Trip” no longer exists.',
    );
    expect(moveErrorText(new ApiError(500, 'boom'), 'a.png', 'Trip')).toBe('500 boom');
  });
});

describe('inline type for a local copy', () => {
  it('keeps types a browser shows safely, and makes anything active a download', () => {
    expect(inlineType('image/png')).toBe('image/png');
    expect(inlineType('application/pdf')).toBe('application/pdf');
    expect(inlineType('IMAGE/SVG+XML')).toBe('application/octet-stream');
    expect(inlineType('text/html')).toBe('application/octet-stream');
    expect(inlineType('application/xhtml+xml')).toBe('application/octet-stream');
  });
});
