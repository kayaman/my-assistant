import { describe, expect, it } from 'vitest';
import { resolveEmbed } from '../src/links';

const f = (folder: string, name: string) => ({ id: `${folder}/${name}`, name, folder });
const files = [
  f('', 'photo.jpg'),
  f('Trip', 'photo.jpg'),
  f('Trip/Day 1', 'map.png'),
  f('Work', 'map.png'),
  f('Work/Deep/Er', 'only.pdf'),
  f('A', 'dup.png'),
  f('B/C', 'dup.png'),
  f('Z', 'dup2.png'),
  f('Y', 'dup2.png'),
];
const r = (target: string, noteFolder: string) => resolveEmbed(target, noteFolder, files)?.id;

describe('resolveEmbed', () => {
  it('same folder first', () => expect(r('photo.jpg', 'Trip')).toBe('Trip/photo.jpg'));
  it('then the nearest ancestor', () =>
    expect(r('photo.jpg', 'Trip/Day 1')).toBe('Trip/photo.jpg'));
  it('then the root, so pre-M11b embeds keep working', () =>
    expect(r('photo.jpg', 'Home')).toBe('/photo.jpg'));
  it('then a unique match elsewhere', () =>
    expect(r('only.pdf', 'Trip')).toBe('Work/Deep/Er/only.pdf'));
  it('several elsewhere: shortest path wins', () => expect(r('dup.png', 'Q')).toBe('A/dup.png'));
  it('same depth: alphabetical', () => expect(r('dup2.png', 'Q')).toBe('Y/dup2.png'));
  it('ancestor beats a nearer-looking sibling', () =>
    expect(r('map.png', 'Trip/Day 1/Sub')).toBe('Trip/Day 1/map.png'));
  it('case-insensitive', () => expect(r('PHOTO.JPG', 'trip')).toBe('Trip/photo.jpg'));
  it('a path is exact from the vault root', () => {
    expect(r('Work/map.png', 'Trip/Day 1')).toBe('Work/map.png');
    expect(r('/Work/map.png', '')).toBe('Work/map.png');
    expect(r('Work/photo.jpg', '')).toBeUndefined();
  });
  it('drops |alias and #fragment', () => {
    expect(r('photo.jpg|300', 'Trip')).toBe('Trip/photo.jpg');
    expect(r('photo.jpg#page=2', 'Trip')).toBe('Trip/photo.jpg');
  });
  it('unknown and empty', () => {
    expect(r('nope.png', '')).toBeUndefined();
    expect(r('  ', '')).toBeUndefined();
  });
  it('a file without folder counts as root', () => {
    expect(resolveEmbed('x.png', 'A', [{ id: '1', name: 'x.png' }])?.id).toBe('1');
  });
});
