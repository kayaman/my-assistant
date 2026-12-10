import { describe, expect, it } from 'vitest';
import { checkFolderMove, isUnderFolder, remapPath } from '../src/paths';

describe('isUnderFolder', () => {
  it('matches the folder itself and anything below it, case-insensitively', () => {
    expect(isUnderFolder('A/b', 'a/B')).toBe(true);
    expect(isUnderFolder('A/b/c.md', 'a/b')).toBe(true);
    expect(isUnderFolder('A/bc/d.md', 'A/b')).toBe(false);
    expect(isUnderFolder('A', 'A/b')).toBe(false);
  });
  it('treats the root as containing everything', () => {
    expect(isUnderFolder('x.md', '')).toBe(true);
  });
});

describe('remapPath', () => {
  it('swaps the folder prefix and keeps the rest as written', () => {
    expect(remapPath('Projects/Old/Plan.md', 'projects/old', 'Archive/Old')).toBe(
      'Archive/Old/Plan.md',
    );
    expect(remapPath('Projects/Old', 'Projects/Old', 'Done')).toBe('Done');
    expect(remapPath('Projects/Old/sub/x.md', 'Projects/Old', 'Old')).toBe('Old/sub/x.md');
  });
  it('leaves paths outside the folder alone', () => {
    expect(remapPath('Projects/Older/x.md', 'Projects/Old', 'Done')).toBe('Projects/Older/x.md');
  });
});

describe('checkFolderMove', () => {
  it('accepts a move or a rename', () => {
    expect(checkFolderMove('a/b', 'c/b')).toBeUndefined();
    expect(checkFolderMove('a/b', 'a/B')).toBeUndefined(); // case-only rename
  });
  it('refuses the same path and moving into itself', () => {
    expect(checkFolderMove('a/b', 'a/b')).toBe('invalid_path');
    expect(checkFolderMove('a/b', 'a/b/c')).toBe('invalid_path');
    expect(checkFolderMove('a/b', 'A/B/c')).toBe('invalid_path');
  });
});
