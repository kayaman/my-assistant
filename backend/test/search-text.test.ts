import { describe, expect, it } from 'vitest';
import { fold, makeSnippet, plainText } from '../src/search/text';

const marked = (s: { snippet: string; highlights: [number, number][] }) =>
  s.highlights.map(([a, b]) => s.snippet.slice(a, b));

describe('fold', () => {
  it('lowercases and strips diacritics without changing the length', () => {
    expect(fold('Ação Café')).toBe('acao cafe');
    expect(fold('Ação Café')).toHaveLength('Ação Café'.length);
  });
});

describe('plainText', () => {
  it('drops markdown syntax but keeps the words', () => {
    const md = [
      '---',
      'tags: [x]',
      '---',
      '# Title',
      '',
      'Some **bold** and _it_ text with [a link](https://example.com) and [[Other note|alias]].',
      '- item `code`',
      '> quote',
      '```js',
      'const x = 1;',
      '```',
      '![[diagram.png]] #tag',
    ].join('\n');
    expect(plainText(md)).toBe(
      'Title Some bold and it text with a link and alias. item code quote const x = 1; diagram.png #tag',
    );
  });
});

describe('makeSnippet', () => {
  it('centres ~160 chars on the first match, with ellipses and highlight offsets', () => {
    const before = 'lorem ipsum '.repeat(30);
    const after = ' dolor sit amet'.repeat(30);
    const text = `${before}the Zebra crossing${after}`;
    const s = makeSnippet(text, ['zebra']);
    expect(s.snippet.length).toBeLessThanOrEqual(162);
    expect(s.snippet.startsWith('…')).toBe(true);
    expect(s.snippet.endsWith('…')).toBe(true);
    expect(marked(s)).toEqual(['Zebra']);
    // The match is not glued to either edge.
    expect(s.highlights[0]![0]).toBeGreaterThan(20);
  });

  it('highlights every occurrence of every matched term inside the snippet, sorted', () => {
    const s = makeSnippet('Café notes: the cafe opens at 8. Notes are free.', ['cafe', 'notes']);
    expect(s.snippet).toBe('Café notes: the cafe opens at 8. Notes are free.');
    expect(marked(s)).toEqual(['Café', 'notes', 'cafe', 'Notes']);
    expect(s.highlights).toEqual([
      [0, 4],
      [5, 10],
      [16, 20],
      [33, 38],
    ]);
  });

  it('matches whole words only', () => {
    const s = makeSnippet('cart is not art; art is here', ['art']);
    expect(s.highlights).toEqual([
      [12, 15],
      [17, 20],
    ]);
  });

  it('falls back to the start of the text when no term occurs in it', () => {
    const text = 'word '.repeat(100);
    const s = makeSnippet(text, ['missing']);
    expect(s.snippet.startsWith('word')).toBe(true);
    expect(s.snippet.endsWith('…')).toBe(true);
    expect(s.highlights).toEqual([]);
  });

  it('handles empty text', () => {
    expect(makeSnippet('', ['x'])).toEqual({ snippet: '', highlights: [] });
  });
});
