import { describe, expect, it } from 'vitest';
import { frontmatterField, splitNoteFrontmatter } from '../src/markdown';

describe('splitNoteFrontmatter', () => {
  it('splits a leading --- block from the body', () => {
    const r = splitNoteFrontmatter('---\ndescription: Hi\ntags: [a]\n---\nBody\nmore');
    expect(r.front).toEqual(['description: Hi', 'tags: [a]']);
    expect(r.body).toBe('Body\nmore');
  });
  it('leaves text without frontmatter whole', () => {
    expect(splitNoteFrontmatter('Just text\n---\nx')).toEqual({
      front: [],
      body: 'Just text\n---\nx',
    });
  });
  it('treats an unterminated block as body', () => {
    expect(splitNoteFrontmatter('---\na: b').front).toEqual([]);
  });
});

describe('frontmatterField', () => {
  it('reads a scalar, any key case, unquoted', () => {
    const front = ['Description: "Draft a job application"', 'other: x'];
    expect(frontmatterField(front, 'description')).toBe('Draft a job application');
  });
  it('is undefined when missing or empty', () => {
    expect(frontmatterField(['a: b'], 'description')).toBeUndefined();
    expect(frontmatterField(['description:'], 'description')).toBeUndefined();
  });
});
