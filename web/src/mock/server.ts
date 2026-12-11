/**
 * Dev-only in-memory implementation of the HTTP contract (packages/core/src/api.ts).
 * Enabled with VITE_MOCK_API=1; main.tsx imports it dynamically behind that flag so
 * production bundles never contain it.
 */
import {
  type ConflictRes,
  checkFolderMove,
  DEFAULT_VAULT_SETTINGS,
  type DeleteAccountRes,
  extractTasks,
  type HistoryEntry,
  isUnderFolder,
  type Job,
  MAX_BATCH_NOTES,
  MAX_IMPORT_BYTES,
  MAX_PINS,
  type McpConnection,
  type Me,
  type Note,
  type NoteMeta,
  normalizePath,
  pathKey,
  type Role,
  remapPath,
  type TrashedNote,
  type Tree,
  type VaultSettings,
  type VaultSummary,
  type VaultTask,
} from '@notes/core';
import { strToU8, zipSync } from 'fflate';
import type { Fetcher } from '../api';
import { setUploadTransport } from '../files/upload';
import { parseWikilink, resolveWikilink } from '../links';
import { browserOffline } from '../offline/net';
import { setPublicFileResolver } from '../public/publicFiles';
import { mockSearch } from '../search/mockSearch';
import { createMockSharing } from '../sharing/mock';
import {
  fileTrash,
  handleFiles,
  hasFilesIn,
  mockFileUrlByName,
  mockUploadTransport,
  moveFilesUnder,
  restoredName,
  seedFile,
  takeUpload,
  treeFiles,
} from './files';
import { seed } from './seed';

export const MOCK_BANNER = 'notes-mock-in-memory-api';

type Version = { version: number; body: string; updatedAt: string; updatedBy: string };
type StoredNote = { id: string; path: string; versions: Version[]; publicToken?: string };
type Trashed = { note: StoredNote; deletedAt: string; deletedBy: string; expiresAt: string };
type Vault = {
  id: string;
  name: string;
  role: Role;
  folders: Set<string>;
  notes: Map<string, StoredNote>;
  settings: VaultSettings;
  /** The dev user's pins (per user per vault on the server). */
  pins: string[];
  trash: Map<string, Trashed>;
};

/** Dev knobs: tests set jobMs to 0 so export/import jobs finish at once. */
export const mockTiming = { jobMs: 1500, failNextMove: false };
/** M10: the notes-batch response budget (BATCH_RESPONSE_BYTES on the server); tests shrink it. */
export const mockLimits = { batchBytes: 4 * 1024 * 1024 };
const TRASH_MS = 30 * 86_400_000;
/** token -> where the published note lives. */
const published = new Map<string, { vaultId: string; noteId: string }>();
type StoredJob = Job & { vaultId: string; readyAt: number; done: () => Job };
const jobs = new Map<string, StoredJob>();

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
    ...(n.publicToken ? { publicToken: n.publicToken } : {}),
  };
}
const noteOf = (n: StoredNote): Note => ({ ...metaOf(n), body: latest(n).body });

/** M11b: a folder of the vault, spelled as stored, by a case-insensitive path. */
const folderLookup =
  (v: Vault) =>
  (path: string): string | undefined =>
    [...v.folders].find((f) => f.toLowerCase() === path.toLowerCase());

/** Creates the folder unless it exists in any casing; returns it as stored. */
const mkdirOf =
  (v: Vault) =>
  (path: string): string => {
    const got = folderLookup(v)(path);
    if (got) return got;
    v.folders.add(path);
    addParents(v, `${path}/x`);
    return path;
  };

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
    trash: new Map(),
  };
}
function unpublish(n: StoredNote) {
  if (n.publicToken) published.delete(n.publicToken);
  delete n.publicToken;
}
/** M9: DELETE moves to the trash; the path is freed and the public link revoked. */
function trashNote(v: Vault, n: StoredNote, by = me.id, at = Date.now()) {
  unpublish(n);
  v.notes.delete(n.id);
  v.trash.set(n.id, {
    note: n,
    deletedAt: new Date(at).toISOString(),
    deletedBy: by,
    expiresAt: new Date(at + TRASH_MS).toISOString(),
  });
}
const trashedOf = (t: Trashed): TrashedNote => ({
  ...metaOf(t.note),
  deletedAt: t.deletedAt,
  deletedBy: t.deletedBy,
  expiresAt: t.expiresAt,
});
function restoreNote(v: Vault, t: Trashed): NoteMeta {
  const slash = t.note.path.lastIndexOf('/');
  const folder = t.note.path.slice(0, slash + 1);
  const name = t.note.path.slice(slash + 1);
  let p = t.note.path;
  for (let i = 1; pathTaken(v, p); i++) p = folder + restoredName(name, i);
  t.note.path = p;
  v.trash.delete(t.note.id);
  v.notes.set(t.note.id, t.note);
  addParents(v, p);
  return metaOf(t.note);
}
const tasksOf = (v: Vault): VaultTask[] =>
  [...v.notes.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .flatMap((n) =>
      extractTasks(latest(n).body).map((t) => ({
        noteId: n.id,
        path: n.path,
        title: titleOf(n.path),
        ...t,
      })),
    );
function cleanFolder(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw.trim().replace(/^\/+|\/+$/g, '') === '') return '';
  try {
    return normalizePath(raw);
  } catch {
    return undefined;
  }
}
function newJob(
  v: Vault,
  kind: Job['kind'],
  done: (job: Job) => Job,
  extra: Partial<Job> = {},
): Job {
  const job: Job = { id: newId('j'), kind, status: 'queued', createdAt: now(), ...extra };
  jobs.set(job.id, {
    ...job,
    vaultId: v.id,
    readyAt: Date.now() + mockTiming.jobMs,
    done: () => done(job),
  });
  return job;
}
/**
 * What the mock's export zips: the notes (under `folder`, at paths relative to it, when
 * given). Attachments are left out: the mock keeps their bytes as Blobs, read asynchronously.
 */
export function mockExportEntries(vaultId: string, folder?: string): Record<string, string> {
  const v = vaults.get(vaultId);
  if (!v) return {};
  const prefix = folder === undefined ? '' : `${pathKey(folder)}/`;
  const out: Record<string, string> = {};
  for (const n of v.notes.values()) {
    if (!pathKey(n.path).startsWith(prefix)) continue;
    out[n.path.slice(prefix.length)] = latest(n).body;
  }
  return out;
}

/** Jobs run while nobody looks: queued, then running until readyAt, then done(). */
function jobState(id: string, vaultId: string): Job | undefined {
  const j = jobs.get(id);
  if (!j || j.vaultId !== vaultId) return undefined;
  const { vaultId: _v, readyAt, done, ...job } = j;
  if (job.status === 'done' || job.status === 'failed') return job;
  if (readyAt === Number.POSITIVE_INFINITY) return job;
  if (Date.now() < readyAt) return { ...job, status: 'running' };
  const finished = done();
  jobs.set(id, { ...finished, vaultId, readyAt, done });
  return finished;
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
  Object.assign(v.settings, s.settings);
  for (const [path, body, by, daysAgo] of s.trashed ?? []) {
    trashNote(v, insertNote(v, path, body, by), by, Date.now() - daysAgo * 86_400_000);
  }
  for (const [path, token] of s.published ?? []) {
    const n = [...v.notes.values()].find((x) => x.path === path);
    if (!n) continue;
    n.publicToken = token;
    published.set(token, { vaultId: v.id, noteId: n.id });
  }
  for (const [folder, name, type, b64] of s.files ?? []) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    seedFile(v.id, folder && mkdirOf(v)(folder), name, type, bytes);
  }
  v.pins = (s.pins ?? []).flatMap((p) => [...v.notes.values()].find((n) => n.path === p)?.id ?? []);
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
  if (seg[0] === 'public' && method === 'GET') return handlePublic(seg.slice(1));
  if (seg[0] === 'mcp' && seg[1] === 'connections')
    return handleMcpConnections(method, seg.slice(2));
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
    if (body.name === undefined && body.settings === undefined) return err(400, 'invalid_body');
    const next = { ...v.settings };
    if (body.settings !== undefined) {
      const s = body.settings as Partial<Record<keyof VaultSettings, unknown>>;
      for (const key of ['dailyFolder', 'templatesFolder'] as const) {
        if (s[key] === undefined) continue;
        const f = cleanFolder(s[key]);
        if (f === undefined) return err(400, 'invalid_path');
        next[key] = f;
      }
      if (s.dailyFormat !== undefined) {
        const f = String(s.dailyFormat).trim();
        if (!f || /[\\:*?"<>|]/.test(f)) return err(400, 'invalid_body');
        next.dailyFormat = f;
      }
      if (s.dailyTemplate !== undefined) {
        const t = String(s.dailyTemplate ?? '').trim();
        if (t) next.dailyTemplate = t;
        else delete next.dailyTemplate;
      }
    }
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return err(400, 'name_required');
      v.name = name;
    }
    v.settings = next;
    return json(200, summaryOf(v));
  }
  const res = seg[2];
  if (res === 'members') {
    return sharing.handle(v.id, v.role, seg.slice(3), method, body, () => vaults.delete(v.id));
  }
  if (res === 'tree' && method === 'GET') {
    const out: Tree = {
      folders: [...v.folders].sort(),
      notes: [...v.notes.values()].map(metaOf),
      files: treeFiles(v.id),
    };
    // M10: a strong ETag over the exact body; a matching If-None-Match gets 304.
    const text = JSON.stringify(out);
    const etag = `"${fnv1a(text)}"`;
    if (headers.get('If-None-Match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return new Response(text, {
      status: 200,
      headers: { 'content-type': 'application/json', ETag: etag },
    });
  }
  if (res === 'notes-batch' && method === 'POST') return notesBatch(v, body);
  if (res === 'tags' && method === 'GET') {
    const counts = new Map<string, number>();
    for (const n of v.notes.values())
      for (const t of metaOf(n).tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return json(200, { tags: [...counts].sort().map(([tag, count]) => ({ tag, count })) });
  }
  if (res === 'folders') {
    if (!need('editor')) return err(403, 'role_too_low');
    if (seg[3] === 'move' && method === 'POST') return moveFolder(v, body);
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
        [...v.folders].some((f) => f.toLowerCase().startsWith(prefix)) ||
        hasFilesIn(v.id, p);
      if (busy) return err(409, 'folder_not_empty');
      for (const f of [...v.folders]) if (f.toLowerCase() === p.toLowerCase()) v.folders.delete(f);
      return new Response(null, { status: 204 });
    }
  }
  // M5 attachments (mock/files.ts).
  if (res === 'files') {
    return handleFiles(v.id, need, seg.slice(3), method, body, url, folderLookup(v));
  }
  if (res === 'trash') return handleTrash(v, need, seg.slice(3), method);
  if (res === 'tasks' && method === 'GET') {
    const status = url.searchParams.get('status') ?? 'open';
    const tasks = tasksOf(v).filter((t) =>
      status === 'all' ? true : status === 'done' ? t.done : !t.done,
    );
    return json(200, { tasks });
  }
  if (res === 'pins' && method === 'PUT') {
    const ids = Array.isArray(body.noteIds) ? body.noteIds.map(String) : undefined;
    if (!ids) return err(400, 'invalid_body');
    if (ids.length > MAX_PINS) return err(400, 'too_many_pins');
    v.pins = [...new Set(ids)].filter((id) => v.notes.has(id));
    return json(200, { noteIds: v.pins });
  }
  if (res === 'export' && method === 'POST') {
    let folder: string | undefined;
    if (body.folder !== undefined) {
      if (typeof body.folder !== 'string') return err(400, 'invalid_body');
      try {
        folder = normalizePath(body.folder);
      } catch {
        return err(400, 'invalid_path');
      }
    }
    const job = newJob(
      v,
      'export',
      (j) => {
        const files = Object.fromEntries(
          Object.entries(mockExportEntries(v.id, folder)).map(([p, b]) => [p, strToU8(b)]),
        );
        const zip = zipSync(files) as Uint8Array<ArrayBuffer>;
        return {
          ...j,
          status: 'done',
          url: URL.createObjectURL(new Blob([zip], { type: 'application/zip' })),
        };
      },
      folder === undefined ? {} : { folder },
    );
    return json(202, { job });
  }
  if (res === 'import') return handleImport(v, need, seg.slice(3), method, body);
  if (res === 'jobs' && method === 'GET') {
    const job = jobState(seg[3] ?? '', v.id);
    return job ? json(200, { job }) : err(404, 'job_not_found');
  }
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
      trashNote(v, n);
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
  if (sub === 'publish' && (method === 'POST' || method === 'DELETE')) {
    if (!need('editor')) return err(403, 'role_too_low');
    if (method === 'DELETE') {
      unpublish(n);
      return new Response(null, { status: 204 });
    }
    if (!n.publicToken) {
      n.publicToken = `pub${newId('')}${Math.random().toString(36).slice(2, 10)}`;
      published.set(n.publicToken, { vaultId: v.id, noteId: n.id });
    }
    const origin = globalThis.location?.origin ?? 'http://localhost:5173';
    return json(200, { token: n.publicToken, url: `${origin}/p/${n.publicToken}` });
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

/**
 * M12: POST folders/move, checked in the server's order: invalid_body, invalid_path,
 * job_running, folder_not_found, path_taken. A failed move with the same from/to is
 * resumable: sending it again doesn't count its own target as taken. The job moves every
 * note (a new version with the same text), subfolder and attachment under `from` to `to`;
 * one whose name is taken at the target stays put and counts as skipped.
 */
function moveFolder(v: Vault, body: Record<string, unknown>): Response {
  if (typeof body.from !== 'string' || typeof body.to !== 'string') {
    return err(400, 'invalid_body');
  }
  let from: string;
  let to: string;
  try {
    from = normalizePath(body.from);
    to = normalizePath(body.to);
  } catch {
    return err(400, 'invalid_path');
  }
  if (checkFolderMove(from, to)) return err(400, 'invalid_path');
  const moves = [...jobs.values()].filter((j) => j.vaultId === v.id && j.kind === 'move');
  const running = moves.find((j) => {
    const status = jobState(j.id, v.id)?.status;
    return status === 'queued' || status === 'running';
  });
  if (running) return json(409, { error: 'job_running', jobId: running.id });
  const stored = folderLookup(v)(from);
  if (stored === undefined) return err(404, 'folder_not_found');
  from = stored;
  if (/\.md$/i.test(to)) {
    const note = [...v.notes.values()].some((n) => pathKey(n.path) === pathKey(to));
    return err(note ? 409 : 400, note ? 'path_taken' : 'invalid_path');
  }
  const resuming = moves.some(
    (j) =>
      jobState(j.id, v.id)?.status === 'failed' &&
      pathKey(j.from ?? '') === pathKey(from) &&
      pathKey(j.to ?? '') === pathKey(to),
  );
  if (pathKey(from) !== pathKey(to) && !resuming) {
    const k = pathKey(to);
    const busy =
      [...v.folders].some((f) => pathKey(f) === k) ||
      [...v.notes.values()].some((n) => pathKey(n.path) === k || isUnderFolder(n.path, to));
    if (busy) return err(409, 'path_taken');
  }
  const fail = mockTiming.failNextMove;
  mockTiming.failNextMove = false;
  const job = newJob(
    v,
    'move',
    (j) => {
      if (fail) return { ...j, status: 'failed', error: 'timeout' };
      let notes = 0;
      let skipped = 0;
      for (const n of [...v.notes.values()]) {
        if (!isUnderFolder(n.path, from)) continue;
        const next = remapPath(n.path, from, to);
        if (pathKey(next) !== pathKey(n.path) && pathTaken(v, next, n.id)) {
          skipped++;
          continue;
        }
        n.path = next;
        const cur = latest(n);
        n.versions.push({ ...cur, version: cur.version + 1, updatedAt: now(), updatedBy: me.id });
        notes++;
      }
      const moved = [...v.folders].filter((f) => isUnderFolder(f, from));
      for (const f of moved) v.folders.delete(f);
      for (const f of moved) v.folders.add(remapPath(f, from, to));
      addParents(v, `${to}/x`);
      const files = moveFilesUnder(v.id, from, to);
      skipped += files.skipped;
      // What stayed behind keeps its folders.
      for (const n of v.notes.values()) if (isUnderFolder(n.path, from)) addParents(v, n.path);
      for (const f of files.left) addParents(v, `${f}/x`);
      return {
        ...j,
        status: 'done',
        stats: { notes, files: files.moved, skipped, renamed: 0 },
      };
    },
    { from, to },
  );
  return json(202, { job });
}

/** 32-bit FNV-1a as hex: enough to tell tree bodies apart in the mock. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** M10: POST notes-batch. Deduped ids; over budget -> the rest are deferred, in order. */
function notesBatch(v: Vault, body: Record<string, unknown>): Response {
  const raw = body.ids;
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
    return err(400, 'invalid_body');
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > MAX_BATCH_NOTES) return err(400, 'invalid_body');
  const notes: Note[] = [];
  const missing: string[] = [];
  const deferred: string[] = [];
  let bytes = 0;
  for (const id of ids) {
    if (deferred.length) {
      deferred.push(id);
      continue;
    }
    const n = v.notes.get(id);
    if (!n) {
      missing.push(id);
      continue;
    }
    const note = noteOf(n);
    const size = JSON.stringify(note).length;
    if (notes.length > 0 && bytes + size > mockLimits.batchBytes) {
      deferred.push(id);
      continue;
    }
    bytes += size;
    notes.push(note);
  }
  return json(200, { notes, missing, deferred });
}

function handleTrash(
  v: Vault,
  need: (r: Role) => boolean,
  rest: string[],
  method: string,
): Response {
  const [kind, id, action] = rest;
  if (!kind) {
    if (method === 'GET') {
      const notes = [...v.trash.values()]
        .map(trashedOf)
        .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
      return json(200, { notes, files: fileTrash.list(v.id) });
    }
    if (method !== 'DELETE') return err(404, 'not_found');
    if (!need('editor')) return err(403, 'forbidden');
    v.trash.clear();
    fileTrash.empty(v.id);
    return new Response(null, { status: 204 });
  }
  if (!need('editor')) return err(403, 'forbidden');
  if (kind === 'notes') {
    const t = v.trash.get(id ?? '');
    if (!t) return err(404, 'trash_not_found');
    if (action === 'restore' && method === 'POST') return json(200, restoreNote(v, t));
    if (!action && method === 'DELETE') {
      v.trash.delete(t.note.id);
      return new Response(null, { status: 204 });
    }
  }
  if (kind === 'files') {
    if (action === 'restore' && method === 'POST') {
      const meta = fileTrash.restore(v.id, id ?? '', folderLookup(v), mkdirOf(v));
      return meta ? json(200, meta) : err(404, 'trash_not_found');
    }
    if (!action && method === 'DELETE') {
      return fileTrash.purge(v.id, id ?? '')
        ? new Response(null, { status: 204 })
        : err(404, 'trash_not_found');
    }
  }
  return err(404, 'not_found');
}

/** Pretend import: a real one unzips; the mock adds one note describing the upload. */
function handleImport(
  v: Vault,
  need: (r: Role) => boolean,
  rest: string[],
  method: string,
  body: Record<string, unknown>,
): Response {
  if (method !== 'POST') return err(404, 'not_found');
  if (!need('editor')) return err(403, 'forbidden');
  const [jobId, action] = rest;
  if (!jobId) {
    const size = body.size;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) {
      return err(400, 'invalid_body');
    }
    if (size > MAX_IMPORT_BYTES) return err(413, 'import_too_large');
    const job = newJob(v, 'import', (j) => {
      const zip = takeUpload(key);
      if (!zip) return { ...j, status: 'failed', error: 'invalid_archive' };
      let p = 'Imported/Import notes.md';
      for (let i = 2; pathTaken(v, p); i++) p = `Imported/Import notes ${i}.md`;
      insertNote(
        v,
        p,
        `The mock API can't unzip, so this note stands in for the ${zip.size}-byte archive you imported.\n`,
      );
      return { ...j, status: 'done', stats: { notes: 1, files: 0, skipped: 0, renamed: 0 } };
    });
    const key = `imports/${v.id}/${job.id}.zip`;
    const stored = jobs.get(job.id);
    if (stored) stored.readyAt = Number.POSITIVE_INFINITY; // waits for /start
    return json(201, {
      job,
      upload: {
        url: `mock-upload:${key}`,
        fields: { key, Policy: 'mock', 'X-Amz-Signature': 'mock' },
      },
    });
  }
  const j = jobs.get(jobId);
  if (!j || j.vaultId !== v.id || action !== 'start') return err(404, 'job_not_found');
  j.readyAt = Date.now() + mockTiming.jobMs;
  return json(202, { job: jobState(jobId, v.id) });
}

/** Claude connections: one pending (to try Approve) and one approved, like a fresh sign-in. */
const HOUR = 3_600_000;
const mcpConns: McpConnection[] = [
  {
    id: 'conn-pending',
    status: 'pending',
    createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  },
  {
    id: 'conn-approved',
    status: 'approved',
    createdAt: new Date(Date.now() - 72 * HOUR).toISOString(),
    approvedAt: new Date(Date.now() - 72 * HOUR).toISOString(),
    lastUsedAt: new Date(Date.now() - 3 * HOUR).toISOString(),
  },
];

/** GET /api/mcp/connections, POST .../{id}/approve|revoke (packages/core "MCP connections"). */
function handleMcpConnections(method: string, rest: string[]): Response {
  if (rest.length === 0 && method === 'GET') {
    const live = mcpConns.filter(
      (c) => c.status !== 'pending' || Date.now() - Date.parse(c.createdAt) < 24 * HOUR,
    );
    const rank = (c: McpConnection) => (c.status === 'pending' ? 0 : 1);
    const connections = [...live].sort(
      (a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt),
    );
    return json(200, { connections });
  }
  const [id, action] = rest;
  if (rest.length !== 2 || method !== 'POST' || (action !== 'approve' && action !== 'revoke')) {
    return err(404, 'not_found');
  }
  const i = mcpConns.findIndex((c) => c.id === id);
  const c = mcpConns[i];
  if (!c) return err(404, 'connection_not_found');
  let next: McpConnection;
  if (action === 'approve') {
    if (c.status !== 'pending') return err(409, 'connection_state');
    if (Date.now() - Date.parse(c.createdAt) >= 24 * HOUR) return err(409, 'connection_expired');
    next = { ...c, status: 'approved', approvedAt: now() };
  } else {
    if (c.status === 'revoked') return err(409, 'connection_state');
    next = { ...c, status: 'revoked', revokedAt: now() };
  }
  mcpConns[i] = next;
  return json(200, { connection: next });
}

/** GET /api/public/{token}[/files/{name}]: no auth, like the real route. */
function handlePublic(rest: string[]): Response {
  const [token, files, name] = rest;
  const where = published.get(token ?? '');
  const v = where && vaults.get(where.vaultId);
  const n = where && v?.notes.get(where.noteId);
  if (!n || !v) return err(404, 'not_found');
  const robots = { 'X-Robots-Tag': 'noindex' };
  if (!files) {
    const { title, updatedAt } = metaOf(n);
    return json(200, { title, body: latest(n).body, updatedAt }, robots);
  }
  if (files !== 'files' || !name || rest.length > 3) return err(404, 'not_found');
  const embedded = [...latest(n).body.matchAll(/!\[\[([^[\]\n|#]+)[^\]\n]*\]\]/g)].some(
    (m) => (m[1] ?? '').trim().toLowerCase() === name.toLowerCase(),
  );
  const folder = n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '';
  const to = embedded ? mockFileUrlByName(v.id, name, folder) : undefined;
  if (!to) return err(404, 'not_found');
  return new Response(null, { status: 302, headers: { Location: to, ...robots } });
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
  // M10: the in-memory API is "unreachable" while the browser is offline (devtools, airplane).
  if (browserOffline()) throw new TypeError('Failed to fetch');
  await new Promise((r) => setTimeout(r, 120 + Math.random() * 120));
  if (browserOffline()) throw new TypeError('Failed to fetch');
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
  // Public pages: an <img> can't reach the in-memory route, so follow its 302 here.
  setPublicFileResolver(async (token, name) => {
    const res = await handle(
      `/api/public/${encodeURIComponent(token)}/files/${encodeURIComponent(name)}`,
      {},
    );
    return res.headers.get('Location') ?? 'about:blank';
  });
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
