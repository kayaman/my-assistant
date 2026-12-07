import { describe, expect, it } from 'vitest';
import { parseNote } from '../src/markdown';

const links = (md: string) => parseNote(md).links;
const tags = (md: string) => parseNote(md).tags;

describe('parseNote links', () => {
  it('parses plain, alias, heading, heading+alias', () => {
    expect(links('[[A]] [[B|bee]] [[C#Intro]] [[D#Sec|dee]]')).toEqual([
      { target: 'A' },
      { target: 'B', alias: 'bee' },
      { target: 'C', heading: 'Intro' },
      { target: 'D', heading: 'Sec', alias: 'dee' },
    ]);
  });
  it('counts embeds with the target as written', () => {
    expect(links('![[pic.png]]')).toEqual([{ target: 'pic.png' }]);
  });
  it('trims target and drops trailing .md', () => {
    expect(links('[[  Foo.md  ]] [[dir/Bar.MD|x]]')).toEqual([
      { target: 'Foo' },
      { target: 'dir/Bar', alias: 'x' },
    ]);
  });
  it('handles unicode and spaces', () => {
    expect(links('see [[Café notes]]')).toEqual([{ target: 'Café notes' }]);
  });
  it('dedupes by lowercased target+heading, keeping first', () => {
    expect(links('[[Foo]] [[foo|again]] [[Foo#H]] [[FOO#h]]')).toEqual([
      { target: 'Foo' },
      { target: 'Foo', heading: 'H' },
    ]);
  });
  it('ignores empty or malformed links', () => {
    expect(links('[[]] [[ ]] [[|x]] [[#h]] [[unclosed')).toEqual([]);
    expect(links('[single] [[a\nb]]')).toEqual([]);
  });
  it('ignores links in fenced code (backticks and tildes)', () => {
    const md = '[[A]]\n```\n[[B]]\n```\n~~~js\n[[C]]\n~~~\n[[D]]';
    expect(links(md).map((l) => l.target)).toEqual(['A', 'D']);
  });
  it('an unclosed fence swallows the rest', () => {
    expect(links('[[A]]\n```\n[[B]]').map((l) => l.target)).toEqual(['A']);
  });
  it('a shorter inner fence does not close a longer one', () => {
    const md = '````\n```\n[[B]]\n```\n````\n[[C]]';
    expect(links(md).map((l) => l.target)).toEqual(['C']);
  });
  it('ignores links in inline code', () => {
    expect(links('`[[A]]` [[B]] ``[[C]] ` x``')).toEqual([{ target: 'B' }]);
  });
});

describe('parseNote tags', () => {
  it('parses simple, nested, dashed tags lowercased and deduped', () => {
    expect(tags('#Tag and #nested/Tag and #tag-with_dash and #TAG')).toEqual([
      'tag',
      'nested/tag',
      'tag-with_dash',
    ]);
  });
  it('requires start of line or whitespace before #', () => {
    expect(tags('foo#bar a/#b (#c) x #d')).toEqual(['d']);
    expect(tags('#first\n\t#second')).toEqual(['first', 'second']);
  });
  it('rejects all-digit tags but keeps mixed', () => {
    expect(tags('#123 #2024/q1 #1a')).toEqual(['2024/q1', '1a']);
  });
  it('does not treat headings as tags', () => {
    expect(tags('# Title\n## x\n###### six\n#real')).toEqual(['real']);
  });
  it('heading line can still hold a later tag', () => {
    expect(tags('# Title #inline')).toEqual(['inline']);
  });
  it('supports unicode tags', () => {
    expect(tags('#café #日本')).toEqual(['café', '日本']);
  });
  it('ignores tags in code', () => {
    expect(tags('```\n#a\n```\n`#b` #c\n~~~\n#d\n~~~')).toEqual(['c']);
  });
  it('does not treat link headings as tags', () => {
    expect(tags('[[Note#Heading]]')).toEqual([]);
  });
  it('strips trailing slash or punctuation', () => {
    expect(tags('#a, #b. #c/ #d!')).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('parseNote frontmatter', () => {
  it('reads inline list', () => {
    expect(tags('---\ntags: [Alpha, "beta", #gamma]\n---\nbody #delta')).toEqual([
      'alpha',
      'beta',
      'gamma',
      'delta',
    ]);
  });
  it('reads block list', () => {
    expect(tags('---\ntitle: x\ntags:\n  - one\n  - Two/Sub\nother: y\n---\n#three')).toEqual([
      'one',
      'two/sub',
      'three',
    ]);
  });
  it('reads a comma/scalar value', () => {
    expect(tags('---\ntags: a, b\n---\n')).toEqual(['a', 'b']);
  });
  it('only at the very top', () => {
    expect(tags('\n---\ntags: [x]\n---\n')).toEqual([]);
  });
  it('unterminated frontmatter is ignored', () => {
    expect(tags('---\ntags: [x]\nno end')).toEqual([]);
  });
  it('does not parse links or hashtags from frontmatter body', () => {
    const r = parseNote('---\nnote: "[[A]] #notatag"\n---\n[[B]]');
    expect(r.links).toEqual([{ target: 'B' }]);
    expect(r.tags).toEqual([]);
  });
  it('handles CRLF', () => {
    expect(tags('---\r\ntags:\r\n  - a\r\n---\r\n#b\r\n')).toEqual(['a', 'b']);
  });
});
