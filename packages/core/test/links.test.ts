import { describe, expect, it } from 'vitest';
import { resolveWikilink } from '../src/links';

const c = (...paths: string[]) => paths.map((path, i) => ({ id: `n${i}`, path }));

describe('resolveWikilink', () => {
  it('matches by title case-insensitively', () => {
    expect(resolveWikilink('hello', 'x.md', c('Hello.md'))).toBe('n0');
  });
  it('matches unicode titles', () => {
    expect(resolveWikilink('café NOTES', 'x.md', c('a/Café notes.md'))).toBe('n0');
  });
  it('returns undefined when nothing matches', () => {
    expect(resolveWikilink('nope', 'x.md', c('a.md'))).toBeUndefined();
    expect(resolveWikilink('a', 'x.md', [])).toBeUndefined();
  });
  it('matches by full path when target has a slash, .md optional', () => {
    const cands = c('a/x.md', 'b/x.md');
    expect(resolveWikilink('b/x', 'a/y.md', cands)).toBe('n1');
    expect(resolveWikilink('B/X.md', 'a/y.md', cands)).toBe('n1');
    expect(resolveWikilink('c/x', 'a/y.md', cands)).toBeUndefined();
  });
  it('a slash target does not fall back to title matching', () => {
    expect(resolveWikilink('z/x', 'a/y.md', c('a/x.md'))).toBeUndefined();
  });
  it('normalizes Windows separators and leading slashes in the target', () => {
    expect(resolveWikilink('\\b\\x', 'a/y.md', c('a/x.md', 'b/x.md'))).toBe('n1');
  });
  it('baseline picks the first by path sort among title ties', () => {
    expect(resolveWikilink('x', 'root.md', c('b/x.md', 'a/x.md'))).toBe('n1');
  });
  it('does not mutate candidates', () => {
    const cands = c('b/x.md', 'a/x.md');
    resolveWikilink('x', 'root.md', cands);
    expect(cands.map((n) => n.path)).toEqual(['b/x.md', 'a/x.md']);
  });

  // TODO(user): un-skip whichever tie-break you implement in links.ts.
  it.skip('same-folder-wins: prefers the note next to the linking note', () => {
    const cands = c('a/x.md', 'b/x.md');
    expect(resolveWikilink('x', 'b/source.md', cands)).toBe('n1');
  });
  it.skip('shortest-path-wins: prefers the note closest to the vault root', () => {
    const cands = c('a/deep/x.md', 'z/x.md');
    expect(resolveWikilink('x', 'other/source.md', cands)).toBe('n1');
  });
});
