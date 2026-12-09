/** An in-memory server for the sync engine tests: just the routes the engine uses. */
import {
  type FileUrlRes,
  type Note,
  type NoteMeta,
  type NotesBatchRes,
  pathKey,
  type Tree,
  type TreeFile,
} from '@notes/core';
import {
  ApiError,
  type DeleteResult,
  NotFoundError,
  PathTakenError,
  type TreeResult,
  type WriteResult,
} from '../src/api';
import type { SyncApi } from '../src/offline/sync';

export type Call = { op: string; args: unknown[] };

export class FakeServer implements SyncApi {
  notes = new Map<string, Note>();
  calls: Call[] = [];
  /** When set, every call fails like a dropped connection. */
  down = false;
  /** notes-batch returns at most this many notes and defers the rest. */
  batchLimit = 100;
  /** Ids the tree doesn't list yet (it is eventually consistent; GET and batch are not). */
  treeLag = new Set<string>();
  /** Explicit folders (the tree lists them next to the notes' own folders). */
  folders = new Set<string>();
  /** M11b: ready attachments, listed in the tree; their bytes are `fake:<id>` URLs' bodies. */
  files: TreeFile[] = [];
  /** File ids whose /url fails (403) until removed. */
  failUrl = new Set<string>();
  /** Leave `files` out of the tree, like a pre-M11b server. */
  noFilesInTree = false;
  private seq = 0;

  constructor(readonly vaultId = 'v') {}

  add(path: string, body: string, version = 1): Note {
    const id = `n${++this.seq}`;
    const note: Note = {
      id,
      path,
      title: path.replace(/\.md$/, ''),
      tags: [],
      version,
      updatedAt: '2026-12-08T00:00:00.000Z',
      updatedBy: 'u1',
      body,
    };
    this.notes.set(id, note);
    return note;
  }
  /** Another device saves. */
  edit(id: string, body: string): Note {
    const n = this.notes.get(id);
    if (!n) throw new Error('no note');
    const next = { ...n, body, version: n.version + 1 };
    this.notes.set(id, next);
    return next;
  }
  /** Another device renames or moves a note. */
  rename(id: string, path: string): Note {
    const n = this.notes.get(id);
    if (!n) throw new Error('no note');
    const next = {
      ...n,
      path,
      title: (path.split('/').pop() ?? path).replace(/\.md$/, ''),
      version: n.version + 1,
    };
    this.notes.set(id, next);
    return next;
  }
  /** Another device deletes a note. */
  trash(id: string): void {
    if (!this.notes.delete(id)) throw new Error('no note');
  }
  ops(): string[] {
    return this.calls.map((c) => c.op);
  }

  private hit(op: string, ...args: unknown[]) {
    this.calls.push({ op, args });
    if (this.down) throw new TypeError('Failed to fetch');
  }
  private meta(n: Note): NoteMeta {
    const { body: _b, ...m } = n;
    return m;
  }
  async treeIfChanged(vaultId: string, etag?: string): Promise<TreeResult> {
    this.hit('tree', vaultId, etag);
    const listed = [...this.notes.values()].filter((n) => !this.treeLag.has(n.id));
    const files = this.files.map((f) => `${f.id}:${f.folder}`).join(',');
    const tag = `"${listed.map((n) => `${n.id}:${n.version}:${n.path}`).join(',')}|${[...this.folders].join(',')}|${files}"`;
    if (etag === tag) return { kind: 'notModified' };
    const tree: Tree = { folders: [...this.folders], notes: listed.map((n) => this.meta(n)) };
    if (!this.noFilesInTree) tree.files = this.files.map((f) => ({ ...f }));
    return { kind: 'tree', tree, etag: tag };
  }
  async notesBatch(vaultId: string, ids: string[]): Promise<NotesBatchRes> {
    this.hit('batch', vaultId, ids);
    const res: NotesBatchRes = { notes: [], missing: [], deferred: [] };
    for (const id of ids) {
      const n = this.notes.get(id);
      if (!n) res.missing.push(id);
      else if (res.notes.length >= this.batchLimit) res.deferred.push(id);
      else res.notes.push(n);
    }
    return res;
  }
  async getNote(vaultId: string, id: string): Promise<Note> {
    this.hit('get', vaultId, id);
    const n = this.notes.get(id);
    if (!n) throw new NotFoundError(404, 'not_found');
    return n;
  }
  async saveNote(
    vaultId: string,
    id: string,
    version: number,
    req: { body: string; path?: string },
  ): Promise<WriteResult> {
    this.hit(
      'save',
      vaultId,
      id,
      version,
      ...(req.path === undefined ? [req.body] : [req.body, req.path]),
    );
    const n = this.notes.get(id);
    if (!n) throw new NotFoundError(404, 'not_found');
    if (n.version !== version) {
      return { kind: 'conflict', conflict: { error: 'version_conflict', current: n } };
    }
    const path = req.path ?? n.path;
    const clash = [...this.notes.values()].some(
      (o) => o.id !== id && pathKey(o.path) === pathKey(path),
    );
    if (clash) throw new PathTakenError(409, 'path_taken');
    const title =
      req.path !== undefined ? (path.split('/').pop() ?? path).replace(/\.md$/, '') : n.title;
    const next = { ...n, body: req.body, path, title, version: version + 1 };
    this.notes.set(id, next);
    return { kind: 'saved', meta: this.meta(next) };
  }
  async createNote(vaultId: string, req: { path: string; body?: string }): Promise<Note> {
    this.hit('create', vaultId, req.path, req.body);
    const taken = [...this.notes.values()].some((n) => pathKey(n.path) === pathKey(req.path));
    if (taken) throw new PathTakenError(409, 'path_taken');
    return this.add(req.path, req.body ?? '');
  }
  async deleteNote(vaultId: string, id: string, version?: number): Promise<DeleteResult> {
    this.hit('delete', vaultId, id, version);
    const n = this.notes.get(id);
    if (!n) throw new NotFoundError(404, 'not_found');
    if (version !== undefined && n.version !== version) {
      return { kind: 'conflict', conflict: { error: 'version_conflict', current: n } };
    }
    this.notes.delete(id);
    return { kind: 'deleted' };
  }
  async fileUrl(vaultId: string, fileId: string): Promise<FileUrlRes> {
    this.hit('fileUrl', vaultId, fileId);
    if (this.failUrl.has(fileId)) throw new ApiError(403, 'forbidden');
    return { url: `fake:${fileId}`, expiresAt: '2999-01-01T00:00:00Z' };
  }
  /** Adds a ready attachment (another device uploaded it). */
  addFile(id: string, folder: string, size = 4): TreeFile {
    const f: TreeFile = { id, name: `${id}.png`, folder, size, contentType: 'image/png' };
    this.files.push(f);
    return f;
  }
  /** Creates the folder and its ancestors, adopting the casing of folders that exist. */
  async createFolder(vaultId: string, req: { path: string }): Promise<{ path: string }> {
    this.hit('createFolder', vaultId, req.path);
    const known = new Map<string, string>();
    for (const f of this.folders) known.set(pathKey(f), f);
    for (const n of this.notes.values()) {
      const parts = n.path.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const f = parts.slice(0, i).join('/');
        if (!known.has(pathKey(f))) known.set(pathKey(f), f);
      }
    }
    const parts = req.path.split('/');
    let path = '';
    for (const part of parts) {
      const next = path ? `${path}/${part}` : part;
      path = known.get(pathKey(next)) ?? next;
      if (![...this.folders].some((f) => pathKey(f) === pathKey(path))) this.folders.add(path);
    }
    return { path };
  }
  async deleteFolder(vaultId: string, path: string): Promise<void> {
    this.hit('deleteFolder', vaultId, path);
    const under = `${pathKey(path)}/`;
    const busy =
      [...this.notes.values()].some((n) => pathKey(n.path).startsWith(under)) ||
      [...this.folders].some((f) => pathKey(f).startsWith(under));
    if (busy) throw new ApiError(409, 'folder_not_empty');
    for (const f of this.folders) if (pathKey(f) === pathKey(path)) this.folders.delete(f);
  }
}
