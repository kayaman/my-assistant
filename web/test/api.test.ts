import type { Note, NoteMeta } from '@notes/core';
import { describe, expect, it } from 'vitest';
import {
  ApiError,
  createApi,
  ForbiddenError,
  NotFoundError,
  PathTakenError,
  PreconditionRequiredError,
} from '../src/api';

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

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const meta: NoteMeta = {
  id: 'n1',
  path: 'Inbox/Hello.md',
  title: 'Hello',
  tags: [],
  version: 4,
  updatedAt: '2026-12-07T00:00:00Z',
  updatedBy: 'u1',
};
const note: Note = { ...meta, body: '# Hello' };

describe('saveNote', () => {
  it('sends If-Match with the quoted version and a JSON body', async () => {
    const { calls, fetcher } = fakeFetch(() => json(200, { ...meta, version: 5 }));
    const api = createApi(fetcher);
    const res = await api.saveNote('v1', 'n1', 4, { body: 'x' });
    expect(res).toEqual({ kind: 'saved', meta: { ...meta, version: 5 } });
    const call = calls[0]!;
    expect(call.path).toBe('/api/vaults/v1/notes/n1');
    expect(call.init.method).toBe('PUT');
    const h = new Headers(call.init.headers);
    expect(h.get('If-Match')).toBe('"4"');
    expect(h.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(call.init.body))).toEqual({ body: 'x' });
  });

  it('parses a stale-version 409 into a conflict carrying the server note', async () => {
    const { fetcher } = fakeFetch(() =>
      json(409, { error: 'version_conflict', current: { ...note, version: 7 } }),
    );
    const res = await createApi(fetcher).saveNote('v1', 'n1', 4, { body: 'mine' });
    expect(res).toEqual({
      kind: 'conflict',
      conflict: { error: 'version_conflict', current: { ...note, version: 7 } },
    });
  });

  it('maps a path_taken 409 to PathTakenError', async () => {
    const { fetcher } = fakeFetch(() => json(409, { error: 'path_taken' }));
    await expect(
      createApi(fetcher).saveNote('v1', 'n1', 4, { body: 'x', path: 'Taken.md' }),
    ).rejects.toBeInstanceOf(PathTakenError);
  });

  it('maps 428 to PreconditionRequiredError', async () => {
    const { fetcher } = fakeFetch(() => json(428, { error: 'if_match_required' }));
    const err = await createApi(fetcher)
      .saveNote('v1', 'n1', 4, { body: 'x' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PreconditionRequiredError);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(428);
  });

  it('maps 403 to ForbiddenError with the server error code', async () => {
    const { fetcher } = fakeFetch(() => json(403, { error: 'role_too_low' }));
    const err = await createApi(fetcher)
      .saveNote('v1', 'n1', 4, { body: 'x' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ApiError).code).toBe('role_too_low');
  });
});

describe('reads', () => {
  it('getNote returns the note and takes the version from the ETag when present', async () => {
    const { calls, fetcher } = fakeFetch(() => json(200, { ...note, version: 4 }, { ETag: '"9"' }));
    const got = await createApi(fetcher).getNote('v1', 'n1');
    expect(calls[0]!.path).toBe('/api/vaults/v1/notes/n1');
    expect(got.version).toBe(9);
  });

  it('maps 404 to NotFoundError', async () => {
    const { fetcher } = fakeFetch(() => json(404, { error: 'not_found' }));
    await expect(createApi(fetcher).getNote('v1', 'nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('URL-encodes ids and the folder path query', async () => {
    const { calls, fetcher } = fakeFetch(() => new Response(null, { status: 204 }));
    const api = createApi(fetcher);
    await api.deleteFolder('v 1', 'Projects/a b');
    expect(calls[0]!.path).toBe('/api/vaults/v%201/folders?path=Projects%2Fa%20b');
    expect(calls[0]!.init.method).toBe('DELETE');
  });

  it('restore sends If-Match and the version to restore', async () => {
    const { calls, fetcher } = fakeFetch(() => json(200, { ...meta, version: 6 }));
    const res = await createApi(fetcher).restore('v1', 'n1', 5, { version: 2 });
    expect(res).toEqual({ kind: 'saved', meta: { ...meta, version: 6 } });
    expect(new Headers(calls[0]!.init.headers).get('If-Match')).toBe('"5"');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ version: 2 });
  });

  it('falls back to the status text when the error body is not JSON', async () => {
    const { fetcher } = fakeFetch(() => new Response('boom', { status: 500 }));
    const err = await createApi(fetcher)
      .tree('v1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(500);
  });
});

describe('deleteNote', () => {
  it('sends If-Match with the version the UI has and reports deleted on 204', async () => {
    const { calls, fetcher } = fakeFetch(() => new Response(null, { status: 204 }));
    const res = await createApi(fetcher).deleteNote('v1', 'n1', 4);
    expect(res).toEqual({ kind: 'deleted' });
    expect(calls[0]!.path).toBe('/api/vaults/v1/notes/n1');
    expect(calls[0]!.init.method).toBe('DELETE');
    expect(new Headers(calls[0]!.init.headers).get('If-Match')).toBe('"4"');
  });

  it('returns a stale-version 409 as a conflict carrying the server note', async () => {
    const { fetcher } = fakeFetch(() =>
      json(409, { error: 'version_conflict', current: { ...note, version: 7 } }),
    );
    const res = await createApi(fetcher).deleteNote('v1', 'n1', 4);
    expect(res).toEqual({
      kind: 'conflict',
      conflict: { error: 'version_conflict', current: { ...note, version: 7 } },
    });
  });

  it('omits If-Match when no version is given (delete anyway)', async () => {
    const { calls, fetcher } = fakeFetch(() => new Response(null, { status: 204 }));
    await createApi(fetcher).deleteNote('v1', 'n1');
    expect(new Headers(calls[0]!.init.headers).has('If-Match')).toBe(false);
  });

  it('still throws other errors', async () => {
    const { fetcher } = fakeFetch(() => json(403, { error: 'role_too_low' }));
    await expect(createApi(fetcher).deleteNote('v1', 'n1', 4)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});
