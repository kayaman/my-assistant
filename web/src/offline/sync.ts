/**
 * M10 sync engine, independent of React (packages/core/src/api.ts "M10" has the rules).
 *
 * - Pull: GET tree with If-None-Match; every note whose version differs from the local copy
 *   (or that isn't held yet) is fetched through notes-batch (deferred ids are asked again);
 *   local notes gone from the tree are dropped unless the outbox still has entries for them
 *   or this device wrote them in the last RECENT_WRITE_MS (the tree is eventually
 *   consistent: right after a create it can still lack the note).
 * - Push: the outbox is replayed in order. A save is a PUT with If-Match baseVersion; a 409
 *   becomes a draft plus a `conflict` event (nothing is overwritten); a 404 (trashed
 *   elsewhere) becomes a create at the same path, so offline text is never dropped. A
 *   create is a POST that retries "<name> 2.md", "<name> 3.md"… on path_taken; then the temp
 *   id is swapped for the real one everywhere (`created` event).
 * - Online means navigator.onLine AND the last request reached the server. It polls the
 *   open vault every 30 s while the document is visible and the other vaults every 5 minutes
 *   (and on the first run); at once when back online, and on focus/visible unless a run
 *   started in the last 10 s; with backoff after failures.
 * - Tabs: every run (replay + pulls) holds the Web Lock `notes-sync:<userId>`, so two tabs
 *   never replay the shared outbox at once. Only the leader tab (holder of
 *   `notes-leader:<userId>`, requested while visible) polls on a timer. What a run does
 *   (note events, tree changes, the sync time) goes to the other tabs on a BroadcastChannel.
 */
import { MAX_BATCH_NOTES, type Note, type NoteMeta, type Tree } from '@notes/core';
import { type Api, ApiError, NotFoundError, PathTakenError, type WriteResult } from '../api';
import { clearDraft, type Draft, stashDraft, takeDraft } from '../drafts';
import { isNetworkError } from './net';
import { noteIdOf } from './outbox';
import type { Failure, LocalStore, OutboxEntry, OutboxItem } from './store';

export { isNetworkError } from './net';

export type SyncApi = Pick<
  Api,
  | 'treeIfChanged'
  | 'notesBatch'
  | 'getNote'
  | 'saveNote'
  | 'createNote'
  | 'deleteNote'
  | 'createFolder'
  | 'deleteFolder'
>;

export type SyncStatus = {
  /** navigator.onLine and the last request reached the server. */
  online: boolean;
  syncing: boolean;
  /** Outbox entries waiting to be sent. */
  pending: number;
  /** Outbox entries the server refused for good (kept until copied/discarded). */
  failed?: number;
  lastSyncedAt?: number;
  /** The last error that wasn't a dropped connection. */
  error?: string;
};

export type NoteEvent =
  /** A queued save reached the server. */
  | { kind: 'saved'; vaultId: string; noteId: string; version: number; body: string }
  /** A queued save hit a newer version: `body` is kept as a draft. */
  | { kind: 'conflict'; vaultId: string; noteId: string; current: Note; body: string }
  /** A newer version from somewhere else arrived. */
  | { kind: 'remote'; vaultId: string; note: Note }
  /** A note created offline (or recreated after a 404) now has a real id. */
  | { kind: 'created'; vaultId: string; tempId: string; note: Note }
  /** The note is gone from the server (and had nothing queued). */
  | { kind: 'gone'; vaultId: string; noteId: string }
  /** The server refused a queued write for good; it is kept, marked failed, never resent. */
  | {
      kind: 'failed';
      vaultId: string;
      noteId: string;
      seq: number;
      status: number;
      message: string;
    };

export type SaveResult = WriteResult | { kind: 'queued' };

export type DraftPort = {
  stash: (vaultId: string, noteId: string, draft: Draft) => void;
  take: (vaultId: string, noteId: string) => Draft | undefined;
  clear: (vaultId: string, noteId: string) => void;
};

export type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };

/** The part of navigator.locks the engine uses. */
export type LockManagerLike = {
  request<T>(name: string, cb: () => Promise<T>): Promise<T>;
};

/** The part of BroadcastChannel the engine uses. */
export type ChannelLike = {
  postMessage(data: unknown): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  close(): void;
};

/** What one tab tells the others. */
type TabMessage =
  | { t: 'note'; e: NoteEvent }
  | { t: 'tree'; vaultId: string }
  | { t: 'synced'; at: number; vaults: string[] }
  | { t: 'outbox' };

export type SyncDeps = {
  api: SyncApi;
  store: LocalStore;
  userId?: string;
  drafts?: DraftPort;
  /** Defaults to navigator.onLine. */
  isOnline?: () => boolean;
  timers?: Timers;
  intervalMs?: number;
  newTempId?: () => string;
  /** Defaults to Date.now. */
  now?: () => number;
  /** Defaults to navigator.locks; null runs without locks (one tab assumed). */
  locks?: LockManagerLike | null;
  /** Defaults to a BroadcastChannel per user (when userId is set); null: no other tabs. */
  channel?: ChannelLike | null;
};

export type SyncEnv = {
  win: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  doc: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {
    visibilityState: string;
  };
};

/** The note isn't held locally and the network is unreachable. */
export class NotAvailableOffline extends Error {
  override name = 'NotAvailableOffline';
}

/** Worth retrying later (connection, server trouble, auth); anything else is final. */
const transient = (e: unknown) =>
  !(e instanceof ApiError) || e.status >= 500 || e.status === 429 || e.status === 401;

/** Vaults other than the open one are pulled this often. */
export const OTHER_VAULTS_MS = 300_000;
/** Focus/visible start a sync only if none started this recently. */
export const FOCUS_THROTTLE_MS = 10_000;

/** A note written here this recently is never dropped for missing from the tree. */
export const RECENT_WRITE_MS = 120_000;

const BACKOFF_START = 5000;
const BACKOFF_MAX = 300_000;
export const backoffMs = (failures: number) =>
  Math.min(BACKOFF_START * 2 ** Math.max(0, failures - 1), BACKOFF_MAX);

const defaultDrafts: DraftPort = {
  stash: (v, id, d) => void stashDraft(v, id, d),
  take: (v, id) => takeDraft(v, id),
  clear: (v, id) => clearDraft(v, id),
};
const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

const titleOf = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/i, '');
const numbered = (path: string, i: number) => path.replace(/(\.md)?$/i, ` ${i}.md`);
const refersTo = (e: OutboxEntry, id: string) => noteIdOf(e) === id;
const metaOf = ({ body: _b, ...meta }: Note): NoteMeta => meta;

type Listener<T> = (value: T) => void;

export class SyncEngine {
  private vaults: string[] = [];
  private active: string | undefined;
  private reachable = true;
  private failures = 0;
  private running: Promise<void> | undefined;
  private again = false;
  private timer: unknown;
  private env: SyncEnv | undefined;
  private unlisten: (() => void) | undefined;
  private disposed = false;
  /** `${vaultId}/${tempId}` -> real id, for editors still holding a temp id. */
  private remapped = new Map<string, string>();
  private readonly statusListeners = new Set<Listener<SyncStatus>>();
  private readonly noteListeners = new Set<Listener<NoteEvent>>();
  private readonly treeListeners = new Set<(vaultId: string, tree: Tree) => void>();
  private readonly drafts: DraftPort;
  private readonly timers: Timers;
  private readonly intervalMs: number;
  private readonly locks: LockManagerLike | null;
  private readonly channel: ChannelLike | null;
  /** This tab polls for every tab (holds the leader lock, or there are no locks). */
  private leader = false;
  private leaderWanted = false;
  private leaderRequested = false;
  private releaseLeader: (() => void) | undefined;
  /** When each vault was last pulled (by any tab), and when the last run started. */
  private readonly lastPulled = new Map<string, number>();
  private lastRunAt = Number.NEGATIVE_INFINITY;
  status: SyncStatus;

  constructor(private readonly deps: SyncDeps) {
    this.drafts = deps.drafts ?? defaultDrafts;
    this.timers = deps.timers ?? defaultTimers;
    this.intervalMs = deps.intervalMs ?? 30_000;
    this.locks =
      deps.locks !== undefined
        ? deps.locks
        : ((globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks ?? null);
    this.channel =
      deps.channel !== undefined
        ? deps.channel
        : deps.userId && typeof BroadcastChannel === 'function'
          ? (new BroadcastChannel(`notes-sync:${deps.userId}`) as unknown as ChannelLike)
          : null;
    if (this.channel) this.channel.onmessage = (ev) => void this.onTabMessage(ev.data);
    this.status = { online: this.navOnline(), syncing: false, pending: 0 };
    void this.countPending();
  }

  /** The vaults to keep in sync; `active` (the open one) goes first. */
  setVaults(ids: string[], active?: string): void {
    const switched = active !== this.active;
    this.vaults = [...ids];
    this.active = active;
    // A newly opened vault may not be due yet: pull it now (joins a running sync).
    if (switched && active && this.env) void this.sync();
  }

  subscribe(fn: Listener<SyncStatus>): () => void {
    this.statusListeners.add(fn);
    return () => void this.statusListeners.delete(fn);
  }
  onNote(fn: Listener<NoteEvent>): () => void {
    this.noteListeners.add(fn);
    return () => void this.noteListeners.delete(fn);
  }
  /** The local view of a vault's tree changed (pull, offline create). */
  onTree(fn: (vaultId: string, tree: Tree) => void): () => void {
    this.treeListeners.add(fn);
    return () => void this.treeListeners.delete(fn);
  }

  /** Online as far as we know: the browser says so and the last request got through. */
  get online(): boolean {
    return this.navOnline() && this.reachable;
  }

  // ---------------------------------------------------------------- scheduling

  start(env: SyncEnv): () => void {
    this.unlisten?.();
    this.env = env;
    const now = () => void this.sync();
    // Focus and tab switches come in bursts: one sync per FOCUS_THROTTLE_MS is plenty.
    const soon = () => {
      if (this.now() - this.lastRunAt >= FOCUS_THROTTLE_MS) now();
    };
    const offline = () => this.setStatus({ online: false });
    const visibility = () => {
      if (env.doc.visibilityState === 'visible') {
        this.lead();
        soon();
      } else {
        this.resign();
        this.clearTimer();
      }
    };
    env.win.addEventListener('focus', soon);
    env.win.addEventListener('online', now);
    env.win.addEventListener('offline', offline);
    env.doc.addEventListener('visibilitychange', visibility);
    this.unlisten = () => {
      env.win.removeEventListener('focus', soon);
      env.win.removeEventListener('online', now);
      env.win.removeEventListener('offline', offline);
      env.doc.removeEventListener('visibilitychange', visibility);
    };
    if (env.doc.visibilityState === 'visible') this.lead();
    now();
    return () => this.stop();
  }

  stop(): void {
    this.unlisten?.();
    this.unlisten = undefined;
    this.env = undefined;
    this.resign();
    this.clearTimer();
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close();
    }
    this.statusListeners.clear();
    this.noteListeners.clear();
    this.treeListeners.clear();
  }

  /** Resolves once no sync is running. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Replay the outbox, then pull every vault. Joins a sync already running. */
  sync(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const run = async () => {
      do {
        this.again = false;
        await this.runOnce();
      } while (this.again && !this.disposed);
    };
    this.running = run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Runs `fn` holding this user's sync lock: one tab at a time replays and pulls. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.locks) return fn();
    return this.locks.request(`notes-sync:${this.deps.userId ?? ''}`, fn);
  }

  private async runOnce(): Promise<void> {
    if (!this.navOnline()) {
      this.setStatus({ online: false });
      await this.countPending();
      return; // the `online` event starts the next one
    }
    this.setStatus({ syncing: true });
    this.lastRunAt = this.now();
    const pulled: string[] = [];
    try {
      await this.exclusive(async () => {
        await this.replay();
        // The open vault every run; the others once they are OTHER_VAULTS_MS old.
        const due = (v: string) =>
          v === this.active ||
          this.now() - (this.lastPulled.get(v) ?? Number.NEGATIVE_INFINITY) >= OTHER_VAULTS_MS;
        const order = this.active
          ? [this.active, ...this.vaults.filter((v) => v !== this.active)]
          : this.vaults;
        for (const v of order.filter(due)) {
          if (this.disposed) return;
          try {
            await this.pullVault(v);
            this.lastPulled.set(v, this.now());
            pulled.push(v);
          } catch (e) {
            if (transient(e)) throw e; // a vault we lost access to doesn't stop the others
          }
        }
      });
      if (this.disposed) return;
      this.failures = 0;
      this.reachable = true;
      const at = Date.now();
      this.setStatus({ online: this.navOnline(), lastSyncedAt: at, error: undefined });
      this.post({ t: 'synced', at, vaults: pulled });
      this.schedule(this.intervalMs);
    } catch (e) {
      this.failures++;
      if (isNetworkError(e)) this.reachable = false;
      else this.setStatus({ error: e instanceof Error ? e.message : String(e) });
      this.setStatus({ online: this.online });
      this.schedule(backoffMs(this.failures));
    } finally {
      await this.countPending();
      this.setStatus({ syncing: false });
    }
  }

  /** Ask to be the polling tab while this one is visible (granted when no other tab is). */
  private lead(): void {
    if (this.disposed) return;
    this.leaderWanted = true;
    if (!this.locks) {
      this.leader = true;
      return;
    }
    if (this.leaderRequested) return;
    this.leaderRequested = true;
    void this.locks
      .request(`notes-leader:${this.deps.userId ?? ''}`, () => {
        if (!this.leaderWanted || this.disposed) return Promise.resolve();
        this.leader = true;
        // Took over from another tab: poll from here on.
        if (!this.running) this.schedule(this.intervalMs);
        return new Promise<void>((resolve) => {
          this.releaseLeader = resolve;
        });
      })
      .finally(() => {
        this.leaderRequested = false;
        this.leader = false;
        // Hidden and shown again while the request was waiting: ask again.
        if (this.leaderWanted && !this.disposed) this.lead();
      });
  }

  private resign(): void {
    this.leaderWanted = false;
    this.leader = false;
    this.releaseLeader?.();
    this.releaseLeader = undefined;
  }

  private schedule(ms: number): void {
    this.clearTimer();
    if (!this.env || this.disposed || this.env.doc.visibilityState !== 'visible') return;
    if (!this.leader) return; // the leader tab polls for everyone
    this.timer = this.timers.set(() => void this.sync(), ms);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private navOnline(): boolean {
    if (this.deps.isOnline) return this.deps.isOnline();
    return globalThis.navigator?.onLine !== false;
  }

  private markReachable(): void {
    if (this.reachable && this.status.online) return;
    this.reachable = true;
    this.setStatus({ online: this.online });
  }

  private markUnreachable(): void {
    this.reachable = false;
    this.failures++;
    this.setStatus({ online: false });
    this.schedule(backoffMs(this.failures));
  }

  // ---------------------------------------------------------------- pull

  /** Bring one vault's local copy up to date with the server. */
  async pullVault(vaultId: string): Promise<void> {
    if (this.disposed) return;
    const { store, api } = this.deps;
    const stored = await store.getTree(vaultId);
    const res = await api.treeIfChanged(vaultId, stored?.etag);
    this.reachable = true;
    const tree = res.kind === 'tree' ? res.tree : stored?.tree;
    if (!tree) return;
    let local = await store.noteVersions(vaultId);
    const pending = await this.pendingIds(vaultId);
    const isNewer = (n: { id: string; version: number }) => !((local.get(n.id) ?? -1) >= n.version);
    let changed = res.kind === 'tree';
    const gone = new Set<string>();

    let queue = tree.notes.filter(isNewer).map((n) => n.id);
    while (queue.length && !this.disposed) {
      const batch = await api.notesBatch(vaultId, queue.slice(0, MAX_BATCH_NOTES));
      local = await store.noteVersions(vaultId); // own saves may have landed meanwhile
      // Only what is still newer inside the write transaction is stored (and announced).
      const fresh = await store.putNotes(vaultId, batch.notes.filter(isNewer));
      for (const note of fresh) {
        if (local.has(note.id)) this.emitNote({ kind: 'remote', vaultId, note });
      }
      for (const id of batch.missing) gone.add(id);
      changed ||= fresh.length > 0;
      if (batch.notes.length === 0 && batch.deferred.length > 0) break; // no progress
      queue = [...batch.deferred, ...queue.slice(MAX_BATCH_NOTES)];
    }

    const inTree = new Set(tree.notes.map((n) => n.id));
    for (const id of local.keys()) if (!inTree.has(id)) gone.add(id);
    // Read after `local`: a note held there was marked before it was stored.
    const recent = await store.recentWrites(vaultId, this.now() - RECENT_WRITE_MS);
    const drop = [...gone].filter((id) => local.has(id) && !pending.has(id) && !recent.has(id));
    if (drop.length) {
      await store.deleteNotes(vaultId, drop);
      for (const noteId of drop) this.emitNote({ kind: 'gone', vaultId, noteId });
      changed = true;
    }
    if (res.kind === 'tree') await store.putTree(vaultId, res.tree, res.etag);
    if (changed) await this.emitTree(vaultId);
  }

  // ---------------------------------------------------------------- push

  /** Send queued writes in order; stops (throws) at a dropped connection or server trouble. */
  async replay(): Promise<void> {
    while (!this.disposed) {
      const item = (await this.deps.store.outbox()).find(
        (i) => !i.failed && (i.entry.kind === 'save' || i.entry.kind === 'create'),
      );
      if (!item) break;
      if (item.entry.kind === 'save') await this.replaySave(item, item.entry);
      else if (item.entry.kind === 'create') await this.replayCreate(item, item.entry);
      await this.countPending();
    }
  }

  private async replaySave(
    item: OutboxItem,
    e: Extract<OutboxEntry, { kind: 'save' }>,
  ): Promise<void> {
    const { store, api } = this.deps;
    const { vaultId, seq } = item;
    const text = e.body ?? ''; // M10 saves always carry a body
    let r: WriteResult;
    try {
      r = await api.saveNote(vaultId, e.noteId, e.baseVersion, { body: text });
    } catch (err) {
      if (err instanceof NotFoundError) {
        // Trashed or deleted elsewhere: keep the text as a new note at the same path.
        const local = await store.getNote(vaultId, e.noteId);
        const path = local?.path ?? 'Recovered note.md';
        await store.updateEntry(seq, { kind: 'create', tempId: e.noteId, path, body: text });
        return;
      }
      return await this.refuse(item, e.noteId, err);
    }
    this.reachable = true;
    if (r.kind === 'saved') {
      await store.markWritten(vaultId, [e.noteId], this.now());
      await store.ackSave(seq, text, r.meta.version);
      await store.putNotes(vaultId, [{ ...r.meta, body: text }]);
      if (this.drafts.take(vaultId, e.noteId)?.body === text) {
        this.drafts.clear(vaultId, e.noteId);
      }
      this.emitNote({
        kind: 'saved',
        vaultId,
        noteId: e.noteId,
        version: r.meta.version,
        body: text,
      });
      return;
    }
    // 409: the local text becomes a draft; the server's copy stays and becomes the local one.
    const latest = (await store.outbox(vaultId)).find((i) => i.seq === seq)?.entry;
    const body = latest?.kind === 'save' ? (latest.body ?? text) : text;
    const current = r.conflict.current;
    this.drafts.stash(vaultId, e.noteId, {
      body,
      baseVersion: e.baseVersion,
      savedAt: new Date().toISOString(),
    });
    await store.removeEntry(seq);
    await store.putNotes(vaultId, [current]);
    this.emitNote({ kind: 'conflict', vaultId, noteId: e.noteId, current, body });
  }

  private async replayCreate(
    item: OutboxItem,
    e: Extract<OutboxEntry, { kind: 'create' }>,
  ): Promise<void> {
    const { store } = this.deps;
    const { vaultId, seq } = item;
    let note: Note;
    try {
      note = await this.createUnique(vaultId, e.path, e.body);
    } catch (err) {
      return await this.refuse(item, e.tempId, err);
    }
    this.reachable = true;
    await store.markWritten(vaultId, [note.id], this.now());
    // Before the ack: a save racing it must already name the real note (see `save`).
    this.remapped.set(`${vaultId}/${e.tempId}`, note.id);
    await store.ackCreate(seq, e.body, note);
    const draft = this.drafts.take(vaultId, e.tempId);
    if (draft) {
      this.drafts.clear(vaultId, e.tempId);
      if (draft.body !== note.body) {
        this.drafts.stash(vaultId, note.id, { ...draft, baseVersion: note.version });
      }
    }
    this.emitNote({ kind: 'created', vaultId, tempId: e.tempId, note });
    await this.emitTree(vaultId);
  }

  /** Transient errors stop the replay; a final refusal marks the entry failed (text kept). */
  private async refuse(item: OutboxItem, noteId: string, err: unknown): Promise<void> {
    if (transient(err)) throw err;
    const failed: Failure =
      err instanceof ApiError
        ? { status: err.status, code: err.code, message: err.message }
        : { status: 0, code: 'error', message: err instanceof Error ? err.message : String(err) };
    await this.deps.store.markFailed(item.seq, failed);
    this.emitNote({
      kind: 'failed',
      vaultId: item.vaultId,
      noteId,
      seq: item.seq,
      status: failed.status,
      message: failed.message,
    });
  }

  /** A note's entries the server refused, oldest first, with the text each holds. */
  async failedFor(
    vaultId: string,
    noteId: string,
  ): Promise<{ seq: number; failed: Failure; body: string }[]> {
    const id = this.resolve(vaultId, noteId);
    const ids = new Set([id, noteId]);
    return (await this.deps.store.outbox(vaultId)).flatMap((i) =>
      i.failed && [...ids].some((x) => refersTo(i.entry, x))
        ? [{ seq: i.seq, failed: i.failed, body: 'body' in i.entry ? (i.entry.body ?? '') : '' }]
        : [],
    );
  }

  /**
   * Drops a failed entry and returns the note as it now reads (the server's copy, fetched if
   * online, plus anything else still queued), or undefined when it only existed offline.
   */
  async discardFailed(vaultId: string, seq: number): Promise<Note | undefined> {
    const { store, api } = this.deps;
    const item = (await store.outbox(vaultId)).find((i) => i.seq === seq && i.failed);
    if (!item) return undefined;
    await store.removeEntry(seq);
    const id = noteIdOf(item.entry) ?? '';
    const others = (await store.outbox(vaultId)).some((i) => refersTo(i.entry, id));
    if (item.entry.kind === 'create' && !others) {
      await store.deleteNotes(vaultId, [id]);
      await this.countPending();
      await this.emitTree(vaultId);
      return undefined;
    }
    if (this.online && !id.startsWith('tmp-')) {
      try {
        await store.putNotes(vaultId, [await api.getNote(vaultId, id)]);
        this.markReachable();
      } catch (e) {
        if (isNetworkError(e)) this.markUnreachable();
        else if (!(e instanceof NotFoundError)) throw e;
      }
    }
    await this.countPending();
    return (await this.readNote(vaultId, id))?.note;
  }

  private async createUnique(vaultId: string, path: string, body: string): Promise<Note> {
    let p = path;
    for (let i = 2; ; i++) {
      try {
        return await this.deps.api.createNote(vaultId, { path: p, body });
      } catch (e) {
        if (!(e instanceof PathTakenError) || i > 50) throw e;
        p = numbered(path, i);
      }
    }
  }

  // ---------------------------------------------------------------- writes from the UI

  /**
   * Save from the editor. Online with nothing queued for the note: a PUT, as before.
   * Offline, after a dropped connection, or behind a queued entry: into the outbox.
   */
  async save(
    vaultId: string,
    noteId: string,
    baseVersion: number,
    body: string,
  ): Promise<SaveResult> {
    const { store, api } = this.deps;
    const id = this.resolve(vaultId, noteId);
    // A temp id whose create was sent: the text goes to the real note. Until the create's
    // ack is stored, its entry (under the temp id) still takes the text; queueSave matches
    // both names in one transaction, so the ack can't slip in between.
    const aliases = id === noteId ? [] : [noteId];
    let base = baseVersion;
    if (id !== noteId) base = Math.max(base, (await store.getNote(vaultId, id))?.version ?? 0);
    const pending = await this.pendingIds(vaultId);
    const queued = pending.has(id) || aliases.some((a) => pending.has(a));
    if (queued || !this.online) {
      await store.queueSave(vaultId, id, base, body, aliases);
      this.setStatus({ online: this.online });
      await this.countPending();
      if (queued && this.online) void this.sync();
      return { kind: 'queued' };
    }
    try {
      const r = await api.saveNote(vaultId, id, base, { body });
      this.markReachable();
      if (r.kind === 'saved') await store.markWritten(vaultId, [id], this.now());
      await store.putNotes(vaultId, [
        r.kind === 'saved' ? { ...r.meta, body } : r.conflict.current,
      ]);
      return r;
    } catch (e) {
      if (!isNetworkError(e)) throw e;
      this.markUnreachable();
      await store.queueSave(vaultId, id, base, body);
      await this.countPending();
      return { kind: 'queued' };
    }
  }

  /** Create a note: on the server when online, else under a temp id in the outbox. */
  async create(vaultId: string, path: string, body: string): Promise<Note> {
    const { store } = this.deps;
    if (this.online) {
      try {
        const note = await this.createUnique(vaultId, path, body);
        this.markReachable();
        await store.markWritten(vaultId, [note.id], this.now());
        await store.putNotes(vaultId, [note]);
        return note;
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        this.markUnreachable();
      }
    }
    const taken = new Set(
      ((await this.readTree(vaultId))?.notes ?? []).map((n) => n.path.toLowerCase()),
    );
    let p = path;
    for (let i = 2; taken.has(p.toLowerCase()); i++) p = numbered(path, i);
    const tempId = this.deps.newTempId?.() ?? `tmp-${crypto.randomUUID()}`;
    const note: Note = {
      id: tempId,
      path: p,
      title: titleOf(p),
      tags: [],
      version: 0,
      updatedAt: new Date().toISOString(),
      updatedBy: this.deps.userId ?? '',
      body,
    };
    await store.queueCreate(vaultId, tempId, p, body);
    await store.putNotes(vaultId, [note]);
    await this.countPending();
    await this.emitTree(vaultId);
    return note;
  }

  // ---------------------------------------------------------------- reads

  /** The stored tree plus notes created offline; undefined if nothing is held. */
  async readTree(vaultId: string): Promise<Tree | undefined> {
    const { store } = this.deps;
    const stored = await store.getTree(vaultId);
    const creates = (await store.outbox(vaultId)).flatMap((i) =>
      i.entry.kind === 'create' ? [i.entry] : [],
    );
    if (!stored && creates.length === 0) return undefined;
    const base = stored?.tree ?? { folders: [], notes: [] };
    const extra: NoteMeta[] = [];
    // Written here moments ago but not in the (eventually consistent) tree yet.
    const listed = new Set(base.notes.map((n) => n.id));
    for (const id of await store.recentWrites(vaultId, this.now() - RECENT_WRITE_MS)) {
      if (listed.has(id)) continue;
      const held = await store.getNote(vaultId, id);
      if (held) extra.push(metaOf(held));
    }
    for (const c of creates) {
      const held = await store.getNote(vaultId, c.tempId);
      const meta = held ? metaOf(held) : undefined;
      extra.push({
        id: c.tempId,
        path: c.path,
        title: titleOf(c.path),
        tags: meta?.tags ?? [],
        version: meta?.version ?? 0,
        updatedAt: meta?.updatedAt ?? new Date().toISOString(),
        updatedBy: meta?.updatedBy ?? this.deps.userId ?? '',
      });
    }
    const ids = new Set(extra.map((n) => n.id));
    const folders = new Set(base.folders);
    for (const n of extra) {
      const parts = n.path.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    }
    return {
      folders: [...folders].sort(),
      notes: [...base.notes.filter((n) => !ids.has(n.id)), ...extra],
    };
  }

  /** The local copy with any queued text applied (`pending`), or undefined. */
  async readNote(
    vaultId: string,
    noteId: string,
  ): Promise<{ note: Note; pending: boolean } | undefined> {
    const { store } = this.deps;
    const id = this.resolve(vaultId, noteId);
    const note = await store.getNote(vaultId, id);
    // The latest text: an unsent entry (newer than any failed one), else a failed one.
    const items = (await store.outbox(vaultId)).filter((i) => refersTo(i.entry, id));
    const entry = (items.filter((i) => !i.failed).at(-1) ?? items.at(-1))?.entry;
    if (!note) return undefined;
    if (!entry) return { note, pending: false };
    if (entry.kind === 'save') {
      return {
        note: { ...note, body: entry.body ?? note.body, version: entry.baseVersion },
        pending: true,
      };
    }
    if (entry.kind !== 'create') return { note, pending: false };
    return {
      note: { ...note, path: entry.path, title: titleOf(entry.path), body: entry.body },
      pending: true,
    };
  }

  /** Local first (refreshed in the background); else the network; else NotAvailableOffline. */
  async loadNote(vaultId: string, noteId: string): Promise<{ note: Note; pending: boolean }> {
    const local = await this.readNote(vaultId, noteId);
    if (local) {
      void this.refreshNote(vaultId, noteId);
      return local;
    }
    if (!this.online) throw new NotAvailableOffline('This note isn’t available offline yet.');
    try {
      const note = await this.deps.api.getNote(vaultId, noteId);
      this.markReachable();
      await this.deps.store.putNotes(vaultId, [note]);
      return { note, pending: false };
    } catch (e) {
      if (!isNetworkError(e)) throw e;
      this.markUnreachable();
      throw new NotAvailableOffline('This note isn’t available offline yet.');
    }
  }

  /** Fetch one note now; a newer version is a `remote` event, a 404 a `gone` one. */
  async refreshNote(vaultId: string, noteId: string): Promise<void> {
    if (!this.online) return;
    const { store, api } = this.deps;
    const id = this.resolve(vaultId, noteId);
    if (id.startsWith('tmp-')) return;
    try {
      const note = await api.getNote(vaultId, id);
      this.markReachable();
      const local = await store.getNote(vaultId, id);
      if (!local || local.version < note.version) {
        const [stored] = await store.putNotes(vaultId, [note]);
        if (local && stored) this.emitNote({ kind: 'remote', vaultId, note });
      }
    } catch (e) {
      if (e instanceof NotFoundError) {
        if ((await this.pendingIds(vaultId)).has(id)) return;
        await store.deleteNotes(vaultId, [id]);
        this.emitNote({ kind: 'gone', vaultId, noteId: id });
      } else if (isNetworkError(e)) this.markUnreachable();
    }
  }

  /** The real id for a temp id that has been created meanwhile. */
  resolve(vaultId: string, noteId: string): string {
    return this.remapped.get(`${vaultId}/${noteId}`) ?? noteId;
  }

  // ---------------------------------------------------------------- helpers

  private async pendingIds(vaultId: string): Promise<Set<string>> {
    const items = await this.deps.store.outbox(vaultId);
    return new Set(items.flatMap((i) => noteIdOf(i.entry) ?? []));
  }

  /** Re-counts the outbox; a change is announced to the other tabs unless they caused it. */
  private async countPending(announce = true): Promise<void> {
    if (this.disposed) return;
    const all = await this.deps.store.outbox();
    const failed = all.filter((i) => i.failed).length;
    const pending = all.length - failed;
    if (pending !== this.status.pending || failed !== (this.status.failed ?? 0)) {
      this.setStatus({ pending, failed });
      if (announce) this.post({ t: 'outbox' });
    }
  }

  // ---------------------------------------------------------------- other tabs

  private post(m: TabMessage): void {
    try {
      this.channel?.postMessage(m);
    } catch {
      // a closed channel: nobody to tell
    }
  }

  /** Another tab changed the shared local copy: re-read it here and tell this tab's UI. */
  private async onTabMessage(data: unknown): Promise<void> {
    if (this.disposed || !data || typeof data !== 'object') return;
    const m = data as TabMessage;
    if (m.t === 'note') {
      if (m.e.kind === 'created') this.remapped.set(`${m.e.vaultId}/${m.e.tempId}`, m.e.note.id);
      this.emitNote(m.e, false);
    } else if (m.t === 'tree') {
      await this.emitTree(m.vaultId, false);
    } else if (m.t === 'synced') {
      // Another tab just synced: no need to repeat its pulls here.
      this.lastRunAt = this.now();
      for (const v of m.vaults) this.lastPulled.set(v, this.now());
      this.reachable = true;
      this.setStatus({ online: this.online, lastSyncedAt: m.at });
    }
    await this.countPending(false);
  }

  private async emitTree(vaultId: string, broadcast = true): Promise<void> {
    if (broadcast) this.post({ t: 'tree', vaultId });
    if (this.treeListeners.size === 0) return;
    const tree = await this.readTree(vaultId);
    if (tree) for (const fn of [...this.treeListeners]) fn(vaultId, tree);
  }

  private emitNote(e: NoteEvent, broadcast = true): void {
    if (broadcast) this.post({ t: 'note', e });
    for (const fn of [...this.noteListeners]) fn(e);
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    const next = { ...this.status, ...patch };
    if ('error' in patch && patch.error === undefined) delete next.error;
    const same = (Object.keys(next) as (keyof SyncStatus)[]).every(
      (k) => next[k] === this.status[k],
    );
    if (same && Object.keys(next).length === Object.keys(this.status).length) return;
    this.status = next;
    for (const fn of [...this.statusListeners]) fn(next);
  }
}
