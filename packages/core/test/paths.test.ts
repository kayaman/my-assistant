import { describe, expect, it } from 'vitest';
import {
  ancestorFolders,
  FILES_FOLDER,
  isNotePath,
  normalizePath,
  parentFolder,
  pathKey,
  titleFromPath,
  uploadFolder,
} from '../src/paths';

describe('normalizePath', () => {
  it('trims, collapses and strips slashes', () => {
    expect(normalizePath('  /a//b///c.md/ ')).toBe('a/b/c.md');
  });
  it('converts Windows separators', () => {
    expect(normalizePath('a\\b\\c.md')).toBe('a/b/c.md');
    expect(normalizePath('a\\/b')).toBe('a/b');
  });
  it('removes . segments', () => {
    expect(normalizePath('./a/./b.md')).toBe('a/b.md');
  });
  it('does not change case', () => {
    expect(normalizePath('Café/Notes.MD')).toBe('Café/Notes.MD');
  });
  it('trims whitespace around segments', () => {
    expect(normalizePath(' a / b.md ')).toBe('a/b.md');
  });
  it('allows dots inside names', () => {
    expect(normalizePath('a/b.c.md')).toBe('a/b.c.md');
  });
  it.each([
    ['..', 'dotdot'],
    ['a/../b', 'dotdot mid'],
    ['a\\..\\b', 'dotdot windows'],
    ['', 'empty'],
    ['   ', 'blank'],
    ['/', 'only slash'],
    ['./.', 'only dots'],
    ['a/ /b', 'blank segment'],
    ['.hidden/a.md', 'dot dir'],
    ['a/.env', 'dot file'],
    ['a/b:c.md', 'colon'],
    ['a/b*.md', 'star'],
    ['a/b?.md', 'question'],
    ['a/"b".md', 'quote'],
    ['a/<b>.md', 'angle'],
    ['a/b|c.md', 'pipe'],
    ['a/b\u0000.md', 'nul'],
    ['a/b\tc.md', 'tab'],
    ['a/b\u007f.md', 'del'],
  ])('rejects %j (%s)', (input) => {
    expect(() => normalizePath(input)).toThrow('invalid path');
  });
});

describe('isNotePath', () => {
  it('accepts .md case-insensitively', () => {
    expect(isNotePath('a/b.md')).toBe(true);
    expect(isNotePath('a/b.MD')).toBe(true);
  });
  it('rejects other extensions and empty basenames', () => {
    expect(isNotePath('a/b.txt')).toBe(false);
    expect(isNotePath('a/b')).toBe(false);
    expect(isNotePath('a/.md')).toBe(false);
    expect(isNotePath('.md')).toBe(false);
    expect(isNotePath('a/ .md')).toBe(false);
  });
});

describe('titleFromPath', () => {
  it('strips the folder and .md', () => {
    expect(titleFromPath('a/b/Hello world.md')).toBe('Hello world');
    expect(titleFromPath('Café notes.md')).toBe('Café notes');
    expect(titleFromPath('x/Y.MD')).toBe('Y');
  });
  it('keeps other extensions and inner dots', () => {
    expect(titleFromPath('a/pic.png')).toBe('pic.png');
    expect(titleFromPath('a/v1.2.md')).toBe('v1.2');
  });
});

describe('parentFolder / ancestorFolders', () => {
  it('root level', () => {
    expect(parentFolder('a.md')).toBe('');
    expect(ancestorFolders('a.md')).toEqual([]);
  });
  it('nested', () => {
    expect(parentFolder('a/b/c.md')).toBe('a/b');
    expect(ancestorFolders('a/b/c.md')).toEqual(['a', 'a/b']);
    expect(ancestorFolders('a/b')).toEqual(['a']);
  });
});

describe('pathKey', () => {
  it('lowercases', () => {
    expect(pathKey('Café/Notes.MD')).toBe('café/notes.md');
  });
});

describe('uploadFolder', () => {
  it("is the note's folder; the top level and nothing open mean Files/", () => {
    expect(FILES_FOLDER).toBe('Files');
    expect(uploadFolder('Trip/Day 1')).toBe('Trip/Day 1');
    expect(uploadFolder('')).toBe('Files');
    expect(uploadFolder(undefined)).toBe('Files');
  });
});
