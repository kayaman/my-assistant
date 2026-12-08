import { describe, expect, it } from 'vitest';
import { minimalChange } from '../src/editor/minimalChange';

const apply = (a: string, c: { from: number; to: number; insert: string } | undefined) =>
  c ? a.slice(0, c.from) + c.insert + a.slice(c.to) : a;

describe('minimalChange (live update of the open note)', () => {
  it('touches only the part that differs, so a cursor elsewhere stays put', () => {
    const a = 'Title\n\nfirst line\nsecond line\n';
    const b = 'Title\n\nfirst line\nsecond line, edited elsewhere\n';
    const c = minimalChange(a, b);
    expect(c).toEqual({ from: 29, to: 29, insert: ', edited elsewhere' });
    expect(apply(a, c)).toBe(b);
  });

  it('handles deletions, replacements and identical texts', () => {
    expect(minimalChange('same', 'same')).toBeUndefined();
    for (const [a, b] of [
      ['abcdef', 'abef'],
      ['abc', 'xyz'],
      ['', 'new'],
      ['old', ''],
      ['aaa', 'aaaa'],
    ] as const) {
      expect(apply(a, minimalChange(a, b))).toBe(b);
    }
  });
});
