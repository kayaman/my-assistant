import { type CreateFileRes, type FileMeta, MAX_FILE_BYTES } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import { createApi, PathTakenError } from '../src/api';
import {
  buildUploadForm,
  checkFileSize,
  cleanFileName,
  embedTarget,
  uploadFile,
  withSuffix,
} from '../src/files/upload';
import { UrlCache } from '../src/files/urlCache';

type Call = { path: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetcher = async (path: string, init: RequestInit = {}) => {
    const call = { path, init };
    calls.push(call);
    return respond(call);
  };
  return { calls, fetcher };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const meta: FileMeta = {
  id: 'f1',
  name: 'a.png',
  folder: '',
  size: 3,
  contentType: 'image/png',
  status: 'pending',
  createdAt: '2026-12-07T00:00:00Z',
  createdBy: 'u1',
};
const created: CreateFileRes = {
  file: meta,
  upload: { url: 'https://b.s3.amazonaws.com/', fields: { key: 'vaults/v1/files/f1', a: '1' } },
};

describe('api file calls', () => {
  it('createFile POSTs the JSON request', async () => {
    const { calls, fetcher } = fakeFetch(() => json(201, created));
    const res = await createApi(fetcher).createFile('v 1', {
      name: 'a.png',
      size: 3,
      contentType: 'image/png',
      folder: 'Files',
    });
    expect(res).toEqual(created);
    expect(calls[0]!.path).toBe('/api/vaults/v%201/files');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      name: 'a.png',
      size: 3,
      contentType: 'image/png',
      folder: 'Files',
    });
  });

  it('moveFile PATCHes the folder and returns the moved file', async () => {
    const { calls, fetcher } = fakeFetch(() => json(200, { ...meta, folder: 'Trip' }));
    const res = await createApi(fetcher).moveFile('v1', 'f/1', 'Trip');
    expect(res.folder).toBe('Trip');
    expect(calls[0]!.path).toBe('/api/vaults/v1/files/f%2F1');
    expect(calls[0]!.init.method).toBe('PATCH');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ folder: 'Trip' });
  });

  it('moveFile maps 409 path_taken and 404 folder_not_found', async () => {
    const taken = fakeFetch(() => json(409, { error: 'path_taken' }));
    await expect(createApi(taken.fetcher).moveFile('v1', 'f1', 'A')).rejects.toBeInstanceOf(
      PathTakenError,
    );
    const gone = fakeFetch(() => json(404, { error: 'folder_not_found' }));
    await expect(createApi(gone.fetcher).moveFile('v1', 'f1', 'A')).rejects.toMatchObject({
      status: 404,
      code: 'folder_not_found',
    });
  });

  it('createFile maps 409 path_taken to PathTakenError', async () => {
    const { fetcher } = fakeFetch(() => json(409, { error: 'path_taken' }));
    await expect(
      createApi(fetcher).createFile('v1', { name: 'a', size: 1, contentType: 'x/y', folder: 'F' }),
    ).rejects.toBeInstanceOf(PathTakenError);
  });

  it('completeFile, listFiles, fileUrl and deleteFile hit the contract routes', async () => {
    const { calls, fetcher } = fakeFetch((c) => {
      if (c.init.method === 'DELETE') return new Response(null, { status: 204 });
      if (c.path.endsWith('/complete')) return json(200, { ...meta, status: 'ready' });
      if (c.path.includes('/url')) return json(200, { url: 'https://x', expiresAt: 'z' });
      return json(200, { files: [meta] });
    });
    const api = createApi(fetcher);
    expect(await api.completeFile('v1', 'f/1')).toMatchObject({ status: 'ready' });
    expect(await api.listFiles('v1')).toEqual({ files: [meta] });
    expect(await api.fileUrl('v1', 'f1')).toEqual({ url: 'https://x', expiresAt: 'z' });
    await api.fileUrl('v1', 'f1', { download: true });
    await api.deleteFile('v1', 'f1');
    expect(calls.map((c) => `${c.init.method ?? 'GET'} ${c.path}`)).toEqual([
      'POST /api/vaults/v1/files/f%2F1/complete',
      'GET /api/vaults/v1/files',
      'GET /api/vaults/v1/files/f1/url',
      'GET /api/vaults/v1/files/f1/url?download=1',
      'DELETE /api/vaults/v1/files/f1',
    ]);
  });
});

describe('withSuffix (name collisions)', () => {
  it('adds " (n)" before the extension', () => {
    expect(withSuffix('photo.png', 1)).toBe('photo (1).png');
    expect(withSuffix('photo.png', 2)).toBe('photo (2).png');
    expect(withSuffix('archive.tar.gz', 1)).toBe('archive.tar (1).gz');
  });
  it('appends when there is no extension or the name is a dotfile', () => {
    expect(withSuffix('README', 1)).toBe('README (1)');
    expect(withSuffix('.env', 3)).toBe('.env (3)');
  });
  it('n = 0 is the name itself', () => {
    expect(withSuffix('a.png', 0)).toBe('a.png');
  });
});

describe('checkFileSize', () => {
  it('accepts 1..MAX_FILE_BYTES', () => {
    expect(checkFileSize({ size: 1 })).toBeUndefined();
    expect(checkFileSize({ size: MAX_FILE_BYTES })).toBeUndefined();
  });
  it('rejects empty and oversize files with a message', () => {
    expect(checkFileSize({ size: 0 })).toMatch(/empty/i);
    expect(checkFileSize({ size: MAX_FILE_BYTES + 1 })).toMatch(/up to 200 MB/);
  });
});

describe('cleanFileName', () => {
  it('replaces characters that break paths or wikilinks', () => {
    expect(cleanFileName('a/b\\c|d#e[f]^g.png')).toBe('a-b-c-d-e-f--g.png');
    expect(cleanFileName('  x\u0001y.txt ')).toBe('x-y.txt');
  });
  it('keeps the extension when truncating to 200 chars', () => {
    const n = cleanFileName(`${'x'.repeat(300)}.jpeg`);
    expect(n).toHaveLength(200);
    expect(n.endsWith('.jpeg')).toBe(true);
  });
  it('names an unnamed file', () => {
    expect(cleanFileName('')).toBe('file');
  });
});

describe('embedTarget', () => {
  it('drops a |size or |alias part', () => {
    expect(embedTarget('pic.png|300')).toBe('pic.png');
    expect(embedTarget(' pic.png ')).toBe('pic.png');
  });
});

describe('buildUploadForm', () => {
  it('puts the policy fields first and the file last', () => {
    const file = new File(['abc'], 'a.png', { type: 'image/png' });
    const form = buildUploadForm({ key: 'k', Policy: 'p', 'Content-Type': 'image/png' }, file);
    expect([...form.keys()]).toEqual(['key', 'Policy', 'Content-Type', 'file']);
  });
});

describe('uploadFile', () => {
  const file = new File(['abc'], 'a.png', { type: 'image/png' });

  it('creates, posts to S3, completes, and retries name collisions with (1), (2)', async () => {
    const names: string[] = [];
    const { calls, fetcher } = fakeFetch((c) => {
      if (c.path.endsWith('/complete')) return json(200, { ...meta, status: 'ready' });
      const name = JSON.parse(String(c.init.body)).name as string;
      names.push(name);
      if (names.length < 3) return json(409, { error: 'path_taken' });
      return json(201, { ...created, file: { ...meta, name } });
    });
    const post = vi.fn(async () => {});
    const progress: number[] = [];
    const res = await uploadFile(createApi(fetcher), 'v1', file, {
      folder: 'Files',
      transport: post,
      onProgress: (p) => progress.push(p),
    });
    expect(names).toEqual(['a.png', 'a (1).png', 'a (2).png']);
    expect(post).toHaveBeenCalledWith(
      created.upload.url,
      created.upload.fields,
      file,
      expect.any(Function),
    );
    expect(calls.at(-1)!.path).toBe('/api/vaults/v1/files/f1/complete');
    expect(res).toMatchObject({ status: 'ready' });
    expect(progress.at(-1)).toBe(1);
  });

  it('sends the folder with the create request', async () => {
    const bodies: unknown[] = [];
    const { fetcher } = fakeFetch((c) => {
      if (c.path.endsWith('/complete')) return json(200, { ...meta, status: 'ready' });
      bodies.push(JSON.parse(String(c.init.body)));
      return json(201, created);
    });
    await uploadFile(createApi(fetcher), 'v1', file, {
      transport: async () => {},
      folder: 'Trip/Day 1',
    });
    expect(bodies).toEqual([
      { name: 'a.png', size: 3, contentType: 'image/png', folder: 'Trip/Day 1' },
    ]);
  });

  it('refuses an oversize file before any request', async () => {
    const { calls, fetcher } = fakeFetch(() => json(500, {}));
    const big = { name: 'big.bin', size: MAX_FILE_BYTES + 1, type: '' } as File;
    await expect(
      uploadFile(createApi(fetcher), 'v1', big, { folder: 'Files', transport: async () => {} }),
    ).rejects.toThrow(/up to 200 MB/);
    expect(calls).toHaveLength(0);
  });

  it('creates the folder when it is missing, then uploads into it', async () => {
    let folderMade = false;
    const { calls, fetcher } = fakeFetch((c) => {
      if (c.path.endsWith('/complete')) return json(200, { ...meta, status: 'ready' });
      if (c.path.endsWith('/folders')) {
        folderMade = true;
        return json(201, { path: 'Files' });
      }
      return folderMade ? json(201, created) : json(404, { error: 'folder_not_found' });
    });
    await uploadFile(createApi(fetcher), 'v1', file, {
      folder: 'Files',
      transport: async () => {},
    });
    expect(calls.map((c) => `${c.init.method} ${c.path}`)).toEqual([
      'POST /api/vaults/v1/files',
      'POST /api/vaults/v1/folders',
      'POST /api/vaults/v1/files',
      'POST /api/vaults/v1/files/f1/complete',
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ path: 'Files' });
  });
});

describe('UrlCache', () => {
  it('reuses a URL until expiresAt minus the margin, then refetches', async () => {
    let now = Date.parse('2026-12-07T00:00:00Z');
    let n = 0;
    const fetchUrl = vi.fn(async () => ({
      url: `u${++n}`,
      expiresAt: new Date(now + 300_000).toISOString(),
    }));
    const cache = new UrlCache(fetchUrl, { now: () => now, marginMs: 30_000 });
    expect(await cache.get('f1')).toBe('u1');
    now += 200_000;
    expect(await cache.get('f1')).toBe('u1');
    now += 71_000; // 271 s: inside the 30 s margin before expiry
    expect(await cache.get('f1')).toBe('u2');
    expect(fetchUrl).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight request and forgets failures and invalidated ids', async () => {
    const fetchUrl = vi
      .fn()
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValue({ url: 'ok', expiresAt: '2999-01-01T00:00:00Z' });
    const cache = new UrlCache(fetchUrl);
    await expect(cache.get('f1')).rejects.toThrow('x');
    const [a, b] = await Promise.all([cache.get('f1'), cache.get('f1')]);
    expect([a, b]).toEqual(['ok', 'ok']);
    expect(fetchUrl).toHaveBeenCalledTimes(2);
    cache.invalidate('f1');
    await cache.get('f1');
    expect(fetchUrl).toHaveBeenCalledTimes(3);
  });
});
