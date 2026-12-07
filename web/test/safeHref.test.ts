import { describe, expect, it } from 'vitest';
import { safeHref } from '../src/safeHref';

const base = 'https://notes.example';

describe('safeHref', () => {
  it.each([
    'javascript:alert(1)',
    '  JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\x00javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    ' https://x',
    '\x01https://x',
    '',
    'http://[bad',
  ])('rejects %j', (raw) => {
    expect(safeHref(raw, base)).toBeUndefined();
  });

  it.each([
    ['https://x', 'https://x/'],
    ['http://example.com/a?b=c#d', 'http://example.com/a?b=c#d'],
    ['mailto:a@b', 'mailto:a@b'],
    ['HTTPS://Example.com', 'https://example.com/'],
  ])('allows %j', (raw, href) => {
    expect(safeHref(raw, base)).toBe(href);
  });

  it('resolves relative links against the base', () => {
    expect(safeHref('/docs/x', base)).toBe('https://notes.example/docs/x');
  });
});
