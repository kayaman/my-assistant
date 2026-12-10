/** M13: the web shell's trail state (per vault, sessionStorage), read mode and the folder panel. */
import { trailFresh } from '@notes/core';
import { describe, expect, it } from 'vitest';
import {
  FOLDERS_KEY,
  loadFolders,
  loadReadSet,
  loadTrail,
  placeNote,
  READ_KEY,
  saveFolders,
  saveTrail,
  toggleReadSet,
  trailKey,
} from '../src/workspace/trail/trailStore';

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    map: m,
  };
}

describe('trail storage', () => {
  it('is kept per vault under notes.trail.<vaultId>', () => {
    const s = memory();
    saveTrail(s, 'v1', { ids: ['a', 'b'], active: 1, win: 0 });
    expect(trailKey('v1')).toBe('notes.trail.v1');
    expect(JSON.parse(s.map.get('notes.trail.v1') ?? '')).toEqual({
      ids: ['a', 'b'],
      active: 1,
      win: 0,
    });
    expect(loadTrail(s, 'v1')).toEqual({ ids: ['a', 'b'], active: 1, win: 0 });
    expect(loadTrail(s, 'v2')).toEqual({ ids: [], active: -1, win: 0 });
  });

  it('drops junk and survives a missing or broken storage', () => {
    expect(loadTrail(memory({ 'notes.trail.v': 'not json' }), 'v').ids).toEqual([]);
    expect(loadTrail(memory({ 'notes.trail.v': '{"ids":[1,"a","a"]}' }), 'v').ids).toEqual(['a']);
    expect(loadTrail(undefined, 'v').ids).toEqual([]);
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(loadTrail(throwing, 'v').ids).toEqual([]);
    expect(() => saveTrail(throwing, 'v', trailFresh('a'))).not.toThrow();
  });
});

describe('placeNote: where a note opens', () => {
  const t = { ids: ['a', 'b', 'c'], active: 1, win: 0 };

  it('from outside a column (tree, palette, tasks, new note): a fresh trail', () => {
    expect(placeNote(t, 'x', {})).toEqual(trailFresh('x'));
  });

  it('a link in column i follows from it, dropping the columns after it', () => {
    expect(placeNote(t, 'x', { from: 0 })).toEqual({ ids: ['a', 'x'], active: 1, win: 0 });
  });

  it('shift-click replaces the column the link is in', () => {
    expect(placeNote(t, 'x', { from: 1, shift: true })).toEqual({
      ids: ['a', 'x'],
      active: 1,
      win: 0,
    });
  });

  it('open beside appends, keeping every column', () => {
    expect(placeNote(t, 'x', { beside: true })).toEqual({
      ids: ['a', 'b', 'c', 'x'],
      active: 3,
      win: 2,
    });
    expect(placeNote(t, 'x', { from: 0, beside: true }).ids).toEqual(['a', 'b', 'c', 'x']);
  });
});

describe('read mode, per note for the session', () => {
  it('toggles a note id and round-trips through notes.read', () => {
    const s = memory();
    expect(READ_KEY).toBe('notes.read');
    let set = loadReadSet(s);
    expect(set.size).toBe(0);
    set = toggleReadSet(s, set, 'n1');
    expect(set.has('n1')).toBe(true);
    expect(loadReadSet(s).has('n1')).toBe(true);
    set = toggleReadSet(s, set, 'n1');
    expect(loadReadSet(s).has('n1')).toBe(false);
    expect(loadReadSet(memory({ 'notes.read': '{"x":1}' })).size).toBe(0);
  });
});

describe('folder panel, remembered per device', () => {
  it('defaults to open and round-trips through notes.folders', () => {
    const s = memory();
    expect(FOLDERS_KEY).toBe('notes.folders');
    expect(loadFolders(s)).toBe(true);
    saveFolders(s, false);
    expect(loadFolders(s)).toBe(false);
    expect(loadFolders(undefined)).toBe(true);
  });
});
