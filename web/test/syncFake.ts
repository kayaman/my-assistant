/** An in-memory server for the sync engine tests: just the routes the engine uses. */
import type { Note, NoteMeta, NotesBatchRes, Tree } from '@notes/core';
import { NotFoundError, PathTakenError, type TreeResult, type WriteResult } from '../src/api';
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
    const tag = `"${listed.map((n) => `${n.id}:${n.version}:${n.path}`).join(',')}"`;
    if (etag === tag) return { kind: 'notModified' };
    const tree: Tree = { folders: [], notes: listed.map((n) => this.meta(n)) };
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
    req: { body: string },
  ): Promise<WriteResult> {
    this.hit('save', vaultId, id, version, req.body);
    const n = this.notes.get(id);
    if (!n) throw new NotFoundError(404, 'not_found');
    if (n.version !== version) {
      return { kind: 'conflict', conflict: { error: 'version_conflict', current: n } };
    }
    const next = { ...n, body: req.body, version: version + 1 };
    this.notes.set(id, next);
    return { kind: 'saved', meta: this.meta(next) };
  }
  async createNote(vaultId: string, req: { path: string; body?: string }): Promise<Note> {
    this.hit('create', vaultId, req.path, req.body);
    const taken = [...this.notes.values()].some(
      (n) => n.path.toLowerCase() === req.path.toLowerCase(),
    );
    if (taken) throw new PathTakenError(409, 'path_taken');
    return this.add(req.path, req.body ?? '');
  }
}
