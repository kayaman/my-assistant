/**
 * M10 sync engine, independent of React (packages/core/src/api.ts "M10" has the rules).
 *
 * - Pull: GET tree with If-None-Match; every note whose version differs from the local copy
 *   (or that isn't held yet) is fetched through notes-batch (deferred ids are asked again);
 *   local notes gone from the tree are dropped unless the outbox still has entries for them
 *   or this device wrote them in the last RECENT_WRITE_MS (the tree is eventually
 *   consistent: right after a create it can still lack the note).
 * - Push: the outbox is replayed in phases (M11a), each in creation order: folders created,
 *   text of existing notes, deletes, renames/moves, creates, folders deleted. So our own
 *   renames never make our own text conflict, and paths freed offline are free before they
 *   are taken. A save is a PUT with If-Match baseVersion; a 409 becomes a draft plus a
 *   `conflict` event (nothing is overwritten; a pending rename stays); a 404 (trashed
 *   elsewhere) becomes a create at the desired path (`recreated`). A delete is guarded by
 *   baseVersion: a 409 keeps the newer note (`kept`). A rename retries once on the current
 *   version, unless the server's path changed too (theirs wins), and is numbered when the
 *   path is taken (`moved`). A create is a POST that retries "<name> 2.md", "<name> 3.md"…
 *   on path_taken; then the temp id is swapped for the real one everywhere (`created`).
 * - Online means navigator.onLine AND the last request reached the server. It polls the
 *   open vault every 30 s while the document is visible and the other vaults every 5 minutes
 *   (and on the first run); at once when back online, and on focus/visible unless a run
 *   started in the last 10 s; with backoff after failures.
 * - Tabs: every run (replay + pulls) holds the Web Lock `notes-sync:<userId>`, so two tabs
 *   never replay the shared outbox at once. Only the leader tab (holder of
 *   `notes-leader:<userId>`, requested while visible) polls on a timer. What a run does
 *   (note events, tree changes, the sync time) goes to the other tabs on a BroadcastChannel.
 * - Attachments (M11b): after a vault is pulled, the files under the folders pinned on this
 *   device ("Keep attachments offline") that aren't held yet are downloaded, two at a time,
 *   each through a fresh signed URL; held files no longer wanted (unpinned, moved out, gone
 *   from the tree) are deleted. Files are immutable per id, so a held one is never fetched
 *   again. A failed download is retried on the next sync. One tab downloads at a time.
 */
import {
  isNotePath,
  MAX_BATCH_NOTES,
  type Note,
  type NoteMeta,
  normalizePath,
  pathKey,
  type Tree,
  type TreeFile,
} from '@notes/core';
import {
  type Api,
  ApiError,
  type DeleteResult,
  NotFoundError,
  PathTakenError,
  type WriteResult,
} from '../api';
import { clearDraft, type Draft, stashDraft, takeDraft } from '../drafts';
import { t } from '../i18n';
import { prunePins, remapPins, wantedFiles } from './attachments';
import { isNetworkError } from './net';
import { nextToReplay, noteIdOf, UNDO_GRACE_MS } from './outbox';
import type {
  CreateEntry,
  Failure,
  FolderEntry,
  LocalStore,
  OutboxEntry,
  OutboxItem,
  SaveEntry,
} from './store';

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
  | 'fileUrl'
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
  /** M11b: attachments still to download for offline use (0 or missing: none). */
  downloading?: number;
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
  /** The note is gone from the server (and had nothing queued), or a queued delete went. */
  | { kind: 'gone'; vaultId: string; noteId: string }
  /** A queued delete met a newer version from elsewhere: the note was kept, as `note`. */
  | { kind: 'kept'; vaultId: string; note: Note }
  /** A queued rename or move went; `path !== requested` when the path was taken (numbered). */
  | { kind: 'moved'; vaultId: string; noteId: string; path: string; requested: string }
  /** A note trashed elsewhere while it had unsent text was created again, as `note`. */
  | { kind: 'recreated'; vaultId: string; tempId: string; note: Note }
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
export type MoveResult =
  | { kind: 'moved'; meta: NoteMeta }
  | { kind: 'queued' }
  | { kind: 'conflict'; current: Note };
export type TrashResult =
  | { kind: 'deleted' }
  | { kind: 'queued' }
  | { kind: 'conflict'; current: Note };

/**
 * Rename, move and delete are refused on a note whose change the server refused. The thrown
 * Error carries this English sentinel; show people `blockedMessage()` (in their language).
 */
export const BLOCKED_MESSAGE = 'Resolve this note’s unsent change first';
export const blockedMessage = (): string => t('note.sync.blocked');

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
  | { t: 'outbox' }
  | { t: 'files'; vaultId: string };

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
  /** M11b: the bytes behind a signed URL. Defaults to fetch (S3 allows GET from the app). */
  fetchBlob?: (url: string) => Promise<Blob>;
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
/** The base path given to a save whose note wasn't held: it says nothing about renames. */
const FALLBACK_PATH = 'Recovered note.md';
const refersTo = (e: OutboxEntry, id: string) => noteIdOf(e) === id;
const metaOf = ({ body: _b, ...meta }: Note): NoteMeta => meta;
/** The path normalized as the server would, or a 400 invalid_path. */
const cleanPath = (input: string, note: boolean): string => {
  let p: string;
  try {
    p = normalizePath(input);
  } catch {
    throw new ApiError(400, 'invalid_path');
  }
  if (isNotePath(p) !== note) throw new ApiError(400, 'invalid_path');
  return p;
};
/** The folder and every folder above it, outermost first. */
const withAncestors = (folder: string): string[] => {
  const parts = folder.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};
const under = (path: string, folder: string) => pathKey(path).startsWith(`${pathKey(folder)}/`);

/** Adds a folder unless one differing only in case is there (the server keeps that one). */
const addFolder = (folders: string[], f: string): string[] =>
  folders.some((x) => pathKey(x) === pathKey(f)) ? folders : [...folders, f];

type Listener<T> = (value: T) => void;

/** M11b: attachments downloaded at once. */
const DOWNLOADS_AT_ONCE = 2;

const defaultFetchBlob = async (url: string): Promise<Blob> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The download was refused (${res.status}).`);
  return res.blob();
};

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
  private readonly fileListeners = new Set<Listener<string>>();
  /** M11b: a running attachment pass per vault, and vaults that want another one after it. */
  private readonly fileRuns = new Map<string, Promise<void>>();
  private readonly fileAgain = new Set<string>();
  /** Downloads left per vault; their sum is `status.downloading`. */
  private readonly downloads = new Map<string, number>();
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

  /** M11b: the attachments held on this device for a vault changed (or its pins did). */
  onFiles(fn: Listener<string>): () => void {
    this.fileListeners.add(fn);
    return () => void this.fileListeners.delete(fn);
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
    this.fileListeners.clear();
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

  /** Without Web Locks: the in-tab queue `exclusive` runs through, in request order. */
  private lockTail: Promise<unknown> = Promise.resolve();

  /**
   * Runs `fn` holding this user's sync lock: one tab at a time replays and pulls, and an
   * undo never runs inside a replay. Without Web Locks it still serializes within the tab.
   */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.locks) return this.locks.request(`notes-sync:${this.deps.userId ?? ''}`, fn);
    const run = this.lockTail.then(fn);
    this.lockTail = run.catch(() => {});
    return run;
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
      for (const v of pulled) void this.syncFiles(v);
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
    if (res.kind === 'tree') {
      await store.putTree(vaultId, res.tree, res.etag);
      await this.dropGonePins(vaultId);
    }
    if (changed) await this.emitTree(vaultId);
  }

  /**
   * M12: a pinned folder that is no longer in the tree (moved or deleted on another device)
   * stops being kept. The vault pin ('') always stays.
   */
  private async dropGonePins(vaultId: string): Promise<void> {
    const { store } = this.deps;
    const pinned = await store.getPinned(vaultId);
    if (!pinned.some((p) => p !== '')) return;
    const tree = await this.readTree(vaultId);
    if (!tree) return;
    const kept = prunePins(pinned, tree);
    if (kept.length === pinned.length) return;
    await store.setPinned(vaultId, kept);
    this.emitFiles(vaultId);
  }

  // ---------------------------------------------------------------- push

  /**
   * Send queued changes in phases (folders created, text, deletes, renames, creates, folders
   * deleted), each in creation order; stops (throws) at a dropped connection or server
   * trouble. Creates deleted before they were sent are dropped first (nothing goes out),
   * once their Undo window has passed; until then they stay, never sent (phase 0).
   */
  async replay(): Promise<void> {
    const { store } = this.deps;
    for (const i of await store.outbox()) {
      if (i.failed || i.entry.kind !== 'create' || !i.entry.deleted) continue;
      const at = i.entry.deletedAt;
      if (at !== undefined && this.now() - at < UNDO_GRACE_MS) continue;
      await store.removeEntry(i.seq);
      await store.deleteNotes(i.vaultId, [i.entry.tempId]);
      this.drafts.clear(i.vaultId, i.entry.tempId);
      await this.emitTree(i.vaultId);
    }
    await this.countPending();
    /** Rebased this run after a second conflict: left for the next run. */
    const later = new Set<number>();
    while (!this.disposed) {
      const item = nextToReplay((await store.outbox()).filter((i) => !later.has(i.seq)));
      if (!item) break;
      const e = item.entry;
      if (e.kind === 'create') await this.replayCreate(item, e);
      else if (e.kind !== 'save') await this.replayFolder(item, e);
      else if (e.deleted) await this.replayDelete(item, e);
      else if (e.body !== undefined) await this.replaySave(item, e);
      else if (!(await this.replayMove(item, e))) later.add(item.seq);
      await this.countPending();
    }
  }

  /*
   * Every write-back below goes through `store.modifyEntry`: the record is read and
   * rewritten in one transaction, and each decision is made on the record as stored then.
   * The editor queues text without the sync lock, so text typed while a request was out
   * (or between a read and a write) is never overwritten or removed with the record.
   */

  /** Drop the record's pending path (the server's wins); the record goes if nothing is left. */
  private async dropPath(item: OutboxItem): Promise<void> {
    await this.deps.store.modifyEntry(item.seq, (e) => {
      if (e.kind !== 'save') return undefined;
      const { path: _p, ...rest } = e;
      return rest.body === undefined && !rest.deleted ? null : rest;
    });
  }

  /** Phase 2: the text of an existing note. */
  private async replaySave(item: OutboxItem, e: SaveEntry): Promise<void> {
    const { store, api } = this.deps;
    const { vaultId, seq } = item;
    const text = e.body ?? '';
    let r: WriteResult;
    try {
      r = await api.saveNote(vaultId, e.noteId, e.baseVersion, { body: text });
    } catch (err) {
      if (err instanceof NotFoundError) {
        // Trashed or deleted elsewhere: keep the text as a new note at the desired path,
        // unless it was deleted here too meanwhile (then it is just gone).
        let deleted = false;
        await store.modifyEntry(seq, (cur) => {
          if (cur.kind !== 'save') return undefined;
          if (cur.deleted) {
            deleted = true;
            return null;
          }
          const path = cur.path ?? cur.basePath;
          return { kind: 'create', tempId: e.noteId, path, body: cur.body ?? text };
        });
        if (deleted) {
          await store.deleteNotes(vaultId, [e.noteId]);
          this.drafts.clear(vaultId, e.noteId);
          this.emitNote({ kind: 'gone', vaultId, noteId: e.noteId });
          await this.emitTree(vaultId);
        }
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
    // A pending rename or delete stays queued, without the text.
    const current = r.conflict.current;
    const stash = (body: string) =>
      this.drafts.stash(vaultId, e.noteId, {
        body,
        baseVersion: e.baseVersion,
        savedAt: new Date().toISOString(),
      });
    let body = text;
    stash(body); // before the record changes: the text is never only in memory
    await store.modifyEntry(seq, (now) => {
      if (now.kind !== 'save') return undefined;
      body = now.body ?? text;
      const { body: _b, ...rest } = now;
      // Not rebased: the delete must still meet the newer version and keep it.
      if (rest.deleted) return rest;
      if (rest.path === undefined) return null;
      // Rebased, so the rename goes unless the server's path changed too (theirs wins).
      if (current.path !== rest.basePath && rest.basePath !== FALLBACK_PATH) return null;
      return { ...rest, baseVersion: current.version };
    });
    if (body !== text) stash(body); // typed while the PUT was out
    await store.putNotes(vaultId, [current]);
    this.emitNote({ kind: 'conflict', vaultId, noteId: e.noteId, current, body });
  }

  /** Phase 3: a delete, guarded by the version it was based on. */
  private async replayDelete(item: OutboxItem, e: SaveEntry): Promise<void> {
    const { store, api } = this.deps;
    const { vaultId, seq } = item;
    let r: DeleteResult;
    try {
      r = await api.deleteNote(vaultId, e.noteId, e.baseVersion);
    } catch (err) {
      if (!(err instanceof NotFoundError)) return await this.refuse(item, e.noteId, err);
      r = { kind: 'deleted' };
    }
    this.reachable = true;
    // Text typed (another tab) while the DELETE was out is never dropped with the record:
    // only the delete goes, and the text keeps its base version, so it meets the conflict
    // flow (or, the note being gone, is saved as a new note).
    let typed = false;
    await store.modifyEntry(seq, (now) => {
      if (now.kind === 'save' && now.body !== undefined && now.body !== e.body) {
        typed = true;
        const { deleted: _d, ...rest } = now;
        return rest;
      }
      return null;
    });
    if (typed) {
      if (r.kind === 'conflict') await store.putNotes(vaultId, [r.conflict.current]);
      await this.emitTree(vaultId);
      return;
    }
    if (r.kind === 'deleted') {
      await store.deleteNotes(vaultId, [e.noteId]);
      this.drafts.clear(vaultId, e.noteId);
      this.emitNote({ kind: 'gone', vaultId, noteId: e.noteId });
    } else {
      // Changed elsewhere since: never trash someone else's newer text.
      const note = r.conflict.current;
      await store.putNotes(vaultId, [note]);
      this.emitNote({ kind: 'kept', vaultId, note });
    }
    await this.emitTree(vaultId);
  }

  /**
   * Phase 4: a rename or move, sent with the text at the base version. False when a second
   * conflict rebased it: it waits for the next run.
   */
  private async replayMove(item: OutboxItem, e: SaveEntry): Promise<boolean> {
    const { store } = this.deps;
    const { vaultId, seq } = item;
    const requested = e.path ?? e.basePath;
    const held = await store.getNote(vaultId, e.noteId);
    let version = e.baseVersion;
    let body = held?.version === e.baseVersion ? held.body : undefined;
    let res: { r: WriteResult; path: string; body: string } | undefined;
    try {
      // Without the base version's text, start from the server's note (never send '').
      if (body !== undefined)
        res = await this.moveUnique(vaultId, e.noteId, version, body, requested);
      for (let attempt = 0; !res || res.r.kind === 'conflict'; attempt++) {
        const current =
          res?.r.kind === 'conflict'
            ? res.r.conflict.current
            : await this.deps.api.getNote(vaultId, e.noteId);
        this.reachable = true;
        if (current.path !== e.basePath && e.basePath !== FALLBACK_PATH) {
          // Renamed elsewhere too: the newer intent wins, nothing is lost.
          await this.dropPath(item);
          await store.putNotes(vaultId, [current]);
          await this.emitTree(vaultId);
          return true;
        }
        if (attempt >= 1) {
          // Rebased only while it is a bare move: text or a delete queued meanwhile must
          // still meet the newer version (phases 2 and 3), never overwrite or trash it.
          await store.modifyEntry(seq, (now) =>
            now.kind === 'save' && now.body === undefined && !now.deleted
              ? { ...now, baseVersion: current.version, basePath: current.path }
              : undefined,
          );
          await store.putNotes(vaultId, [current]);
          return false;
        }
        version = current.version;
        body = current.body;
        res = await this.moveUnique(vaultId, e.noteId, version, body, requested);
      }
    } catch (err) {
      if (err instanceof NotFoundError) {
        this.reachable = true;
        await this.dropPath(item);
        return true;
      }
      await this.refuse(item, e.noteId, err);
      return true;
    }
    this.reachable = true;
    const { r, body: sent } = res;
    await store.markWritten(vaultId, [e.noteId], this.now());
    await store.modifyEntry(seq, (now) => {
      if (now.kind !== 'save') return undefined;
      // The path is done only if it is still the one sent (or the one the server stored):
      // a rename made while the PUT was out stays queued, on top of this one.
      const { path, ...rest } = now;
      const newer = path !== undefined && path !== requested && path !== r.meta.path;
      const next: SaveEntry = { ...rest, ...(newer ? { path } : {}), basePath: r.meta.path };
      // Sent on top of an edit from elsewhere: text or a delete queued meanwhile was based
      // on our older version, so it keeps that base and meets the conflict in its phase.
      if (version !== e.baseVersion && (now.body !== undefined || now.deleted)) return next;
      if (next.body === undefined && !next.deleted && next.path === undefined) return null;
      return { ...next, baseVersion: r.meta.version };
    });
    await store.putNotes(vaultId, [{ ...r.meta, body: sent }]);
    this.emitNote({ kind: 'moved', vaultId, noteId: e.noteId, path: r.meta.path, requested });
    await this.emitTree(vaultId);
    return true;
  }

  /** PUT a new path, as "<name> 2.md", "<name> 3.md"… while it is taken. */
  private async moveUnique(
    vaultId: string,
    noteId: string,
    version: number,
    body: string,
    path: string,
  ): Promise<{ r: WriteResult; path: string; body: string }> {
    let p = path;
    for (let i = 2; ; i++) {
      try {
        return {
          r: await this.deps.api.saveNote(vaultId, noteId, version, { body, path: p }),
          path: p,
          body,
        };
      } catch (e) {
        if (!(e instanceof PathTakenError) || i > 50) throw e;
        p = numbered(path, i);
      }
    }
  }

  /** Phases 1 and 6: folders. Deleting one someone filled (409) or removed (404) is done. */
  private async replayFolder(item: OutboxItem, e: FolderEntry): Promise<void> {
    const { api, store } = this.deps;
    try {
      if (e.kind === 'mkdir') await api.createFolder(item.vaultId, { path: e.path });
      else await api.deleteFolder(item.vaultId, e.path);
    } catch (err) {
      const done =
        e.kind === 'rmdir' &&
        (err instanceof NotFoundError || (err instanceof ApiError && err.status === 409));
      if (!done) return await this.refuse(item, '', err);
    }
    this.reachable = true;
    await store.removeEntry(item.seq);
    await this.emitTree(item.vaultId);
  }

  /** Phase 5: a note created offline (or recreated after a 404). */
  private async replayCreate(item: OutboxItem, e: CreateEntry): Promise<void> {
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
    await store.ackCreate(seq, e.body, note, e.path);
    const draft = this.drafts.take(vaultId, e.tempId);
    if (draft) {
      this.drafts.clear(vaultId, e.tempId);
      if (draft.body !== note.body) {
        this.drafts.stash(vaultId, note.id, { ...draft, baseVersion: note.version });
      }
    }
    this.emitNote({ kind: 'created', vaultId, tempId: e.tempId, note });
    // A real id: the note was trashed elsewhere while it had unsent text.
    if (!e.tempId.startsWith('tmp-')) {
      this.emitNote({ kind: 'recreated', vaultId, tempId: e.tempId, note });
    }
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
    const items = (await this.deps.store.outbox(vaultId)).filter(
      (i) => i.failed && [...ids].some((x) => refersTo(i.entry, x)),
    );
    // A refused move or delete carries no text of its own: the held copy is the note's text.
    const held = items.some((i) => !('body' in i.entry) || i.entry.body === undefined)
      ? (await this.deps.store.getNote(vaultId, id))?.body
      : undefined;
    return items.flatMap((i) =>
      i.failed
        ? [
            {
              seq: i.seq,
              failed: i.failed,
              body: ('body' in i.entry ? i.entry.body : undefined) ?? held ?? '',
            },
          ]
        : [],
    );
  }

  /** Folder changes the server refused for good, in every vault, oldest first. */
  async failedFolders(): Promise<
    { vaultId: string; seq: number; kind: 'mkdir' | 'rmdir'; path: string }[]
  > {
    return (await this.deps.store.outbox()).flatMap((i) =>
      i.failed && (i.entry.kind === 'mkdir' || i.entry.kind === 'rmdir')
        ? [{ vaultId: i.vaultId, seq: i.seq, kind: i.entry.kind, path: i.entry.path }]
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
    const id = noteIdOf(item.entry);
    if (id === undefined) {
      // A folder entry: nothing to fetch, the next pull shows the folder as the server has it.
      await this.countPending();
      await this.emitTree(vaultId);
      return undefined;
    }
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

  /**
   * Rename or move a note. Online with nothing queued for it: a PUT with the held text.
   * Otherwise (or after a dropped connection) queued; the tree shows the new path at once.
   * A path another note has in the local view is refused (PathTakenError); a case-only
   * rename of the note itself is a real rename.
   */
  async move(vaultId: string, noteId: string, version: number, path: string): Promise<MoveResult> {
    const { store, api } = this.deps;
    const id = this.resolve(vaultId, noteId);
    const aliases = id === noteId ? [] : [noteId];
    if (await this.blocked(vaultId, noteId)) throw new Error(BLOCKED_MESSAGE);
    const p = cleanPath(path, true);
    const tree = await this.readTree(vaultId);
    const ids = new Set([id, ...aliases]);
    if (tree?.notes.some((n) => !ids.has(n.id) && pathKey(n.path) === pathKey(p))) {
      throw new PathTakenError(409, 'path_taken');
    }
    if (this.online && !id.startsWith('tmp-') && !(await this.queuedFor(vaultId, id, aliases))) {
      try {
        // The held text must be the caller's version: never send older text over newer.
        let held = await store.getNote(vaultId, id);
        if (held?.version !== version) {
          held = await api.getNote(vaultId, id);
          if (held.version !== version) {
            await store.putNotes(vaultId, [held]);
            return { kind: 'conflict', current: held };
          }
        }
        const r = await api.saveNote(vaultId, id, version, { body: held.body, path: p });
        this.markReachable();
        if (r.kind === 'conflict') {
          await store.putNotes(vaultId, [r.conflict.current]);
          return { kind: 'conflict', current: r.conflict.current };
        }
        await store.markWritten(vaultId, [id], this.now());
        await store.putNotes(vaultId, [{ ...r.meta, body: held.body }]);
        await this.patchTree(vaultId, (t) => ({
          ...t,
          notes: t.notes.map((n) => (n.id === id ? r.meta : n)),
        }));
        await this.emitTree(vaultId);
        return { kind: 'moved', meta: r.meta };
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        this.markUnreachable();
      }
    }
    await store.queueMove(vaultId, id, await this.base(vaultId, id, version), p, aliases);
    await this.queued(vaultId);
    return { kind: 'queued' };
  }

  /**
   * Delete a note (to the server's trash). Online with nothing queued for it: a DELETE
   * guarded by `version`; else queued and hidden from the tree until sent (`undoTrash`).
   */
  async trash(vaultId: string, noteId: string, version: number): Promise<TrashResult> {
    const { store, api } = this.deps;
    const id = this.resolve(vaultId, noteId);
    const aliases = id === noteId ? [] : [noteId];
    if (await this.blocked(vaultId, noteId)) throw new Error(BLOCKED_MESSAGE);
    if (this.online && !id.startsWith('tmp-') && !(await this.queuedFor(vaultId, id, aliases))) {
      try {
        let r: DeleteResult;
        try {
          r = await api.deleteNote(vaultId, id, version);
        } catch (e) {
          if (!(e instanceof NotFoundError)) throw e;
          r = { kind: 'deleted' }; // already gone
        }
        this.markReachable();
        if (r.kind === 'conflict') {
          await store.putNotes(vaultId, [r.conflict.current]);
          return { kind: 'conflict', current: r.conflict.current };
        }
        await store.deleteNotes(vaultId, [id]);
        this.drafts.clear(vaultId, id);
        await this.patchTree(vaultId, (t) => ({ ...t, notes: t.notes.filter((n) => n.id !== id) }));
        this.emitNote({ kind: 'gone', vaultId, noteId: id });
        await this.emitTree(vaultId);
        return { kind: 'deleted' };
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        this.markUnreachable();
      }
    }
    await store.queueDelete(
      vaultId,
      id,
      await this.base(vaultId, id, version),
      aliases,
      this.now(),
    );
    await this.queued(vaultId);
    return { kind: 'queued' };
  }

  /**
   * Take back a queued delete (the note and its unsent text return); true if there was one.
   * Under the sync lock: a DELETE already being sent finishes first (then this is false).
   */
  async undoTrash(vaultId: string, noteId: string): Promise<boolean> {
    const id = this.resolve(vaultId, noteId);
    const aliases = id === noteId ? [] : [noteId];
    const found = await this.exclusive(() => this.deps.store.cancelDelete(vaultId, id, aliases));
    if (found) await this.queued(vaultId);
    return found;
  }

  /** Create a folder (and its ancestors): on the server when online and nothing is queued. */
  async createFolder(vaultId: string, path: string): Promise<'created' | 'queued'> {
    const p = cleanPath(path, false);
    if (this.online && !(await this.vaultQueued(vaultId))) {
      try {
        const { path: made } = await this.deps.api.createFolder(vaultId, { path: p });
        this.markReachable();
        await this.patchTree(vaultId, (t) => ({ ...t, folders: addFolder(t.folders, made) }));
        await this.emitTree(vaultId);
        return 'created';
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        this.markUnreachable();
      }
    }
    await this.deps.store.queueFolder(vaultId, 'mkdir', p);
    await this.queued(vaultId);
    return 'queued';
  }

  /**
   * Delete an empty folder: on the server when online and nothing is queued; else queued,
   * refused (409 folder_not_empty) when the local view has anything inside it.
   */
  async deleteFolder(vaultId: string, path: string): Promise<'deleted' | 'queued'> {
    const p = cleanPath(path, false);
    if (this.online && !(await this.vaultQueued(vaultId))) {
      try {
        try {
          await this.deps.api.deleteFolder(vaultId, p);
        } catch (e) {
          if (!(e instanceof NotFoundError)) throw e; // already gone
        }
        this.markReachable();
        await this.patchTree(vaultId, (t) => ({
          ...t,
          folders: t.folders.filter((f) => pathKey(f) !== pathKey(p)),
        }));
        await this.emitTree(vaultId);
        return 'deleted';
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        this.markUnreachable();
      }
    }
    const tree = await this.readTree(vaultId);
    if (tree?.notes.some((n) => under(n.path, p)) || tree?.folders.some((f) => under(f, p))) {
      throw new ApiError(409, 'folder_not_empty');
    }
    await this.deps.store.queueFolder(vaultId, 'rmdir', p);
    await this.queued(vaultId);
    return 'queued';
  }

  /**
   * M12: send what waits before a folder move (the server moves what it holds). True when
   * nothing unsent is left for the vault; refused entries don't count, they are never sent.
   */
  async flush(vaultId: string): Promise<boolean> {
    await this.sync();
    return !(await this.vaultQueued(vaultId));
  }

  /**
   * M12: this device moved folder `from` to `to` (the job is done). The pins under `from`
   * follow it before the new tree is pulled, so its attachments stay held; then a sync.
   */
  async folderMoved(vaultId: string, from: string, to: string): Promise<void> {
    const { store } = this.deps;
    const pinned = await store.getPinned(vaultId);
    const next = remapPins(pinned, from, to);
    if (next.some((p, i) => p !== pinned[i])) {
      await store.setPinned(vaultId, next);
      this.emitFiles(vaultId);
    }
    this.lastPulled.delete(vaultId);
    await this.sync();
  }

  /** The note has text that hasn't reached the server (deleting it would discard it). */
  async hasUnsentText(vaultId: string, noteId: string): Promise<boolean> {
    const ids = this.idsOf(vaultId, noteId);
    return (await this.deps.store.outbox(vaultId)).some(
      (i) =>
        !i.failed &&
        ids.some((x) => refersTo(i.entry, x)) &&
        ((i.entry.kind === 'save' && i.entry.body !== undefined) ||
          (i.entry.kind === 'create' && i.entry.body !== '')),
    );
  }

  /** The note's change was refused for good: no rename, move or delete until it's resolved. */
  async blocked(vaultId: string, noteId: string): Promise<boolean> {
    const ids = this.idsOf(vaultId, noteId);
    return (await this.deps.store.outbox(vaultId)).some(
      (i) => i.failed && ids.some((x) => refersTo(i.entry, x)),
    );
  }

  // ---------------------------------------------------------------- reads

  // ---------------------------------------------------------------- M11b attachments

  /** The folders whose attachments this device keeps for the vault ('' = all of them). */
  pinnedFolders(vaultId: string): Promise<string[]> {
    return this.deps.store.getPinned(vaultId);
  }

  /** Replace the pinned folders; downloads or deletions follow in the background. */
  async setPinned(vaultId: string, folders: string[]): Promise<void> {
    await this.deps.store.setPinned(vaultId, folders);
    this.emitFiles(vaultId);
    void this.syncFiles(vaultId);
  }

  /** Ids of the attachments held on this device for the vault. */
  heldFiles(vaultId: string): Promise<Set<string>> {
    return this.deps.store.blobIds(vaultId);
  }

  /** The bytes of an attachment held on this device, if it is. */
  localFile(vaultId: string, fileId: string): Promise<Blob | undefined> {
    return this.deps.store.getBlob(vaultId, fileId);
  }

  /**
   * A direct change to the vault's files (upload, move, delete) applied to the stored tree
   * at once; its ETag is dropped so the next pull refetches. Then pins are re-applied.
   */
  async applyFiles(vaultId: string, fn: (files: TreeFile[]) => TreeFile[]): Promise<void> {
    const stored = await this.deps.store.getTree(vaultId);
    if (!stored?.tree.files) return;
    await this.deps.store.putTree(vaultId, { ...stored.tree, files: fn(stored.tree.files) });
    await this.emitTree(vaultId);
    void this.syncFiles(vaultId);
  }

  /** Resolves once no attachment pass is running. */
  async filesIdle(): Promise<void> {
    while (this.fileRuns.size) await Promise.all(this.fileRuns.values());
  }

  /** Bring the vault's held attachments in line with its pins. Joins a pass running. */
  syncFiles(vaultId: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const running = this.fileRuns.get(vaultId);
    if (running) {
      this.fileAgain.add(vaultId);
      return running;
    }
    const pass = () =>
      this.locks
        ? this.locks.request(`notes-files:${this.deps.userId ?? ''}`, () => this.filesOnce(vaultId))
        : this.filesOnce(vaultId);
    const run = (async () => {
      do {
        this.fileAgain.delete(vaultId);
        try {
          await pass();
        } catch {
          // IndexedDB trouble or a wipe underway: the next sync tries again
        }
      } while (this.fileAgain.has(vaultId) && !this.disposed);
    })().finally(() => {
      this.fileRuns.delete(vaultId);
      this.setDownloads(vaultId, 0);
    });
    this.fileRuns.set(vaultId, run);
    return run;
  }

  private async filesOnce(vaultId: string): Promise<void> {
    const { store, api } = this.deps;
    const files = (await store.getTree(vaultId))?.tree.files;
    const pinned = await store.getPinned(vaultId);
    const held = await store.blobIds(vaultId);
    const wanted = files ? wantedFiles(files, pinned) : [];
    const keep = new Set(wanted.map((f) => f.id));
    // Without a file list (a pre-M11b tree) nothing can be judged gone, unless nothing is pinned.
    const drop = files || pinned.length === 0 ? [...held].filter((id) => !keep.has(id)) : [];
    if (drop.length) {
      await store.deleteBlobs(vaultId, drop);
      this.emitFiles(vaultId);
    }
    const missing = wanted.filter((f) => !held.has(f.id));
    if (!missing.length || !this.online || this.disposed) return;

    const fetchBlob = this.deps.fetchBlob ?? defaultFetchBlob;
    let next = 0;
    let left = missing.length;
    let stop = false;
    this.setDownloads(vaultId, left);
    const worker = async () => {
      while (!stop && !this.disposed && next < missing.length) {
        const file = missing[next++] as TreeFile;
        try {
          const { url } = await api.fileUrl(vaultId, file.id);
          const blob = await fetchBlob(url);
          if (this.disposed) return;
          await store.putBlob(vaultId, file.id, blob);
          this.emitFiles(vaultId);
        } catch (e) {
          // The connection went: stop here, the next sync resumes. Anything else: skip it.
          if (isNetworkError(e)) stop = true;
        }
        this.setDownloads(vaultId, --left);
      }
    };
    await Promise.all(Array.from({ length: DOWNLOADS_AT_ONCE }, worker));
  }

  private setDownloads(vaultId: string, left: number): void {
    if (left > 0) this.downloads.set(vaultId, left);
    else this.downloads.delete(vaultId);
    let sum = 0;
    for (const n of this.downloads.values()) sum += n;
    if (sum !== (this.status.downloading ?? 0)) this.setStatus({ downloading: sum });
  }

  /**
   * The stored tree with the pending changes on top: notes created offline added, renamed
   * ones moved, deleted ones hidden, folders created or deleted offline added or removed.
   * Changes the server refused (failed) are not applied, except creates (only held here).
   * Undefined if nothing is held.
   */
  async readTree(vaultId: string): Promise<Tree | undefined> {
    const { store } = this.deps;
    const stored = await store.getTree(vaultId);
    const outbox = await store.outbox(vaultId);
    if (!stored && outbox.length === 0) return undefined;
    const base = stored?.tree ?? { folders: [], notes: [] };
    let notes = [...base.notes];
    // Written here moments ago: the (eventually consistent) tree may lack it or be older.
    const listed = new Map(notes.map((n, i) => [n.id, i]));
    for (const id of await store.recentWrites(vaultId, this.now() - RECENT_WRITE_MS)) {
      const held = await store.getNote(vaultId, id);
      if (!held) continue;
      const at = listed.get(id);
      if (at === undefined) notes.push(metaOf(held));
      else if ((notes[at]?.version ?? 0) < held.version) notes[at] = metaOf(held);
    }
    const hidden = new Set<string>();
    const moved = new Map<string, string>();
    let folders = [...base.folders];
    for (const { entry: e, failed } of outbox) {
      if (e.kind === 'create') {
        notes = notes.filter((n) => n.id !== e.tempId);
        if (e.deleted) continue;
        const meta = await store.getNote(vaultId, e.tempId);
        notes.push({
          id: e.tempId,
          path: e.path,
          title: titleOf(e.path),
          tags: meta?.tags ?? [],
          version: meta?.version ?? 0,
          updatedAt: meta?.updatedAt ?? new Date().toISOString(),
          updatedBy: meta?.updatedBy ?? this.deps.userId ?? '',
        });
      } else if (failed) continue;
      else if (e.kind === 'save') {
        if (e.deleted) hidden.add(e.noteId);
        else if (e.path !== undefined) moved.set(e.noteId, e.path);
      } else if (e.kind === 'mkdir') {
        folders = withAncestors(e.path).reduce(addFolder, folders);
      } else folders = folders.filter((f) => pathKey(f) !== pathKey(e.path));
    }
    notes = notes.flatMap((n) => {
      if (hidden.has(n.id)) return [];
      const p = moved.get(n.id);
      return p === undefined ? [n] : [{ ...n, path: p, title: titleOf(p) }];
    });
    for (const n of notes) {
      const parts = n.path.split('/').slice(0, -1);
      if (parts.length) folders = withAncestors(parts.join('/')).reduce(addFolder, folders);
    }
    return {
      folders: folders.sort(),
      notes,
      ...(base.files ? { files: base.files } : {}),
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
      // A pending rename shows (a refused one doesn't: the server keeps the old path).
      const path = (!items.find((i) => i.entry === entry)?.failed && entry.path) || note.path;
      return {
        note: {
          ...note,
          path,
          title: path === note.path ? note.title : titleOf(path),
          body: entry.body ?? note.body,
          version: entry.baseVersion,
        },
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

  /** The note's ids: as given, and the real one when a temp id was created meanwhile. */
  private idsOf(vaultId: string, noteId: string): string[] {
    const id = this.resolve(vaultId, noteId);
    return id === noteId ? [id] : [id, noteId];
  }

  /** Something unsent (not failed) is queued for the note under any of its ids. */
  private async queuedFor(vaultId: string, id: string, aliases: string[]): Promise<boolean> {
    const pending = await this.pendingIds(vaultId);
    return [id, ...aliases].some((x) => pending.has(x));
  }

  /** Anything unsent is queued for the vault: folder changes then wait their phase. */
  private async vaultQueued(vaultId: string): Promise<boolean> {
    return (await this.deps.store.outbox(vaultId)).some((i) => !i.failed);
  }

  /** The server's version and path a queued move or delete is based on. */
  private async base(
    vaultId: string,
    id: string,
    version: number,
  ): Promise<{ version: number; path: string }> {
    const held = await this.deps.store.getNote(vaultId, id);
    const listed = (await this.deps.store.getTree(vaultId))?.tree.notes.find((n) => n.id === id);
    return { version, path: held?.path ?? listed?.path ?? FALLBACK_PATH };
  }

  /** After queueing: recount (telling the other tabs), show the tree, and send if online. */
  private async queued(vaultId: string): Promise<void> {
    this.setStatus({ online: this.online });
    await this.countPending(true);
    await this.emitTree(vaultId);
    if (this.online) void this.sync();
  }

  /** Apply a direct write to the stored tree; its ETag is dropped so the next pull refetches. */
  private async patchTree(vaultId: string, fn: (t: Tree) => Tree): Promise<void> {
    const stored = await this.deps.store.getTree(vaultId);
    if (stored) await this.deps.store.putTree(vaultId, fn(stored.tree));
  }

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
    } else if (m.t === 'files') {
      this.emitFiles(m.vaultId, false);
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

  private emitFiles(vaultId: string, broadcast = true): void {
    if (broadcast) this.post({ t: 'files', vaultId });
    for (const fn of [...this.fileListeners]) fn(vaultId);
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
