/**
 * The share target receives files: Android POSTs multipart/form-data to /share, the service
 * worker (public/share-target-sw.js) keeps the files in Cache Storage and redirects to
 * /share?files=<id>, where the page reads them back.
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { dropSharedFiles, readSharedFiles } from '../src/sharedFiles';

/** A small in-memory Cache Storage. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    const key = (r: Request | string) => (typeof r === 'string' ? r : r.url);
    return {
      put: async (r: Request | string, res: Response) =>
        void store.set(new URL(key(r), 'https://n.example').href, res),
      match: async (r: Request | string) =>
        store.get(new URL(key(r), 'https://n.example').href)?.clone(),
      delete: async (r: Request | string) =>
        store.delete(new URL(key(r), 'https://n.example').href),
      keys: async () => [...store.keys()].map((u) => new Request(u)),
    };
  };
  return { open, stores } as unknown as CacheStorage & { stores: typeof stores };
}

/** Load the worker script and return its fetch handler. */
function worker(caches: CacheStorage, now = () => 1_000_000) {
  let onFetch: ((e: unknown) => void) | undefined;
  const self = {
    location: { origin: 'https://n.example' },
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type === 'fetch') onFetch = fn;
    },
  };
  runInNewContext(readFileSync(new URL('../public/share-target-sw.js', import.meta.url), 'utf8'), {
    self,
    caches,
    URL,
    URLSearchParams,
    Request,
    Response,
    Date: { now },
    Math,
    Number,
    String,
    Promise,
    encodeURIComponent,
  });
  return async (request: Request) => {
    let answer: Promise<Response> | undefined;
    onFetch?.({
      request,
      respondWith: (p: Promise<Response>) => {
        answer = p;
      },
    });
    return answer;
  };
}

const post = (form: FormData, path = '/share') =>
  new Request(`https://n.example${path}`, { method: 'POST', body: form });

describe('share target: receiving files', () => {
  it('keeps the shared files and sends the page to /share with their id and the text', async () => {
    const caches = fakeCaches();
    const fetch = worker(caches);
    const form = new FormData();
    form.append('title', 'Trip');
    form.append('text', 'Look at these');
    form.append('files', new File(['png-bytes'], 'beach.png', { type: 'image/png' }));
    form.append('files', new File(['%PDF'], 'ticket.pdf', { type: 'application/pdf' }));
    const res = await fetch(post(form));
    expect(res?.status).toBe(303);
    const to = new URL(res?.headers.get('location') ?? '');
    expect(to.pathname).toBe('/share');
    expect(to.searchParams.get('title')).toBe('Trip');
    expect(to.searchParams.get('text')).toBe('Look at these');
    const id = to.searchParams.get('files') ?? '';
    expect(id).not.toBe('');

    const files = await readSharedFiles(id, caches);
    expect(files.map((f) => [f.name, f.type, f.size])).toEqual([
      ['beach.png', 'image/png', 9],
      ['ticket.pdf', 'application/pdf', 4],
    ]);
    expect(await files[0]?.text()).toBe('png-bytes');

    await dropSharedFiles(id, caches);
    expect(await readSharedFiles(id, caches)).toEqual([]);
  });

  it('text and links alone need no files id', async () => {
    const fetch = worker(fakeCaches());
    const form = new FormData();
    form.append('url', 'https://a.b/x');
    const to = new URL((await fetch(post(form)))?.headers.get('location') ?? '');
    expect([...to.searchParams.keys()]).toEqual(['url']);
  });

  it('leaves every other request to the rest of the worker', async () => {
    const fetch = worker(fakeCaches());
    expect(await fetch(new Request('https://n.example/share'))).toBeUndefined();
    expect(await fetch(post(new FormData(), '/api/x'))).toBeUndefined();
  });

  it('drops files left over from shares more than a day old', async () => {
    const caches = fakeCaches();
    const day = 24 * 60 * 60 * 1000;
    const one = new FormData();
    one.append('files', new File(['a'], 'old.txt'));
    const oldId =
      new URL(
        (await worker(caches, () => 1)(post(one)))?.headers.get('location') ?? '',
      ).searchParams.get('files') ?? '';
    const two = new FormData();
    two.append('files', new File(['b'], 'new.txt'));
    await worker(caches, () => 2 + day)(post(two));
    expect(await readSharedFiles(oldId, caches)).toEqual([]);
  });
});
