import { describe, expect, it } from 'vitest';
import { createApi, NotFoundError } from '../src/api';

type Call = { path: string; init: RequestInit };

function fake(respond: (call: Call) => Response) {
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
const noContent = () => new Response(null, { status: 204 });
const method = (c: Call | undefined) => c?.init.method ?? 'GET';
const sent = (c: Call | undefined) => JSON.parse(String(c?.init.body));

describe('M9 client: trash', () => {
  it('lists, restores, purges and empties under /trash', async () => {
    const { calls, fetcher } = fake((c) =>
      method(c) === 'DELETE' ? noContent() : json(200, { notes: [], files: [], id: 'x' }),
    );
    const api = createApi(fetcher);
    expect(await api.trash('v 1')).toMatchObject({ notes: [], files: [] });
    await api.restoreTrashedNote('v 1', 'n/1');
    await api.restoreTrashedFile('v 1', 'f1');
    await api.purgeTrashedNote('v 1', 'n1');
    await api.purgeTrashedFile('v 1', 'f1');
    await api.emptyTrash('v 1');
    expect(calls.map((c) => `${method(c)} ${c.path}`)).toEqual([
      'GET /api/vaults/v%201/trash',
      'POST /api/vaults/v%201/trash/notes/n%2F1/restore',
      'POST /api/vaults/v%201/trash/files/f1/restore',
      'DELETE /api/vaults/v%201/trash/notes/n1',
      'DELETE /api/vaults/v%201/trash/files/f1',
      'DELETE /api/vaults/v%201/trash',
    ]);
  });

  it('maps trash_not_found to NotFoundError', async () => {
    const { fetcher } = fake(() => json(404, { error: 'trash_not_found' }));
    await expect(createApi(fetcher).restoreTrashedNote('v', 'n')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('M9 client: tasks, pins, settings', () => {
  it('asks for tasks by status, open by default', async () => {
    const { calls, fetcher } = fake(() => json(200, { tasks: [] }));
    const api = createApi(fetcher);
    await api.tasks('v');
    await api.tasks('v', 'all');
    expect(calls.map((c) => c.path)).toEqual([
      '/api/vaults/v/tasks?status=open',
      '/api/vaults/v/tasks?status=all',
    ]);
  });

  it('PUTs the pin list', async () => {
    const { calls, fetcher } = fake(() => json(200, { noteIds: ['a'] }));
    expect(await createApi(fetcher).setPins('v', ['a'])).toEqual({ noteIds: ['a'] });
    expect(method(calls[0])).toBe('PUT');
    expect(calls[0]?.path).toBe('/api/vaults/v/pins');
    expect(sent(calls[0])).toEqual({ noteIds: ['a'] });
  });

  it('PATCHes vault settings through renameVault', async () => {
    const { calls, fetcher } = fake(() => json(200, {}));
    await createApi(fetcher).renameVault('v', { settings: { dailyFolder: 'Daily' } });
    expect(method(calls[0])).toBe('PATCH');
    expect(sent(calls[0])).toEqual({ settings: { dailyFolder: 'Daily' } });
  });
});

describe('M9 client: public links', () => {
  it('publishes and unpublishes a note', async () => {
    const { calls, fetcher } = fake((c) =>
      method(c) === 'DELETE' ? noContent() : json(200, { token: 't', url: 'https://x/p/t' }),
    );
    const api = createApi(fetcher);
    expect(await api.publish('v', 'n')).toEqual({ token: 't', url: 'https://x/p/t' });
    await api.unpublish('v', 'n');
    expect(calls.map((c) => `${method(c)} ${c.path}`)).toEqual([
      'POST /api/vaults/v/notes/n/publish',
      'DELETE /api/vaults/v/notes/n/publish',
    ]);
  });

  it('fetches a public note through the public fetcher, never the signed-in one', async () => {
    const authed = fake(() => {
      throw new Error('must not be used');
    });
    const anon = fake(() => json(200, { title: 'T', body: 'b', updatedAt: 'now' }));
    const api = createApi(authed.fetcher, anon.fetcher);
    expect(await api.publicNote('a/b')).toEqual({ title: 'T', body: 'b', updatedAt: 'now' });
    expect(anon.calls[0]?.path).toBe('/api/public/a%2Fb');
    expect(new Headers(anon.calls[0]?.init.headers).has('Authorization')).toBe(false);
    expect(authed.calls).toEqual([]);
  });

  it('a missing public note is a NotFoundError', async () => {
    const anon = fake(() => json(404, { error: 'not_found' }));
    const api = createApi(anon.fetcher, anon.fetcher);
    await expect(api.publicNote('nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('builds the public attachment URL', () => {
    const api = createApi(fake(() => noContent()).fetcher);
    expect(api.publicFileUrl('t', 'a b.png')).toBe('/api/public/t/files/a%20b.png');
  });
});

describe('M9 client: export / import jobs', () => {
  it('starts an export, an import upload, the import itself, and polls a job', async () => {
    const { calls, fetcher } = fake(() => json(202, { job: { id: 'j' } }));
    const api = createApi(fetcher);
    await api.startExport('v');
    await api.createImport('v', 1234);
    await api.startImport('v', 'j');
    await api.job('v', 'j');
    expect(calls.map((c) => `${method(c)} ${c.path}`)).toEqual([
      'POST /api/vaults/v/export',
      'POST /api/vaults/v/import',
      'POST /api/vaults/v/import/j/start',
      'GET /api/vaults/v/jobs/j',
    ]);
    expect(sent(calls[1])).toEqual({ size: 1234 });
  });

  it('a folder export sends ExportReq { folder }; a vault export sends no body', async () => {
    const { calls, fetcher } = fake(() => json(202, { job: { id: 'j' } }));
    const api = createApi(fetcher);
    await api.startExport('v', 'Projects/Deep');
    await api.startExport('v');
    expect(calls.map((c) => `${method(c)} ${c.path}`)).toEqual([
      'POST /api/vaults/v/export',
      'POST /api/vaults/v/export',
    ]);
    expect(sent(calls[0])).toEqual({ folder: 'Projects/Deep' });
    expect(calls[1]?.init.body).toBeUndefined();
  });
});
