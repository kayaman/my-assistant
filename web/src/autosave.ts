/**
 * Debounced, version-tracking autosave, independent of React so it can be unit tested.
 *
 * - An edit (re)starts a `delayMs` timer; when it fires the latest text is saved with
 *   If-Match set to the last version the server confirmed.
 * - Only one save is in flight. Edits made meanwhile are saved right after it.
 * - A version conflict pauses saving until the caller resolves it (`keepMine` or by
 *   replacing this Autosaver with one built from the server's note).
 * - Text the server hasn't acknowledged is handed to `draft.stash` on every change, and
 *   `draft.clear` runs once the server holds exactly the local text. So leaving a note in a
 *   conflict or offline keeps the text in the draft store instead of dropping it.
 * - M10: a save can come back `queued` (held in the offline outbox). The text counts as
 *   handed off, so it isn't sent again, but the draft stays until `acked` reports that the
 *   server has it.
 */
import type { Note } from '@notes/core';

export type SaveOutcome =
  | { kind: 'saved'; version: number }
  | { kind: 'conflict'; current: Note }
  /** M10: kept in the offline outbox; `acked` follows once the server has it. */
  | { kind: 'queued' };
/** Performs the PUT. Throws on network or server errors. */
export type SaveFn = (body: string, version: number) => Promise<SaveOutcome>;

export type AutosaveStatus = 'saved' | 'queued' | 'dirty' | 'saving' | 'error' | 'conflict';
export type AutosaveState = {
  status: AutosaveStatus;
  version: number;
  error?: unknown;
  conflict?: Note;
};

export type AutosaverOptions = {
  body: string;
  version: number;
  save: SaveFn;
  delayMs?: number;
  onChange?: (state: AutosaveState) => void;
  /** Where unacknowledged text is kept (see drafts.ts). Not called after `dispose`. */
  draft?: DraftSink;
  /** M10: `body` is already waiting in the offline outbox. */
  queued?: boolean;
};

export type DraftSink = {
  stash: (body: string, baseVersion: number) => void;
  clear: () => void;
};

export class Autosaver {
  private body: string;
  /** The last text handed off: saved on the server, or queued. */
  private savedBody: string;
  /** M10: the last text handed to the outbox and not yet acknowledged by the server. */
  private queuedBody: string | undefined;
  private version: number;
  private status: AutosaveStatus = 'saved';
  private error: unknown;
  private conflict: Note | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private disposed = false;
  /** Save even if the text equals the last saved text (keep-mine after a conflict). */
  private force = false;
  private readonly delayMs: number;

  constructor(private readonly opts: AutosaverOptions) {
    this.body = opts.body;
    this.savedBody = opts.body;
    this.version = opts.version;
    this.delayMs = opts.delayMs ?? 1000;
    if (opts.queued) {
      this.queuedBody = opts.body;
      this.status = 'queued';
    }
  }

  /** Anything here the server doesn't hold yet (unsaved, queued or in conflict). */
  get hasLocalChanges(): boolean {
    return this.status !== 'saved' || this.queuedBody !== undefined || this.needsSave();
  }

  get state(): AutosaveState {
    const s: AutosaveState = { status: this.status, version: this.version };
    if (this.error !== undefined) s.error = this.error;
    if (this.conflict) s.conflict = this.conflict;
    return s;
  }

  /** The latest local text, saved or not. */
  get text(): string {
    return this.body;
  }

  edit(body: string): void {
    if (this.disposed) return;
    this.body = body;
    this.syncDraft();
    if (this.status === 'conflict') return;
    this.clearTimer();
    if (this.inFlight) return; // the running save picks this up when it finishes
    if (body === this.savedBody) {
      this.set(this.status === 'error' ? 'error' : this.settled());
      return;
    }
    this.set('dirty');
    this.timer = setTimeout(() => void this.run(), this.delayMs);
  }

  /** Save any pending text now; resolves once nothing is left to save (or a conflict stops it). */
  async flush(): Promise<void> {
    this.clearTimer();
    while (!this.disposed) {
      if (this.inFlight) {
        await this.inFlight;
        continue;
      }
      if (this.status === 'conflict' || !this.needsSave()) return;
      await this.run();
      if (this.status === 'error') return;
    }
  }

  /** Overwrite the server copy with the local text, using the server's version. */
  async keepMine(serverVersion: number): Promise<void> {
    this.version = serverVersion;
    this.conflict = undefined;
    this.force = true;
    this.syncDraft();
    this.set('dirty');
    await this.flush();
  }

  /**
   * M10: the outbox delivered `body` as `version`. Newer text still queued stays queued
   * (the outbox rebases it on `version`).
   */
  acked(version: number, body: string): void {
    if (this.disposed) return;
    this.version = version;
    if (this.queuedBody === undefined || this.queuedBody === body) {
      this.queuedBody = undefined;
      this.savedBody = body;
    }
    this.syncDraft();
    if (this.status === 'queued' || (this.status === 'saved' && this.body === this.savedBody)) {
      this.set(this.settled());
    }
  }

  /** Adopt a version produced elsewhere (rename, restore) without saving. */
  setVersion(version: number, body = this.body): void {
    this.version = version;
    this.savedBody = body;
    this.syncDraft();
    if (this.body === body && this.status !== 'conflict') this.set('saved');
  }

  /**
   * Offer `body` (a recovered draft) against the server's note as a conflict: the local text
   * becomes `body`, saving pauses, and the caller resolves it like any 409 (`keepMine`,
   * `adoptServer`, or replacing this Autosaver).
   */
  recover(body: string, server: Note): void {
    if (this.disposed) return;
    this.clearTimer();
    this.body = body;
    this.version = server.version;
    this.savedBody = server.body;
    this.queuedBody = undefined;
    this.conflict = server;
    this.force = false;
    this.syncDraft();
    this.set('conflict');
  }

  /**
   * Close a conflict by adopting the server's version and text as the saved baseline (used
   * when both sides already hold the same text). Local differences, if any, get saved next.
   */
  adoptServer(version: number, serverBody: string): void {
    this.conflict = undefined;
    this.version = version;
    this.savedBody = serverBody;
    this.force = false;
    this.status = 'saved';
    this.edit(this.body);
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  /** Stash the local text while the server lacks it; clear once it has exactly this text. */
  private syncDraft() {
    if (this.disposed || !this.opts.draft) return;
    if (this.needsSave() || this.queuedBody !== undefined) {
      this.opts.draft.stash(this.body, this.version);
    } else this.opts.draft.clear();
  }

  /** The resting status once nothing is left to send. */
  private settled(): AutosaveStatus {
    return this.queuedBody === undefined ? 'saved' : 'queued';
  }

  private needsSave(): boolean {
    return this.force || this.body !== this.savedBody;
  }

  private clearTimer() {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private run(): Promise<void> {
    this.timer = undefined;
    if (this.disposed || this.inFlight || this.status === 'conflict') {
      return this.inFlight ?? Promise.resolve();
    }
    const body = this.body;
    if (!this.needsSave()) {
      this.set(this.settled());
      return Promise.resolve();
    }
    this.set('saving');
    this.inFlight = this.opts
      .save(body, this.version)
      .then(
        (out) => {
          if (out.kind === 'saved') {
            this.version = out.version;
            this.savedBody = body;
            this.queuedBody = undefined;
            this.force = false;
            this.error = undefined;
            this.syncDraft();
            this.set(this.body === body ? 'saved' : 'dirty');
          } else if (out.kind === 'queued') {
            this.savedBody = body;
            this.queuedBody = body;
            this.force = false;
            this.error = undefined;
            this.syncDraft();
            this.set(this.body === body ? 'queued' : 'dirty');
          } else {
            this.conflict = out.current;
            this.set('conflict');
          }
        },
        (err: unknown) => {
          this.error = err;
          this.set('error');
        },
      )
      .finally(() => {
        this.inFlight = undefined;
        // Typing continued while saving: save the rest straight away.
        if (!this.disposed && this.status === 'dirty') void this.run();
      });
    return this.inFlight;
  }

  private set(status: AutosaveStatus) {
    this.status = status;
    if (status !== 'error') this.error = undefined;
    if (!this.disposed) this.opts.onChange?.(this.state);
  }
}
