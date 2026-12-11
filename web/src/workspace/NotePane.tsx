import type { Extension } from '@codemirror/state';
import type { Note, NoteMeta } from '@notes/core';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { api, NotFoundError, PathTakenError } from '../api';
import { Autosaver, type AutosaveState, type AutosaveStatus } from '../autosave';
import { resolveConflict } from '../conflict';
import { clearDraft, type Draft, draftOnOpen, stashDraft, takeDraft } from '../drafts';
import { Editor, type EditorHandle } from '../editor/Editor';
import type { LinkContext } from '../editor/livePreview';
import type { Failure } from '../offline/store';
import { BLOCKED_MESSAGE, NotAvailableOffline, type SyncEngine } from '../offline/sync';
import { remoteUpdate } from '../offline/ui';
import { dirname } from '../tree';
import { Modal } from '../ui/Modal';

export type NoteController = {
  flush: () => Promise<void>;
  /** Rename or move; resolves with an error message to show inline, or undefined. */
  moveTo: (path: string) => Promise<string | undefined>;
  restore: (version: number) => Promise<string | undefined>;
  /** Stop autosaving and drop any unsaved draft (the note has been deleted). */
  discard: () => void;
  goToLine: (line: number) => void;
  current: () => { path: string; version: number; text: string } | undefined;
};

type Props = {
  vaultId: string;
  noteId: string;
  readOnly: boolean;
  /** M10: reads local-first, saves through the outbox when offline (M11a: renames too). */
  sync: SyncEngine;
  links: LinkContext;
  linksKey: unknown;
  focusTitle: boolean;
  controller: RefObject<NoteController | null>;
  onStatus: (status: AutosaveStatus | 'loading') => void;
  onText: (text: string) => void;
  onMeta: (meta: NoteMeta) => void;
  onOpenNote: (noteId: string) => void;
  onMissing: () => void;
  /** Extra editor extensions (attachments). */
  editorExtensions?: Extension[];
  /** M9: put the cursor on this 1-based line once the note is open (tasks view). */
  initialLine?: number;
  /** Shown between the title and the text (saved prompts: Use this prompt). */
  aboveEditor?: ReactNode;
};

/**
 * `recovered`: unsaved text from an earlier visit, offered against `note` as a conflict.
 * `queued`: the note's text is still waiting in the offline outbox (M10).
 */
type Session = {
  note: Note;
  key: number;
  forceSave?: boolean;
  recovered?: Draft;
  queued?: boolean;
};

export function NotePane(props: Props) {
  const { vaultId, noteId, readOnly, sync } = props;
  const latest = useRef(props);
  latest.current = props;

  const q = useQuery({
    queryKey: ['note', vaultId, noteId],
    queryFn: () => sync.loadNote(vaultId, noteId),
    // Local first: offline it opens the local copy instead of pausing for the network.
    networkMode: 'always',
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: (n, e) => !(e instanceof NotFoundError) && !(e instanceof NotAvailableOffline) && n < 2,
  });

  const [session, setSession] = useState<Session | null>(null);
  const [path, setPath] = useState('');
  const [save, setSave] = useState<AutosaveState>();
  const [conflict, setConflict] = useState<Note | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const saverRef = useRef<Autosaver | null>(null);
  const editorRef = useRef<EditorHandle | null>(null);
  const lineDone = useRef(false);
  /** M10: this note's offline writes the server refused for good (kept, never resent). */
  const [failures, setFailures] = useState<{ seq: number; failed: Failure; body: string }[]>([]);
  const [copied, setCopied] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: noteId/vaultId select the note
  useEffect(() => {
    let live = true;
    void sync
      .failedFor(vaultId, noteId)
      .then((f) => live && setFailures(f))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sync, vaultId, noteId, session]);

  useEffect(() => {
    if (q.data && !session) {
      const { note, pending } = q.data;
      // Text left unsaved last time (409, offline, tab closed) is offered back, never dropped.
      const stored = latest.current.readOnly ? undefined : takeDraft(vaultId, noteId);
      const open = draftOnOpen(stored, note);
      // While the outbox still holds this text, its draft stays as the safety net.
      if (open.kind === 'drop' && !pending) clearDraft(vaultId, noteId);
      const recovered = open.kind === 'offer' ? open.draft : undefined;
      setSession({ note, key: 1, recovered, queued: pending });
      setPath(note.path);
      latest.current.onText(recovered?.body ?? note.body);
    }
  }, [q.data, session, vaultId, noteId]);

  // One Autosaver per loaded text. Replacing the session (take theirs, restore) remounts both.
  useEffect(() => {
    if (!session) return;
    const saver = new Autosaver({
      body: session.note.body,
      version: session.note.version,
      queued: !!session.queued && !session.recovered && !session.forceSave,
      save: async (body, version) => {
        const r = await latest.current.sync.save(vaultId, noteId, version, body);
        if (r.kind === 'queued') return { kind: 'queued' };
        if (r.kind === 'conflict') return { kind: 'conflict', current: r.conflict.current };
        latest.current.onMeta(r.meta);
        return { kind: 'saved', version: r.meta.version };
      },
      onChange: setSave,
      // Every unacknowledged change is kept in localStorage until the server has that text.
      draft: {
        stash: (body, baseVersion) =>
          stashDraft(vaultId, noteId, { body, baseVersion, savedAt: new Date().toISOString() }),
        clear: () => clearDraft(vaultId, noteId),
      },
    });
    saverRef.current = saver;
    setSave(saver.state);
    if (session.recovered) saver.recover(session.recovered.body, session.note);
    else if (session.forceSave) void saver.keepMine(session.note.version);
    return () => {
      // Leaving the note: save what's pending, then stop. Whatever a conflict or a failed
      // save leaves unsaved is already in the draft store and is offered on the next open.
      void saver.flush().finally(() => saver.dispose());
      if (saverRef.current === saver) saverRef.current = null;
    };
  }, [session, vaultId, noteId]);

  useEffect(() => {
    latest.current.onStatus(q.isError ? 'error' : save ? save.status : 'loading');
  }, [save, q.isError]);

  useEffect(() => {
    if (q.error instanceof NotFoundError) latest.current.onMissing();
  }, [q.error]);

  // M10: what the sync engine learns about this note while it is open.
  useEffect(
    () =>
      sync.onNote((e) => {
        if (e.vaultId !== vaultId) return;
        const saver = saverRef.current;
        const id = sync.resolve(vaultId, noteId);
        if (e.kind === 'failed' && (e.noteId === id || e.noteId === noteId)) {
          void sync.failedFor(vaultId, noteId).then(setFailures);
          return;
        }
        if (!saver) return;
        if (e.kind === 'saved' && e.noteId === id) saver.acked(e.version, e.body);
        else if (e.kind === 'conflict' && e.noteId === id) saver.recover(saver.text, e.current);
        else if (e.kind === 'remote' && e.note.id === id) {
          const action = remoteUpdate(
            {
              hasLocalChanges: saver.hasLocalChanges,
              version: saver.state.version,
              text: saver.text,
            },
            e.note,
          );
          if (action === 'ignore') return;
          saver.setVersion(e.note.version, e.note.body);
          // The path shown is the local view's: a rename still queued keeps showing, so a
          // pull never flashes the old name.
          void sync
            .readNote(vaultId, noteId)
            .then((r) => {
              if (saverRef.current === saver) setPath(r?.note.path ?? e.note.path);
            })
            .catch(() => {});
          if (action === 'replace') {
            editorRef.current?.replaceDoc(e.note.body);
            latest.current.onText(e.note.body);
          }
        } else if (e.kind === 'moved' && e.noteId === id) {
          // A rename queued offline went (maybe numbered): follow the stored path and, when
          // the server holds exactly this text, its version.
          setPath(e.path);
          void sync
            .loadNote(vaultId, noteId)
            .then(({ note }) => {
              if (saverRef.current === saver && note.body === saver.text) {
                saver.setVersion(note.version, note.body);
              }
            })
            .catch(() => {});
        } else if (e.kind === 'gone' && e.noteId === id && !saver.hasLocalChanges) {
          latest.current.onMissing();
        }
      }),
    [sync, vaultId, noteId],
  );

  // A 409 from autosave: let the owner's policy decide, or ask.
  // biome-ignore lint/correctness/useExhaustiveDependencies: replaceWith only calls state setters
  useEffect(() => {
    const saver = saverRef.current;
    const server = save?.conflict;
    if (!saver || save?.status !== 'conflict' || !server) return;
    if (saver.text === server.body) {
      saver.adoptServer(server.version, server.body);
      return;
    }
    const choice = resolveConflict(saver.text, server);
    if (choice.kind === 'keepMine') void saver.keepMine(server.version);
    else if (choice.kind === 'takeTheirs') replaceWith(server);
    else if (choice.kind === 'merge') replaceWith({ ...server, body: choice.body }, true);
    else {
      setConflict(server);
      setConflictOpen(true);
    }
  }, [save]);

  /** Load `note` as the new baseline. The old local text is settled, so its draft goes. */
  function replaceWith(note: Note, forceSave = false) {
    saverRef.current?.dispose();
    clearDraft(vaultId, noteId);
    setConflict(null);
    setConflictOpen(false);
    setPath(note.path);
    setSession((s) => ({ note, key: (s?.key ?? 0) + 1, forceSave }));
    latest.current.onText(note.body);
  }

  // Warn before closing the tab with unsaved text.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const st = saverRef.current?.state.status;
      if (st === 'dirty' || st === 'saving' || st === 'conflict') e.preventDefault();
    };
    addEventListener('beforeunload', onBeforeUnload);
    return () => removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const textTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onChange = (doc: string) => {
    saverRef.current?.edit(doc);
    clearTimeout(textTimer.current);
    textTimer.current = setTimeout(() => latest.current.onText(doc), 250);
  };

  async function moveTo(newPath: string): Promise<string | undefined> {
    const saver = saverRef.current;
    if (!saver) return 'The note is still loading.';
    await saver.flush();
    if (saver.state.status === 'conflict') return 'Resolve the save conflict first.';
    const body = saver.text;
    try {
      // M11a: through the sync engine; offline (or with text still queued) it's queued and
      // the tree shows the new path at once.
      const r = await sync.move(vaultId, noteId, saver.state.version, newPath);
      if (r.kind === 'conflict') {
        return 'This note was changed on another device. Reopen it, then try again.';
      }
      if (r.kind === 'moved') {
        saver.setVersion(r.meta.version, body);
        setPath(r.meta.path);
        latest.current.onMeta(r.meta);
      } else setPath(newPath);
      return undefined;
    } catch (e) {
      if (e instanceof PathTakenError)
        return `There’s already a note at “${newPath.replace(/\.md$/, '')}”.`;
      if (e instanceof Error && e.message === BLOCKED_MESSAGE) return BLOCKED_MESSAGE;
      return e instanceof Error ? `Couldn't rename: ${e.message}` : String(e);
    }
  }

  async function restore(version: number): Promise<string | undefined> {
    const saver = saverRef.current;
    if (!saver) return 'The note is still loading.';
    await saver.flush();
    const r = await api.restore(vaultId, noteId, saver.state.version, { version });
    if (r.kind === 'conflict') return 'This note changed meanwhile. Reopen it, then restore.';
    latest.current.onMeta(r.meta);
    replaceWith(await api.getNote(vaultId, noteId));
    return undefined;
  }

  props.controller.current = {
    flush: () => saverRef.current?.flush() ?? Promise.resolve(),
    moveTo,
    restore,
    discard: () => {
      saverRef.current?.dispose();
      clearDraft(vaultId, noteId);
    },
    goToLine: (line) => editorRef.current?.goToLine(line),
    current: () =>
      saverRef.current
        ? { path, version: saverRef.current.state.version, text: saverRef.current.text }
        : undefined,
  };

  async function copyFailedText() {
    const text = failures.at(-1)?.body;
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  /** Drop the refused writes; the note goes back to the server's copy. */
  async function discardFailed() {
    let note: Note | undefined;
    for (const f of failures) note = await sync.discardFailed(vaultId, f.seq);
    setFailures([]);
    setCopied(false);
    if (note) replaceWith(note);
    else latest.current.onMissing();
  }

  async function copyMineToNewNote() {
    const saver = saverRef.current;
    if (!saver || !conflict) return;
    const base = path.replace(/\.md$/, '');
    // Through the sync engine: a free name ("… (my copy) 2.md"), and it works offline too.
    const created = await sync.create(vaultId, `${base} (my copy).md`, saver.text);
    latest.current.onMeta(created);
    replaceWith(conflict);
    latest.current.onOpenNote(created.id);
  }

  // The open conflict is the recovered draft (not a 409) while it is still the loaded note.
  const recoveredAt =
    session?.recovered && conflict === session.note ? session.recovered.savedAt : undefined;

  if (q.isError && !(q.error instanceof NotFoundError)) {
    const offlineMiss = q.error instanceof NotAvailableOffline;
    return (
      <div className="pane-message" role="alert">
        <h2>{offlineMiss ? 'Not available offline yet' : "Couldn't open this note"}</h2>
        <p>
          {offlineMiss
            ? 'This note hasn’t been downloaded to this device. It will be once you’re back online.'
            : String(q.error)}
        </p>
        <button type="button" className="btn" onClick={() => q.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="note-loading" aria-busy="true">
        <span className="sr-only">Loading note…</span>
      </div>
    );
  }

  return (
    <article className="note-page">
      <TitleField
        key={`${session.key}:${path}`}
        path={path}
        readOnly={readOnly}
        locked={failures.length > 0 ? BLOCKED_MESSAGE : undefined}
        autoFocus={props.focusTitle}
        onCommit={(title) => moveTo(dirname(path) ? `${dirname(path)}/${title}.md` : `${title}.md`)}
      />
      {conflict && !conflictOpen && (
        <div className="conflict-banner" role="status">
          <span>
            {recoveredAt
              ? `Recovered unsaved changes from ${new Date(recoveredAt).toLocaleString()}. They aren't saved yet.`
              : "This note has a save conflict. Your changes aren't saved yet."}
          </span>
          <button type="button" className="btn btn-small" onClick={() => setConflictOpen(true)}>
            Resolve
          </button>
        </div>
      )}
      {failures.length > 0 && (
        <div className="conflict-banner sync-failed" role="alert">
          <span>{failureText(failures.at(-1)?.failed)}</span>
          <span className="banner-actions">
            <button type="button" className="btn btn-small" onClick={copyFailedText}>
              {copied ? 'Copied' : 'Copy text'}
            </button>
            <button type="button" className="btn btn-small" onClick={discardFailed}>
              Discard
            </button>
          </span>
        </div>
      )}
      {props.aboveEditor}
      <Editor
        key={session.key}
        initialDoc={session.recovered?.body ?? session.note.body}
        readOnly={readOnly}
        links={props.links}
        linksKey={props.linksKey}
        onChange={onChange}
        onReady={(h) => {
          editorRef.current = h;
          const line = latest.current.initialLine;
          if (h && line && !lineDone.current) {
            lineDone.current = true;
            h.goToLine(line);
          }
        }}
        label={`Note text: ${session.note.title}`}
        extensions={props.editorExtensions}
      />
      {conflict && conflictOpen && (
        <ConflictDialog
          local={saverRef.current?.text ?? ''}
          server={conflict}
          recoveredAt={recoveredAt}
          onClose={() => setConflictOpen(false)}
          onKeepMine={() => {
            setConflict(null);
            setConflictOpen(false);
            void saverRef.current?.keepMine(conflict.version);
          }}
          onTakeTheirs={() => replaceWith(conflict)}
          onCopyMine={copyMineToNewNote}
        />
      )}
    </article>
  );
}

/** Why the server refused this note's offline changes, and what the user can do. */
export function failureText(f: Failure | undefined): string {
  const why =
    f?.status === 403
      ? 'you can no longer edit this library'
      : f?.status === 413
        ? 'the note got too large'
        : `the server refused them (${f?.code ?? 'error'})`;
  return `Changes made offline couldn’t sync: ${why}. Copy the text to keep it, or discard it.`;
}

function TitleField({
  path,
  readOnly,
  locked,
  autoFocus,
  onCommit,
}: {
  path: string;
  readOnly: boolean;
  /** Shown as a tooltip; the title can't be edited meanwhile (M11a: a refused change). */
  locked?: string | undefined;
  autoFocus: boolean;
  onCommit: (title: string) => Promise<string | undefined>;
}) {
  const title = (path.split('/').pop() ?? '').replace(/\.md$/, '');
  const [draft, setDraft] = useState(title);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  const errId = useId();

  useEffect(() => {
    if (autoFocus && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [autoFocus]);

  /** Resolves true when the title is now saved (or unchanged). */
  async function commit(): Promise<boolean> {
    const next = draft.trim();
    if (busy.current) return false;
    if (next === title) {
      setError(undefined);
      return true;
    }
    if (!next) {
      setDraft(title);
      return true;
    }
    if (next.includes('/')) {
      setError('Titles can’t contain “/”. Use Move to put the note in another folder.');
      return false;
    }
    busy.current = true;
    const err = await onCommit(next);
    busy.current = false;
    setError(err);
    return !err;
  }

  if (readOnly) return <h1 className="note-title note-title-static">{title}</h1>;
  return (
    <div className="note-title-wrap">
      <input
        ref={ref}
        className="note-title"
        value={draft}
        readOnly={!!locked}
        title={locked}
        aria-label="Note title"
        aria-invalid={!!error}
        aria-describedby={error ? errId : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(undefined);
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commit().then((ok) => {
              if (ok)
                (document.querySelector('.note-page .cm-content') as HTMLElement | null)?.focus();
            });
          } else if (e.key === 'Escape') {
            setDraft(title);
            setError(undefined);
          }
        }}
        spellCheck={false}
      />
      {error && (
        <p className="field-error title-error" id={errId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function ConflictDialog({
  local,
  server,
  recoveredAt,
  onClose,
  onKeepMine,
  onTakeTheirs,
  onCopyMine,
}: {
  local: string;
  server: Note;
  /** Set when "yours" is a draft recovered from an earlier visit rather than a fresh 409. */
  recoveredAt?: string | undefined;
  onClose: () => void;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
  onCopyMine: () => Promise<void>;
}) {
  const when = new Date(server.updatedAt).toLocaleString();
  return (
    <Modal
      title={recoveredAt ? 'Recovered unsaved changes' : 'This note changed somewhere else'}
      onClose={onClose}
      wide
    >
      {recoveredAt ? (
        <p className="modal-text">
          Changes you made on {new Date(recoveredAt).toLocaleString()} never reached the server. The
          saved note is version {server.version} ({when}). Choose which text to keep.
        </p>
      ) : (
        <p className="modal-text">
          Someone saved a newer version (v{server.version}, {when}) while you were editing. Choose
          which text to keep.
        </p>
      )}
      <div className="conflict-cols">
        <section aria-label="Your version">
          <h3>{recoveredAt ? 'Yours, recovered' : 'Yours, not saved'}</h3>
          <pre>{local}</pre>
        </section>
        <section aria-label="Saved version">
          <h3>Saved version {server.version}</h3>
          <pre>{server.body}</pre>
        </section>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => void onCopyMine()}>
          Copy mine to a new note
        </button>
        <button type="button" className="btn" onClick={onTakeTheirs}>
          {recoveredAt ? 'Discard mine' : 'Take theirs'}
        </button>
        <button type="button" className="btn btn-primary" onClick={onKeepMine}>
          Keep mine
        </button>
      </div>
    </Modal>
  );
}
