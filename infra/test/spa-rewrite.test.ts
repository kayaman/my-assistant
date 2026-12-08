import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The CloudFront Function source, run as the CloudFront runtime would: `handler` by name.
const src = readFileSync(new URL('../lib/spa-rewrite.js', import.meta.url), 'utf8');
const handler = new Function(`${src}\nreturn handler;`)() as (event: unknown) => {
  uri?: string;
  statusCode?: number;
  headers?: Record<string, { value: string }>;
};

const run = (uri: string) => handler({ request: { uri, method: 'GET', headers: {} } });

describe('spa-rewrite (default behavior, viewer request)', () => {
  it('client-side routes (no extension) are served index.html', () => {
    expect(run('/').uri).toBe('/index.html');
    expect(run('/vaults/v1/notes/abc').uri).toBe('/index.html');
  });

  it('files keep their path', () => {
    expect(run('/assets/index-abc.js').uri).toBe('/assets/index-abc.js');
    expect(run('/favicon.ico').uri).toBe('/favicon.ico');
  });

  // OAuth clients probe these; an HTML 200 would read as a broken metadata document.
  for (const uri of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/mcp',
    '/.well-known/openid-configuration',
    '/.well-known/openid-configuration/mcp',
    '/.well-known/',
  ]) {
    it(`${uri}: 404, not index.html`, () => {
      const res = run(uri);
      expect(res.statusCode).toBe(404);
      expect(res.uri).toBeUndefined();
      expect(res.headers?.['content-type']?.value ?? '').not.toMatch(/html/);
    });
  }
});
