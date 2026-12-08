import { describe, expect, it } from 'vitest';
import { contentTypeOf, importedNames, rewriteEmbeds } from '../src/jobs/names';

const first = (name: string, n: number) => [...importedNames(name, n)];

describe('importedNames', () => {
  it('original, then (imported), then (imported) n, keeping the extension and folders', () => {
    expect(first('a.md', 4)).toEqual([
      'a.md',
      'a (imported).md',
      'a (imported) 2.md',
      'a (imported) 3.md',
    ]);
    expect(first('x/y.tar.gz', 2)).toEqual(['x/y.tar.gz', 'x/y.tar (imported).gz']);
    expect(first('README', 2)).toEqual(['README', 'README (imported)']);
    expect(first('dir.v2/file', 2)).toEqual(['dir.v2/file', 'dir.v2/file (imported)']);
  });
});

describe('rewriteEmbeds', () => {
  const r = new Map([['cat.png', 'cat (imported).png']]);
  it('rewrites plain, aliased, sized, heading and path-style embeds, case-insensitively', () => {
    expect(
      rewriteEmbeds('![[cat.png]] ![[CAT.PNG|x]] ![[ cat.png |200]] ![[a/cat.png#h]]', r),
    ).toBe(
      '![[cat (imported).png]] ![[cat (imported).png|x]] ![[cat (imported).png|200]] ![[cat (imported).png#h]]',
    );
  });
  it('leaves links, other embeds and unrelated text alone', () => {
    const body = '[[cat.png]] ![[dog.png]] ![cat](cat.png) ![[cat.png.bak]]';
    expect(rewriteEmbeds(body, r)).toBe(body);
    expect(rewriteEmbeds(body, new Map())).toBe(body);
  });
});

describe('contentTypeOf', () => {
  it('maps common extensions, falls back to octet-stream', () => {
    expect(contentTypeOf('a.PNG')).toBe('image/png');
    expect(contentTypeOf('a.jpeg')).toBe('image/jpeg');
    expect(contentTypeOf('x.pdf')).toBe('application/pdf');
    expect(contentTypeOf('noext')).toBe('application/octet-stream');
    expect(contentTypeOf('a.weird')).toBe('application/octet-stream');
  });
});
