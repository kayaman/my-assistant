import { describe, expect, it } from 'vitest';
import { embedNames } from '../src/markdown';

describe('embedNames', () => {
  it('lists `![[name]]` targets in order, alias and heading dropped, first spelling kept', () => {
    expect(
      embedNames('![[a.png]] text ![[Doc.pdf#page=2]]\n![[b.jpg|300]] ![[A.PNG]] [[not-embed]]'),
    ).toEqual(['a.png', 'Doc.pdf', 'b.jpg']);
  });

  it('skips embeds in fenced and inline code', () => {
    expect(embedNames('```\n![[in-fence.png]]\n```\n`![[inline.png]]` ![[real.png]]')).toEqual([
      'real.png',
    ]);
  });

  it('a note without embeds has none', () => {
    expect(embedNames('# Title\n[[link]] ![]( x.png)')).toEqual([]);
  });
});
