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
  const r = (t: string) =>
    ['cat.png', 'a/cat.png'].includes(t.toLowerCase()) ? 'Pics/cat (imported).png' : undefined;
  it('rewrites plain, aliased, sized, heading and path-style embeds the callback maps', () => {
    expect(
      rewriteEmbeds('![[cat.png]] ![[CAT.PNG|x]] ![[ cat.png |200]] ![[a/cat.png#h]]', r),
    ).toBe(
      '![[Pics/cat (imported).png]] ![[Pics/cat (imported).png|x]] ![[Pics/cat (imported).png|200]] ![[Pics/cat (imported).png#h]]',
    );
  });
  it('passes the trimmed target with / separators; leaves links, other embeds and text alone', () => {
    const seen: string[] = [];
    const body = '[[cat.png]] ![[dog.png]] ![cat](cat.png) ![[cat.png.bak]] ![[ a\\b.png ]]';
    expect(
      rewriteEmbeds(body, (t) => {
        seen.push(t);
        return undefined;
      }),
    ).toBe(body);
    expect(seen).toEqual(['dog.png', 'cat.png.bak', 'a/b.png']);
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
