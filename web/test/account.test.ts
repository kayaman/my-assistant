import type { Me } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import {
  clearDeletedNotice,
  confirmMatches,
  endDeletedSession,
  onAccountDeleted,
  submitDeletion,
  vaultsAffectedByDeletion,
  wasDeleted,
} from '../src/account';
import { AccountDeletedError, ApiError, ConfirmMismatchError, createApi } from '../src/api';
import { stashDraft, takeDraft } from '../src/drafts';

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
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A Storage backed by a Map, with the key()/length that clearing needs. */
function memStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    keys: () => [...m.keys()],
  };
}

describe('api.deleteAccount', () => {
  it('DELETEs /api/me with { confirm } as JSON and returns the deleted vault ids', async () => {
    const { calls, fetcher } = fakeFetch(() => json(200, { deletedVaults: ['v1', 'v2'] }));
    const res = await createApi(fetcher).deleteAccount('me@x.com');
    expect(res).toEqual({ deletedVaults: ['v1', 'v2'] });
    expect(calls[0]!.path).toBe('/api/me');
    expect(calls[0]!.init.method).toBe('DELETE');
    expect(new Headers(calls[0]!.init.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ confirm: 'me@x.com' });
  });

  it('maps 400 confirm_mismatch to ConfirmMismatchError', async () => {
    const { fetcher } = fakeFetch(() => json(400, { error: 'confirm_mismatch' }));
    const p = createApi(fetcher).deleteAccount('nope@x.com');
    await expect(p).rejects.toBeInstanceOf(ConfirmMismatchError);
    await expect(p).rejects.toMatchObject({ status: 400, code: 'confirm_mismatch' });
  });

  it('keeps other 400s as plain ApiErrors', async () => {
    const { fetcher } = fakeFetch(() => json(400, { error: 'bad_request' }));
    const err = await createApi(fetcher)
      .deleteAccount('x')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(ConfirmMismatchError);
  });
});

describe('401 account_deleted', () => {
  it('becomes AccountDeletedError on any route and notifies the account-deleted listeners', async () => {
    const seen = vi.fn();
    const off = onAccountDeleted(seen);
    const { fetcher } = fakeFetch(() => json(401, { error: 'account_deleted' }));
    await expect(createApi(fetcher).tree('v1')).rejects.toBeInstanceOf(AccountDeletedError);
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });

  it('a plain 401 is not an account deletion', async () => {
    const seen = vi.fn();
    const off = onAccountDeleted(seen);
    const { fetcher } = fakeFetch(() => json(401, { error: 'unauthorized' }));
    const err = await createApi(fetcher)
      .me()
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(AccountDeletedError);
    expect(seen).not.toHaveBeenCalled();
    off();
  });
});

describe('confirmMatches', () => {
  it('matches the account email case-insensitively, ignoring surrounding spaces', () => {
    expect(confirmMatches('Me@X.com ', 'me@x.com')).toBe(true);
    expect(confirmMatches('  me@x.com', 'ME@x.COM')).toBe(true);
  });
  it('rejects empty, partial and different input', () => {
    expect(confirmMatches('', 'me@x.com')).toBe(false);
    expect(confirmMatches('me@x.co', 'me@x.com')).toBe(false);
    expect(confirmMatches('you@x.com', 'me@x.com')).toBe(false);
  });
});

describe('vaultsAffectedByDeletion', () => {
  it('splits owned vaults (deleted for everyone) from shared ones (just left)', () => {
    const me: Me = {
      user: { id: 'u1', email: 'me@x.com', name: 'Me' },
      vaults: [
        { id: 'a', name: 'Mine', role: 'owner' },
        { id: 'b', name: 'Team', role: 'editor' },
        { id: 'c', name: 'Read only', role: 'viewer' },
        { id: 'd', name: 'Also mine', role: 'owner' },
      ],
    };
    const { owned, left } = vaultsAffectedByDeletion(me);
    expect(owned.map((v) => v.name)).toEqual(['Mine', 'Also mine']);
    expect(left.map((v) => v.name)).toEqual(['Team', 'Read only']);
  });
});

describe('submitDeletion', () => {
  it('sends the trimmed email and announces the deletion on success', async () => {
    const seen = vi.fn();
    const off = onAccountDeleted(seen);
    const deleteAccount = vi.fn(async () => ({ deletedVaults: ['a'] }));
    expect(await submitDeletion({ deleteAccount }, '  Me@x.com ')).toEqual({ kind: 'deleted' });
    expect(deleteAccount).toHaveBeenCalledWith('Me@x.com');
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });

  it('reports a confirm_mismatch inline without announcing anything', async () => {
    const seen = vi.fn();
    const off = onAccountDeleted(seen);
    const deleteAccount = vi.fn(async () => {
      throw new ConfirmMismatchError(400, 'confirm_mismatch');
    });
    expect(await submitDeletion({ deleteAccount }, 'me@x.com')).toEqual({ kind: 'mismatch' });
    expect(seen).not.toHaveBeenCalled();
    off();
  });

  it('turns any other failure into a retryable error message', async () => {
    const deleteAccount = vi.fn(async () => {
      throw new ApiError(500, 'internal');
    });
    const out = await submitDeletion({ deleteAccount }, 'me@x.com');
    expect(out.kind).toBe('error');
    if (out.kind === 'error') expect(out.message).toMatch(/internal/);

    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const out2 = await submitDeletion({ deleteAccount: offline }, 'me@x.com');
    expect(out2).toMatchObject({ kind: 'error' });
  });
});

describe('endDeletedSession', () => {
  it('clears drafts and local app state, the query cache and the local session, and remembers why', async () => {
    const local = memStorage({ 'oidc.user:x': 'token', 'other.app': 'keep' });
    stashDraft('v1', 'n1', { body: 'secret', baseVersion: 1, savedAt: 'now' }, local);
    local.setItem('notes.panes', '{}');
    local.setItem('notes.expanded', '{}');
    const session = memStorage({ 'notes.signinRedirected': '1' });
    const clearQueries = vi.fn();
    const signOutLocally = vi.fn(async () => local.removeItem('oidc.user:x'));

    await endDeletedSession({ local, session, clearQueries, signOutLocally });

    expect(takeDraft('v1', 'n1', local)).toBeUndefined();
    expect(local.keys()).toEqual(['other.app']);
    expect(clearQueries).toHaveBeenCalledTimes(1);
    expect(signOutLocally).toHaveBeenCalledTimes(1);
    expect(wasDeleted(session)).toBe(true);
    clearDeletedNotice(session);
    expect(wasDeleted(session)).toBe(false);
  });

  it('still signs out and remembers the deletion when storage throws', async () => {
    const broken = {
      get length(): number {
        throw new Error('denied');
      },
      key: () => null,
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };
    const session = memStorage();
    const signOutLocally = vi.fn(async () => {});
    await endDeletedSession({ local: broken, session, clearQueries: () => {}, signOutLocally });
    expect(signOutLocally).toHaveBeenCalled();
    expect(wasDeleted(session)).toBe(true);
  });
});
