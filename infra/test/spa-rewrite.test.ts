import { describe, expect, it, vi } from 'vitest';
import { spaRewriteCode } from '../lib/edge';

type Res = {
  uri?: string;
  statusCode?: number;
  headers?: Record<string, { value: string }>;
  body?: { encoding: string; data: string };
};
type Qs = Record<string, { value: string; multiValue?: { value: string }[] }>;

// The CloudFront Function source as the stack builds it, run as the CloudFront runtime would:
// `handler` by name.
const handlerFor = (home: string, legacy: string[]) =>
  new Function(`${spaRewriteCode(home, legacy)}\nreturn handler;`)() as (event: unknown) => Res;

const HOME = 'dev.new.test';
const OLD = 'dev.notes.magj.dev';
const handler = handlerFor(HOME, [OLD]);

const run = (uri: string, host = HOME, querystring: Qs = {}) =>
  handler({ request: { uri, method: 'GET', querystring, headers: { host: { value: host } } } });

describe('spa-rewrite (default behavior, viewer request)', () => {
  it('client-side routes (no extension) are served index.html', () => {
    expect(run('/').uri).toBe('/index.html');
    expect(run('/vaults/v1/notes/abc').uri).toBe('/index.html');
  });

  it('files keep their path', () => {
    expect(run('/assets/index-abc.js').uri).toBe('/assets/index-abc.js');
    expect(run('/favicon.ico').uri).toBe('/favicon.ico');
    expect(run('/sw.js').uri).toBe('/sw.js');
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
      for (const host of [HOME, OLD]) {
        const res = run(uri, host);
        expect(res.statusCode).toBe(404);
        expect(res.uri).toBeUndefined();
        expect(res.headers?.['content-type']?.value ?? '').not.toMatch(/html/);
      }
    });
  }

  it('works without a Host header and with no old address configured', () => {
    expect(
      handler({ request: { uri: '/x', method: 'GET', querystring: {}, headers: {} } }).uri,
    ).toBe('/index.html');
    const plain = handlerFor(HOME, []);
    const res = plain({
      request: { uri: '/p/abc', method: 'GET', querystring: {}, headers: { host: { value: OLD } } },
    });
    expect(res.uri).toBe('/index.html');
  });
});

describe('the old address', () => {
  const location = (res: Res) => res.headers?.location?.value;

  it('every page answers 301 to the same path on the new address', () => {
    for (const uri of ['/', '/p/tok123', '/v/abc/prompts', '/assets/index-abc.js', '/callback']) {
      const res = run(uri, OLD);
      expect(res.statusCode).toBe(301);
      expect(location(res)).toBe(`https://${HOME}${uri}`);
      expect(res.uri).toBeUndefined();
    }
  });

  it('the query string goes along, repeated keys and empty values included', () => {
    const res = run('/v/abc', OLD, {
      q: { value: 'a%20b' },
      tag: { value: 'x', multiValue: [{ value: 'x' }, { value: 'y' }] },
      flag: { value: '' },
    });
    expect(location(res)).toBe(`https://${HOME}/v/abc?q=a%20b&tag=x&tag=y&flag=`);
  });

  it('the host is matched without regard to case', () => {
    expect(location(run('/p/x', OLD.toUpperCase()))).toBe(`https://${HOME}/p/x`);
  });

  it('the redirect is cached for a day at most, so a mistake does not stick for ever', () => {
    expect(run('/', OLD).headers?.['cache-control']?.value).toBe('max-age=86400');
  });

  it('/sw.js is a service worker that removes itself, never cached', () => {
    const res = run('/sw.js', OLD);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['content-type']?.value).toMatch(/^text\/javascript/);
    expect(res.headers?.['cache-control']?.value).toBe('no-store');
    expect(res.body?.encoding).toBe('text');
    expect(res.body?.data).toMatch(/unregister/);
  });

  it('the worker activates at once, drops the cached app, unregisters and reloads open pages', async () => {
    const res = run('/sw.js', OLD);
    const listeners: Record<string, (e: unknown) => void> = {};
    const navigate = vi.fn();
    const deleted: string[] = [];
    const self = {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners[type] = fn;
      },
      skipWaiting: vi.fn(() => Promise.resolve()),
      clients: {
        claim: vi.fn(() => Promise.resolve()),
        matchAll: vi.fn(() => Promise.resolve([{ url: 'https://x/v/1', navigate }])),
      },
      registration: { unregister: vi.fn(() => Promise.resolve(true)) },
    };
    const caches = {
      keys: () => Promise.resolve(['workbox-precache-v2', 'notes-files']),
      delete: (k: string) => {
        deleted.push(k);
        return Promise.resolve(true);
      },
    };
    new Function('self', 'caches', res.body!.data)(self, caches);

    let waited: Promise<unknown> | undefined;
    listeners.install!({ waitUntil: (p: Promise<unknown>) => (waited = p) });
    await waited;
    expect(self.skipWaiting).toHaveBeenCalled();

    listeners.activate!({ waitUntil: (p: Promise<unknown>) => (waited = p) });
    await waited;
    expect(deleted.sort()).toEqual(['notes-files', 'workbox-precache-v2']);
    expect(self.registration.unregister).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('https://x/v/1');
  });
});

describe('spaRewriteCode', () => {
  it('fills in the address and the old ones as JSON', () => {
    const code = spaRewriteCode('a.test', ['b.test', 'c.test']);
    expect(code).toContain('var HOME = "a.test";');
    expect(code).toContain('var LEGACY = ["b.test","c.test"];');
  });

  it('refuses an address that is not a plain lowercase hostname', () => {
    expect(() => spaRewriteCode('A.test', [])).toThrow(/hostname/);
    expect(() => spaRewriteCode('a.test', ['b.test/x'])).toThrow(/hostname/);
    expect(() => spaRewriteCode('a.test', ['a.test'])).toThrow(/itself/);
  });
});
