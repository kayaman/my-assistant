import { describe, expect, it } from 'vitest';
import { previewExcerpt } from '../src/index';

describe('previewExcerpt', () => {
  it('returns short plain text as it is', () => {
    expect(previewExcerpt('Just a line.', 240)).toBe('Just a line.');
  });

  it('strips frontmatter', () => {
    expect(previewExcerpt('---\ntags: [a]\ntitle: X\n---\nBody here.', 240)).toBe('Body here.');
  });

  it('strips heading markup but keeps the heading text', () => {
    expect(previewExcerpt('# Title\n\n## Part one\nText', 240)).toBe('Title. Part one. Text');
  });

  it('turns wikilinks into their label and drops embeds', () => {
    expect(previewExcerpt('See [[Alpha]] and [[Beta|the beta]] or [[Gamma#Intro]].', 240)).toBe(
      'See Alpha and the beta or Gamma › Intro.',
    );
    expect(previewExcerpt('Photo ![[cat.png]] here ![alt](x.png)', 240)).toBe('Photo here');
  });

  it('turns Markdown links into their text', () => {
    expect(previewExcerpt('Read [the docs](https://x.y) now', 240)).toBe('Read the docs now');
  });

  it('drops task markers, list bullets, quotes and emphasis', () => {
    expect(previewExcerpt('- [ ] buy milk\n- [x] done **bold** _it_ `code`\n> quoted', 240)).toBe(
      'buy milk. done bold it code. quoted',
    );
  });

  it('drops fenced code blocks', () => {
    expect(previewExcerpt('Before\n```js\nconst a = 1;\n```\nAfter', 240)).toBe('Before After');
  });

  it('collapses whitespace', () => {
    expect(previewExcerpt('a\n\n\n  b\t\tc', 240)).toBe('a b c');
  });

  it('cuts on a word boundary with an ellipsis', () => {
    const text = 'alpha beta gamma delta epsilon';
    expect(previewExcerpt(text, 14)).toBe('alpha beta…');
    expect(previewExcerpt(text, 14).length).toBeLessThanOrEqual(15);
  });

  it('cuts a single long word hard', () => {
    expect(previewExcerpt('abcdefghijklmnop', 5)).toBe('abcde…');
  });

  it('is empty for an empty or markup-only note', () => {
    expect(previewExcerpt('', 240)).toBe('');
    expect(previewExcerpt('---\na: 1\n---\n', 240)).toBe('');
  });

  it('ends headings and list items with a full stop so they do not run together', () => {
    expect(previewExcerpt('# Milestones\n1. Auth and vaults\n2. Notes API\n\nDone!', 240)).toBe(
      'Milestones. Auth and vaults. Notes API. Done!',
    );
    expect(previewExcerpt('## Why?\n- yes: really\n', 240)).toBe('Why? yes: really.');
    expect(previewExcerpt('# Head #\r\n***\r\nText', 240)).toBe('Head. Text');
  });
});
