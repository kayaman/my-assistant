import { describe, expect, it } from 'vitest';
import {
  emptyTrail,
  TRAIL_MAX,
  trailActivate,
  trailAppend,
  trailClose,
  trailFollow,
  trailFresh,
  trailLayout,
  trailOpen,
  trailParse,
  trailRemove,
  trailReplace,
  trailSwapId,
  trailSync,
} from '../src/trail';

const T = (ids: string, active: number, win: number) => ({ ids: ids.split(''), active, win });

describe('trail', () => {
  it('starts fresh with one active column', () => {
    expect(trailFresh('a')).toEqual(T('a', 0, 0));
  });

  it('follows a link into a new column beside the one it came from', () => {
    expect(trailFollow(T('a', 0, 0), 0, 'b')).toEqual(T('ab', 1, 0));
    expect(trailFollow(T('ab', 1, 0), 1, 'c')).toEqual(T('abc', 2, 1));
  });

  it('drops the columns after the one the link was followed from', () => {
    expect(trailFollow(T('abcd', 3, 2), 1, 'x')).toEqual(T('abx', 2, 1));
  });

  it('activates a note that is already in the trail instead of opening it twice', () => {
    expect(trailFollow(T('abcd', 3, 2), 3, 'a')).toEqual(T('abcd', 0, 0));
    expect(trailFollow(T('abcd', 3, 2), 3, 'c')).toEqual(T('abcd', 2, 2));
  });

  it('keeps the open pair still when the other open column is activated', () => {
    expect(trailActivate(T('abcd', 3, 2), 2)).toEqual(T('abcd', 2, 2));
    expect(trailActivate(T('abcd', 2, 2), 3)).toEqual(T('abcd', 3, 2));
  });

  it('moves the open pair only as far as needed to show the active column', () => {
    expect(trailActivate(T('abcd', 3, 2), 0)).toEqual(T('abcd', 0, 0));
    expect(trailActivate(T('abcd', 0, 0), 2)).toEqual(T('abcd', 2, 1));
    expect(trailActivate(T('abcd', 1, 1), 9)).toEqual(T('abcd', 1, 1));
  });

  it('appends beside without dropping anything', () => {
    expect(trailAppend(T('ab', 0, 0), 'c')).toEqual(T('abc', 2, 1));
    expect(trailAppend(T('abc', 2, 1), 'a')).toEqual(T('abc', 0, 0));
    expect(trailAppend(emptyTrail, 'a')).toEqual(T('a', 0, 0));
  });

  it('never grows past the maximum; the oldest column goes', () => {
    let t = trailFresh('0');
    for (let i = 1; i <= TRAIL_MAX + 2; i++) t = trailFollow(t, t.active, String(i));
    expect(t.ids).toHaveLength(TRAIL_MAX);
    expect(t.ids[0]).toBe('3');
    expect(t.active).toBe(TRAIL_MAX - 1);
    expect(t.win).toBe(TRAIL_MAX - 2);
  });

  it('replaces a column and drops what came after it', () => {
    expect(trailReplace(T('abcd', 1, 1), 1, 'x')).toEqual(T('ax', 1, 0));
    expect(trailReplace(T('a', 0, 0), 0, 'x')).toEqual(T('x', 0, 0));
    expect(trailReplace(T('abc', 2, 1), 2, 'a')).toEqual(T('abc', 0, 0));
  });

  it('closes a column and keeps the active note active', () => {
    expect(trailClose(T('abcd', 3, 2), 3)).toEqual(T('abc', 2, 1));
    expect(trailClose(T('abcd', 3, 2), 0)).toEqual(T('bcd', 2, 1));
    expect(trailClose(T('abcd', 1, 1), 1)).toEqual(T('acd', 0, 0));
    expect(trailClose(T('abc', 0, 0), 0)).toEqual(T('bc', 0, 0));
    expect(trailClose(T('a', 0, 0), 0)).toEqual(emptyTrail);
  });

  it('removes a trashed note and swaps a temporary id', () => {
    expect(trailRemove(T('abc', 2, 1), 'b')).toEqual(T('ac', 1, 0));
    expect(trailRemove(T('abc', 2, 1), 'z')).toEqual(T('abc', 2, 1));
    expect(trailSwapId(T('abc', 2, 1), 'c', 'x')).toEqual(T('abx', 2, 1));
    expect(trailSwapId(T('abc', 2, 1), 'c', 'a')).toEqual(T('ab', 1, 0));
  });

  it('follows the route: known notes are activated, unknown ones start over', () => {
    expect(trailSync(T('abc', 2, 1), 'a')).toEqual(T('abc', 0, 0));
    expect(trailSync(T('abc', 2, 1), 'z')).toEqual(T('z', 0, 0));
    expect(trailSync(T('abc', 2, 1), undefined)).toEqual(emptyTrail);
  });

  it('lays out one column on phones and tablets and two on desktops', () => {
    expect(trailLayout(390)).toBe('phone');
    expect(trailLayout(700)).toBe('tablet');
    expect(trailLayout(1199)).toBe('tablet');
    expect(trailLayout(1200)).toBe('desktop');
    expect(trailOpen(T('abcd', 3, 2), 'phone')).toEqual([3]);
    expect(trailOpen(T('abcd', 3, 2), 'tablet')).toEqual([3]);
    expect(trailOpen(T('abcd', 3, 2), 'desktop')).toEqual([2, 3]);
    expect(trailOpen(T('a', 0, 0), 'desktop')).toEqual([0]);
    expect(trailOpen(emptyTrail, 'desktop')).toEqual([]);
  });

  it('parses stored trails defensively', () => {
    expect(trailParse({ ids: ['a', 'b', 'a', 3, ''], active: 7, win: -2 })).toEqual(T('ab', 1, 0));
    expect(trailParse(null)).toEqual(emptyTrail);
    expect(trailParse({ ids: 'ab' })).toEqual(emptyTrail);
    expect(trailParse({ ids: ['a', 'b', 'c'], active: 0, win: 1 })).toEqual(T('abc', 0, 0));
  });
});
