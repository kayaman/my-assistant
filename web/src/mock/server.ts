/**
 * Dev-only in-memory implementation of the HTTP contract (packages/core/src/api.ts).
 * Enabled with VITE_MOCK_API=1; main.tsx imports it dynamically behind that flag so
 * production bundles never contain it.
 */
import {
  type ConflictRes,
  DEFAULT_VAULT_SETTINGS,
  type DeleteAccountRes,
  type HistoryEntry,
  type Me,
  type Note,
  type NoteMeta,
  type Role,
  type Tree,
  type VaultSettings,
  type VaultSummary,
} from '@notes/core';
import type { Fetcher } from '../api';
import { setUploadTransport } from '../files/upload';
import { parseWikilink, resolveWikilink } from '../links';
import { mockSearch } from '../search/mockSearch';
import { createMockSharing } from '../sharing/mock';
import { handleFiles, mockUploadTransport } from './files';
import { seed } from './seed';

export const MOCK_BANNER = 'notes-mock-in-memory-api';

type Version = { version: number; body: string; updatedAt: string; updatedBy: string };
type StoredNote = { id: string; path: string; versions: Version[] };
type Vault = {
  id: string;
  name: string;
  role: Role;
  folders: Set<string>;
  notes: Map<string, StoredNote>;
  settings: VaultSettings;
  /** The dev user's pins (per user per vault on the server). */
  pins: string[];
};

const me = { id: 'u-dev', email: 'dev@example.test', name: 'Dev User' };
const vaults = new Map<string, Vault>();
const sharing = createMockSharing(me);
let accountDeleted = false;
let counter = 0;
const newId = (p: string) => `${p}${(++counter).toString(36)}${Date.now().toString(36).slice(-3)}`;
const now = () => new Date().toISOString();

const titleOf = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/, '');
const tagsOf = (body: string) =>
  [...new Set([...body.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1] ?? ''))]
    .filter((t) => t && !/^\d+$/.test(t))
    .sort();
const linksOf = (body: string) =>
  [...body.matchAll(/\[\[([^\]\n]+)\]\]/g)].map((m) => parseWikilink(m[1] ?? '').target);

function latest(n: StoredNote): Version {
  const v = n.versions.at(-1);
  if (!v) throw new Error('note without versions');
  return v;
}
function metaOf(n: StoredNote): NoteMeta {
  const v = latest(n);
  return {
    id: n.id,
    path: n.path,
    title: titleOf(n.path),
    tags: tagsOf(v.body),
    version: v.version,
    updatedAt: v.updatedAt,
    updatedBy: v.updatedBy,
  };
}
const noteOf = (n: StoredNote): Note => ({ ...metaOf(n), body: latest(n).body });

function addParents(v: Vault, path: string) {
  const parts = path.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) v.folders.add(parts.slice(0, i).join('/'));
}
function insertNote(v: Vault, path: string, body: string, by = me.id): StoredNote {
  const n: StoredNote = {
    id: newId('n'),
    path,
    versions: [{ version: 1, body, updatedAt: now(), updatedBy: by }],
  };
  v.notes.set(n.id, n);
  addParents(v, path);
  return n;
}
const pathTaken = (v: Vault, path: string, except?: string) =>
  [...v.notes.values()].some((n) => n.id !== except && n.path.toLowerCase() === path.toLowerCase());
const validNotePath = (p: unknown): p is string =>
  typeof p === 'string' &&
  /\.md$/.test(p) &&
  !p.startsWith('/') &&
  !p.includes('//') &&
  p.length > 3;

function newVault(id: string, name: string, role: Role): Vault {
  return {
    id,
    name,
    role,
    folders: new Set(),
    notes: new Map(),
    settings: { ...DEFAULT_VAULT_SETTINGS },
    pins: [],
  };
}
const summaryOf = (v: Vault): VaultSummary => ({
  id: v.id,
  name: v.name,
  role: v.role,
  settings: { ...v.settings },
  pins: v.pins.filter((id) => v.notes.has(id)),
});

for (const s of seed) {
  const v = newVault(s.id, s.name, s.role);
  for (const f of s.folders ?? []) v.folders.add(f);
  for (const [path, body] of s.notes) insertNote(v, path, body);
  vaults.set(v.id, v);
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const err = (status: number, error: string) => json(status, { error });
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

function parseIfMatch(h: Headers): number | undefined {
  const m = h.get('If-Match')?.match(/^"(\d+)"$/);
  return m?.[1] ? Number(m[1]) : undefined;
}

async function handle(path: string, init: RequestInit): Promise<Response> {
  const url = new URL(path, 'http://mock');
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const body =
    typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
  const seg = url.pathname.split('/').slice(2).map(decodeURIComponent); // drop '', 'api'

  // After DELETE /api/me every route answers like the real API until the tokens expire.
  if (accountDeleted) return err(401, 'account_deleted');
  if (seg[0] === 'me' && method === 'DELETE') {
    const confirm = typeof body.confirm === 'string' ? body.confirm.trim().toLowerCase() : '';
    if (confirm !== me.email.toLowerCase()) return err(400, 'confirm_mismatch');
    // Owned vaults are deleted for everyone; the mock user's other vaults are just left.
    const deletedVaults = [...vaults.values()].filter((v) => v.role === 'owner').map((v) => v.id);
    vaults.clear();
    accountDeleted = true;
    return json(200, { deletedVaults } satisfies DeleteAccountRes);
  }
  if (seg[0] === 'me' && method === 'GET') {
    const out: Me = {
      user: me,
      vaults: [...vaults.values()].map(summaryOf),
    };
    return json(200, out);
  }
  if (seg[0] !== 'vaults') return err(404, 'not_found');
  if (seg.length === 1 && method === 'POST') {
    const name = String(body.name ?? '').trim();
    if (!name) return err(400, 'name_required');
    const v = newVault(newId('v'), name, 'owner');
    vaults.set(v.id, v);
    return json(201, summaryOf(v));
  }
  const v = vaults.get(seg[1] ?? '');
  if (!v) return err(403, 'not_a_member');
  const need = (r: Role) => RANK[v.role] >= RANK[r];

  if (seg.length === 2 && method === 'PATCH') {
    if (!need('owner')) return err(403, 'role_too_low');
    const name = String(body.name ?? '').trim();
    if (!name) return err(400, 'name_required');
    v.name = name;
    return json(200, summaryOf(v));
  }
  const res = seg[2];
  if (res === 'members') {
    return sharing.handle(v.id, v.role, seg.slice(3), method, body, () => vaults.delete(v.id));
  }
  if (res === 'tree' && method === 'GET') {
    const out: Tree = { folders: [...v.folders].sort(), notes: [...v.notes.values()].map(metaOf) };
    return json(200, out);
  }
  if (res === 'tags' && method === 'GET') {
    const counts = new Map<string, number>();
    for (const n of v.notes.values())
      for (const t of metaOf(n).tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return json(200, { tags: [...counts].sort().map(([tag, count]) => ({ tag, count })) });
  }
  if (res === 'folders') {
    if (!need('editor')) return err(403, 'role_too_low');
    if (method === 'POST') {
      const p = String(body.path ?? '').replace(/^\/+|\/+$/g, '');
      if (!p || p.endsWith('.md')) return err(400, 'bad_path');
      v.folders.add(p);
      addParents(v, `${p}/x`);
      return json(201, { path: p });
    }
    if (method === 'DELETE') {
      const p = url.searchParams.get('path') ?? '';
      // Case-insensitive, like the tree: 'Projects' is busy if 'projects/x.md' exists.
      const prefix = `${p.toLowerCase()}/`;
      const busy =
        [...v.notes.values()].some((n) => n.path.toLowerCase().startsWith(prefix)) ||
        [...v.folders].some((f) => f.toLowerCase().startsWith(prefix));
      if (busy) return err(409, 'folder_not_empty');
      for (const f of [...v.folders]) if (f.toLowerCase() === p.toLowerCase()) v.folders.delete(f);
      return new Response(null, { status: 204 });
    }
  }
  // M5 attachments (mock/files.ts).
  if (res === 'files') return handleFiles(v.id, need, seg.slice(3), method, body, url);
  if (res === 'search' && method === 'GET') {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (!q) return err(400, 'invalid_query');
    const docs = [...v.notes.values()].map((n) => ({ meta: metaOf(n), body: latest(n).body }));
    return json(200, mockSearch(docs, q, Number(url.searchParams.get('limit') ?? 20)));
  }
  if (res !== 'notes') return err(404, 'not_found');

  if (seg.length === 3 && method === 'POST') {
    if (!need('editor')) return err(403, 'role_too_low');
    if (!validNotePath(body.path)) return err(400, 'bad_path');
    if (pathTaken(v, body.path)) return err(409, 'path_taken');
    const n = insertNote(v, body.path, typeof body.body === 'string' ? body.body : '');
    return json(201, noteOf(n));
  }
  const n = v.notes.get(seg[3] ?? '');
  if (!n) return err(404, 'not_found');
  const sub = seg[4];

  if (!sub) {
    if (method === 'GET') {
      const note = noteOf(n);
      return json(200, note, { ETag: `"${note.version}"` });
    }
    if (method === 'DELETE') {
      if (!need('editor')) return err(403, 'role_too_low');
      // If-Match is optional on DELETE; when sent, a stale version is a conflict.
      const expected = parseIfMatch(headers);
      if (expected !== undefined && expected !== latest(n).version) {
        return json(409, { error: 'version_conflict', current: noteOf(n) } satisfies ConflictRes);
      }
      v.notes.delete(n.id);
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT') {
      if (!need('editor')) return err(403, 'role_too_low');
      const expected = parseIfMatch(headers);
      if (expected === undefined) return err(428, 'if_match_required');
      if (typeof body.body !== 'string') return err(400, 'body_required');
      if (expected !== latest(n).version) {
        return json(409, { error: 'version_conflict', current: noteOf(n) } satisfies ConflictRes);
      }
      if (body.path !== undefined && body.path !== n.path) {
        if (!validNotePath(body.path)) return err(400, 'bad_path');
        if (pathTaken(v, body.path, n.id)) return err(409, 'path_taken');
        n.path = body.path;
        addParents(v, n.path);
      }
      n.versions.push({
        version: expected + 1,
        body: body.body,
        updatedAt: now(),
        updatedBy: me.id,
      });
      return json(200, metaOf(n));
    }
  }
  if (sub === 'history' && method === 'GET') {
    if (seg[5]) {
      const ver = n.versions.find((x) => x.version === Number(seg[5]));
      if (!ver) return err(404, 'not_found');
      return json(200, { ...metaOf(n), ...ver, body: ver.body } satisfies Note);
    }
    const versions: HistoryEntry[] = [...n.versions]
      .reverse()
      .map(({ version, updatedAt, updatedBy }) => ({ version, updatedAt, updatedBy }));
    return json(200, { versions });
  }
  if (sub === 'restore' && method === 'POST') {
    if (!need('editor')) return err(403, 'role_too_low');
    const expected = parseIfMatch(headers);
    if (expected === undefined) return err(428, 'if_match_required');
    if (expected !== latest(n).version) {
      return json(409, { error: 'version_conflict', current: noteOf(n) } satisfies ConflictRes);
    }
    const ver = n.versions.find((x) => x.version === Number(body.version));
    if (!ver) return err(404, 'not_found');
    n.versions.push({ version: expected + 1, body: ver.body, updatedAt: now(), updatedBy: me.id });
    return json(200, metaOf(n));
  }
  if (sub === 'backlinks' && method === 'GET') {
    const all = [...v.notes.values()].map(metaOf);
    const notes = [...v.notes.values()]
      .filter(
        (o) =>
          o.id !== n.id &&
          linksOf(latest(o).body).some((t) => resolveWikilink(t, all)?.id === n.id),
      )
      .map(metaOf);
    return json(200, { notes });
  }
  return err(404, 'not_found');
}

/** Pretend another device saved the open note, so the next autosave hits a 409. */
export function simulateRemoteEdit(noteId?: string): string {
  const id = noteId ?? decodeURIComponent(location.pathname.split('/n/')[1] ?? '');
  for (const v of vaults.values()) {
    const n = v.notes.get(id);
    if (!n) continue;
    const cur = latest(n);
    n.versions.push({
      version: cur.version + 1,
      body: `${cur.body}\n\nEdited on another device at ${new Date().toLocaleTimeString()}.`,
      updatedAt: now(),
      updatedBy: 'u-other',
    });
    return `${n.path} is now v${cur.version + 1}`;
  }
  return 'no such note';
}

export const mockFetch: Fetcher = async (path, init = {}) => {
  await new Promise((r) => setTimeout(r, 120 + Math.random() * 120));
  return handle(path, init);
};

/** A small floating panel so the conflict path can be exercised by hand. */
export function installMockPanel(): void {
  console.info(`[${MOCK_BANNER}] API calls are served from memory; data resets on reload.`);
  (globalThis as Record<string, unknown>).__notesMock = {
    simulateRemoteEdit,
    /** Sharing: pretend someone signs in with Google, accepting their pending invites. */
    signIn: sharing.signIn,
  };
  setUploadTransport(mockUploadTransport);
  const panel = document.createElement('div');
  panel.className = 'mock-panel';
  panel.innerHTML =
    '<span>Mock API</span><button type="button">Simulate edit on another device</button>';
  panel.querySelector('button')?.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).textContent = simulateRemoteEdit();
    setTimeout(() => {
      const b = panel.querySelector('button');
      if (b) b.textContent = 'Simulate edit on another device';
    }, 2500);
  });
  document.body.append(panel);
}
