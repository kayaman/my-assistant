import type { TreeFile } from '@notes/core';
import { describe, expect, it } from 'vitest';
import {
  checkPinSpace,
  filesUnder,
  pinState,
  togglePin,
  wantedFiles,
} from '../src/offline/attachments';

const f = (id: string, folder: string, size = 10): TreeFile => ({
  id,
  name: `${id}.png`,
  folder,
  size,
  contentType: 'image/png',
});
const files = [f('a', ''), f('b', 'Trip'), f('c', 'Trip/Day 1'), f('d', 'trips'), f('e', 'Work')];

describe('files under a folder', () => {
  it('includes subfolders, case-insensitively, but not look-alike siblings', () => {
    expect(filesUnder(files, 'trip').map((x) => x.id)).toEqual(['b', 'c']);
    expect(filesUnder(files, 'Trip/Day 1').map((x) => x.id)).toEqual(['c']);
  });
  it("'' is the whole vault", () => {
    expect(filesUnder(files, '').map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('wanted files', () => {
  it('is every file under any pinned folder, once', () => {
    expect(wantedFiles(files, ['Trip', 'Trip/Day 1', 'Work']).map((x) => x.id)).toEqual([
      'b',
      'c',
      'e',
    ]);
    expect(wantedFiles(files, [])).toEqual([]);
  });
});

describe('pin state of a folder', () => {
  it('pinned itself, kept through an ancestor, or not', () => {
    expect(pinState(['Trip'], 'trip')).toEqual({ pinned: true });
    expect(pinState(['Trip'], 'Trip/Day 1')).toEqual({ pinned: true, via: 'Trip' });
    expect(pinState([''], 'Work')).toEqual({ pinned: true, via: '' });
    expect(pinState(['Trip'], 'Work')).toEqual({ pinned: false });
  });
  it('toggling adds or removes the folder itself', () => {
    expect(togglePin(['Trip'], 'Work')).toEqual(['Trip', 'Work']);
    expect(togglePin(['Trip', 'Work'], 'trip')).toEqual(['Work']);
  });
});

describe('room for a pin', () => {
  it('counts only bytes not held yet and refuses what would not fit', () => {
    const held = new Set(['b']);
    const ok = checkPinSpace(files, held, 'Trip', { quota: 1000, usage: 980 });
    expect(ok).toEqual({ ok: true, needed: 10 });
    const no = checkPinSpace(files, held, 'Trip', { quota: 1000, usage: 995 });
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.message).toMatch(/10 B.*5 B/);
  });
  it('allows the pin when the browser gives no estimate', () => {
    expect(checkPinSpace(files, new Set(), '', undefined)).toEqual({ ok: true, needed: 50 });
  });
});
