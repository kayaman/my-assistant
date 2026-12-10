import newsreaderFont from '@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2?url';
import type { FileMeta, Me, Note, NoteMeta, Tree } from '@notes/core';
import { parentFolder as dirname, roleAtLeast, titleFromPath } from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, PathTakenError } from '../api';
import type { AutosaveStatus } from '../autosave';
import { bodyFromTemplate, planDaily } from '../daily';
import { downloadItems, downloadMarkdown, downloadZip, printNote } from '../download';
import type { LinkContext } from '../editor/livePreview';
import { FilesSection } from '../files/FilesSection';
import { folderLabel, moveErrorText, noteFolderOf } from '../files/fileList';
import { useAttachments } from '../files/useAttachments';
import {
  type MoveItem,
  movedFolderPath,
  movedNotePath,
  nameOfItem,
  renameTarget,
  skippedText,
} from '../folderMove';
import { newNotePathFor, resolveWikilink } from '../links';
import { BLOCKED_MESSAGE } from '../offline/sync';
import { needsServerFor, onlineOnly, shareAction, treeQueryFn } from '../offline/ui';
import { useSyncEngine, useSyncStatus } from '../offline/useSync';
import { outline } from '../outline';
import { liveNotes, loadRecent, pushRecent, togglePin } from '../recent';
import type { PaletteMode } from '../search/fullText';
import { browserShareDeps, LAST_VAULT_KEY, parseShareParams, shareNote } from '../share';
import { membersKey, nextVaultAfterLeaving } from '../sharing/model';
import { ShareDialog } from '../sharing/ShareDialog';
import { loadTheme, setTheme, type ThemePrefs } from '../theme';
import { ConfirmDialog, PromptDialog } from '../ui/Modal';
import { DeleteAccountDialog } from './DeleteAccountDialog';
import { type FailedFolder, FailedFoldersDialog } from './FailedFoldersDialog';
import { Header } from './Header';
import { HistoryDrawer } from './HistoryDrawer';
import { MoveToFolderDialog } from './MoveToFolderDialog';
import { type NoteController, NotePane } from './NotePane';
import { PublishDialog, publicUrl } from './PublishDialog';
import { QuickSwitcher } from './QuickSwitcher';
import { RightPanel } from './RightPanel';
import { SettingsDialog } from './SettingsDialog';
import { INBOX, ShareTargetForm } from './ShareTarget';
import { Sidebar } from './Sidebar';
import { TasksView } from './TasksView';
import { ExportDialog, ImportDialog } from './TransferDialog';
import { TrashView } from './TrashView';
import { useFolderMove } from './useFolderMove';
import { loadPreviewBody } from './useLinkInteractions';
import { useRoute } from './useRoute';
import { useWorkspaceInteractions } from './useWorkspaceInteractions';

type Dialog =
  | { kind: 'newVault' }
  | { kind: 'renameVault' }
  | { kind: 'newFolder'; parent: string }
  | { kind: 'deleteFolder'; path: string }
  | { kind: 'move' }
  /** M12 "Move to folder…" for a note, an attachment (M11b) or a folder. */
  | { kind: 'moveTo'; item: MoveItem }
  /** M12 "Rename folder…". */
  | { kind: 'renameFolder'; path: string }
  /** `changed`: the delete hit a 409 because someone saved the note since it was opened. */
  | { kind: 'delete'; changed?: Note }
  /** M11a: deleting a note whose text hasn't synced yet discards that text: ask first. */
  | { kind: 'discardDelete' }
  | { kind: 'history' }
  | { kind: 'switcher'; mode?: PaletteMode }
  | { kind: 'share' }
  | { kind: 'deleteAccount' }
  | { kind: 'settings' }
  | { kind: 'fromTemplate'; template: NoteMeta }
  | { kind: 'publish' }
  /** M9 export of the vault, or (with `folder`) a folder download. */
  | { kind: 'export'; folder?: string }
  | { kind: 'import' }
  /** M10: signing out would discard changes not synced yet. */
  | { kind: 'signOut'; pending: number }
  /** M11a: folder changes the server refused, each with Discard (from the sync chip). */
  | { kind: 'failedFolders' };

const NARROW = '(max-width: 860px)';
const isNarrow = () => matchMedia(NARROW).matches;
const PANES_KEY = 'notes.panes';

function usePanes() {
  const [panes, setPanes] = useState(() => {
    const saved = JSON.parse(localStorage.getItem(PANES_KEY) ?? '{}') as {
      left?: boolean;
      right?: boolean;
    };
    return isNarrow()
      ? { left: false, right: false }
      : { left: saved.left ?? true, right: saved.right ?? true };
  });
  const set = (next: { left: boolean; right: boolean }) => {
    setPanes(next);
    if (!isNarrow()) localStorage.setItem(PANES_KEY, JSON.stringify(next));
  };
  return [panes, set] as const;
}

function local(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** A toast is a message, optionally with one action (Undo). */
type Toast = string | { text: string; action: { label: string; run: () => void } };

/** The last segment of a folder path. */
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const errText = (e: unknown) =>
  e instanceof ApiError ? `The server said “${e.code}” (${e.status}).` : String(e);

export function Workspace({ me: initialMe, onSignOut }: { me: Me; onSignOut: () => void }) {
  const qc = useQueryClient();
  const [route, navigate] = useRoute();
  const meQ = useQuery({ queryKey: ['me'], queryFn: api.me, initialData: initialMe });
  const me = meQ.data;
  const vault = me.vaults.find((v) => v.id === route.vaultId);
  const vaultId = vault?.id;
  const canEdit = !!vault && roleAtLeast(vault.role, 'editor');

  // M10: local copy + outbox, synced in the background.
  const vaultIds = useMemo(() => me.vaults.map((v) => v.id), [me.vaults]);
  const engine = useSyncEngine(me.user.id, vaultIds, vaultId);
  const syncStatus = useSyncStatus(engine);
  const offline = !syncStatus.online;

  const view = route.view;
  // No vault in the URL (or an unknown one): open the first. The share target picks its own.
  useEffect(() => {
    if (!vault && me.vaults[0] && view !== 'share') {
      navigate({ vaultId: me.vaults[0].id }, { replace: true });
    }
  }, [vault, me.vaults, navigate, view]);

  const treeQ = useQuery({
    queryKey: ['tree', vaultId],
    queryFn: engine ? treeQueryFn(engine, vaultId ?? '', api.tree) : () => api.tree(vaultId ?? ''),
    enabled: !!vaultId && !!engine,
    // Offline it reads the local copy: never paused waiting for the network.
    networkMode: 'always',
  });
  // The local copy shows at once; the query's network refresh replaces it.
  useEffect(() => {
    if (!engine || !vaultId) return;
    void engine.readTree(vaultId).then((t) => {
      if (t && !qc.getQueryData(['tree', vaultId])) qc.setQueryData(['tree', vaultId], t);
    });
  }, [engine, vaultId, qc]);
  useEffect(() => engine?.onTree((v, t) => qc.setQueryData(['tree', v], t)), [engine, qc]);
  const tagsQ = useQuery({
    queryKey: ['tags', vaultId],
    queryFn: () => api.tags(vaultId ?? ''),
    enabled: !!vaultId && !offline,
  });
  const notes = treeQ.data?.notes ?? [];
  const noteId = route.noteId;
  const currentMeta = notes.find((n) => n.id === noteId);

  // M9 recent notes (this device): the last 15 opened, newest first.
  const [recentIds, setRecentIds] = useState<{ vaultId?: string; ids: string[] }>({ ids: [] });
  useEffect(() => {
    if (!vaultId) return;
    setRecentIds({
      vaultId,
      ids: noteId ? pushRecent(local(), vaultId, noteId) : loadRecent(local(), vaultId),
    });
  }, [vaultId, noteId]);
  const recentNotes = useMemo(
    () => liveNotes(recentIds.vaultId === vaultId ? recentIds.ids : [], notes),
    [recentIds, vaultId, notes],
  );
  // M9 pins (server, per user per vault).
  const pins = vault?.pins ?? [];
  const pinnedNotes = useMemo(() => liveNotes(vault?.pins ?? [], notes), [vault?.pins, notes]);

  const backlinksQ = useQuery({
    queryKey: ['backlinks', vaultId, noteId],
    queryFn: () => api.backlinks(vaultId ?? '', noteId ?? ''),
    enabled: !!vaultId && !!noteId && !offline && !noteId.startsWith('tmp-'),
  });

  const [panes, setPanes] = usePanes();
  // The tag filter belongs to one vault; switching vaults clears it.
  const [tagState, setTagState] = useState<{ vaultId?: string; tag?: string }>({});
  const tagFilter = tagState.vaultId === vaultId ? tagState.tag : undefined;
  const setTagFilter = (tag: string | undefined) => setTagState({ vaultId, tag });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** M9: open a note at a line (a task picked in the tasks view). */
  const [pendingLine, setPendingLine] = useState<{ noteId: string; line: number }>();
  const [theme, setThemeState] = useState<ThemePrefs>(() => loadTheme(localStorage));
  const [status, setStatus] = useState<AutosaveStatus | 'loading'>();
  const [text, setText] = useState('');
  const [focusTitleFor, setFocusTitleFor] = useState<string>();
  const ctl = useRef<NoteController | null>(null);
  // M6: when this tab last wrote a note; the search index can lag behind it by a few seconds.
  const lastWriteAt = useRef(0);

  const openNote = useCallback(
    (id: string) => {
      if (!vaultId) return;
      navigate({ vaultId, noteId: id });
      if (isNarrow()) setPanes({ left: false, right: false });
    },
    [vaultId, navigate, setPanes],
  );

  /** Merge a note's new metadata into the tree cache and refresh what depends on it. */
  const onMeta = useCallback(
    (meta: NoteMeta) => {
      lastWriteAt.current = Date.now();
      qc.setQueryData<Tree>(['tree', vaultId], (t) =>
        t
          ? {
              ...t,
              notes: t.notes.some((n) => n.id === meta.id)
                ? t.notes.map((n) => (n.id === meta.id ? { ...meta } : n))
                : [...t.notes, meta],
            }
          : t,
      );
      void qc.invalidateQueries({ queryKey: ['tags', vaultId] });
      void qc.invalidateQueries({ queryKey: ['backlinks', vaultId] });
      void qc.invalidateQueries({ queryKey: ['tree', vaultId] });
    },
    [qc, vaultId],
  );

  /**
   * Creates `path`, or `name 2.md`, `name 3.md`, … when it is taken. M10: through the sync
   * engine, so it also works offline (a temp id until the outbox sends it).
   */
  async function createUnique(inVault: string, path: string, body: string): Promise<Note> {
    if (engine) return engine.create(inVault, path, body);
    let p = path;
    for (let i = 2; ; i++) {
      try {
        return await api.createNote(inVault, { path: p, body });
      } catch (e) {
        if (!(e instanceof PathTakenError) || i > 50) throw e;
        p = path.replace(/\.md$/, ` ${i}.md`);
      }
    }
  }

  async function createNoteAt(path: string, body = '', focusTitle = false) {
    if (!vaultId) return;
    const note = await createUnique(vaultId, path, body);
    onMeta(note);
    if (focusTitle) setFocusTitleFor(note.id);
    openNote(note.id);
  }

  // M9 share target: remember the vault last used, the default for /share.
  useEffect(() => {
    if (!vaultId) return;
    try {
      localStorage.setItem(LAST_VAULT_KEY, vaultId);
    } catch {
      // only a default
    }
  }, [vaultId]);
  const [shared] = useState(() => parseShareParams(location.search));

  /** Share out: the public link if published, else the Markdown; clipboard as a fallback. */
  const shareCurrent = async () => {
    if (!vaultId || !noteId) return;
    const body = ctl.current?.current()?.text ?? (await api.getNote(vaultId, noteId)).body;
    const token = currentMeta?.publicToken;
    const outcome = await shareNote(
      { title, body, url: token ? publicUrl(location.origin, token) : undefined },
      browserShareDeps(),
    );
    if (outcome === 'copied-link') setToast('Link copied.');
    else if (outcome === 'copied-text') setToast('Copied the note as Markdown.');
    else if (outcome === 'failed') setToast('Sharing isn’t available in this browser.');
  };

  const newNote = (folder: string) =>
    void createNoteAt(folder ? `${folder}/Untitled.md` : 'Untitled.md', '', true).catch((e) =>
      alertError(e),
    );

  const [toast, setToast] = useState<Toast>();
  const alertError = (e: unknown) => setToast(`Something went wrong. ${errText(e)}`);
  useEffect(() => {
    if (!toast) return;
    // Undo stays a little longer than a plain message.
    const t = setTimeout(() => setToast(undefined), typeof toast === 'string' ? 6000 : 10_000);
    return () => clearTimeout(t);
  }, [toast]);

  /**
   * M9: DELETE moves to the trash; Undo restores (and reopens) the note. M11a: a delete
   * still queued is taken back on this device; one already sent comes back from the trash.
   */
  const undoTrashNote = (id: string, title: string) =>
    setToast({
      text: `Moved “${title}” to the trash.`,
      action: {
        label: 'Undo',
        run: () => {
          if (!vaultId) return;
          setToast(undefined);
          void (async () => {
            if (engine && (await engine.undoTrash(vaultId, id))) {
              openNote(id);
              return;
            }
            // A note created offline: once its create went, it has a real id, and its delete
            // put it in the server's trash. One never sent never reached the trash.
            const real = engine ? engine.resolve(vaultId, id) : id;
            if (real.startsWith('tmp-')) {
              setToast('Couldn’t undo; the note was already removed.');
              return;
            }
            const meta = await api.restoreTrashedNote(vaultId, real);
            onMeta(meta);
            void qc.invalidateQueries({ queryKey: ['trash', vaultId] });
            openNote(meta.id);
            if (meta.title !== title) setToast(`Restored as “${meta.title}”.`);
          })().catch(alertError);
        },
      },
    });
  const onRestoredFile = (meta: FileMeta) => files.restored(meta);
  const trashFile = async (file: FileMeta) => {
    if (!vaultId) return;
    try {
      await files.remove(file);
    } catch (e) {
      alertError(e);
      return;
    }
    void qc.invalidateQueries({ queryKey: ['trash', vaultId] });
    setToast({
      text: `Moved “${file.name}” to the trash.`,
      action: {
        label: 'Undo',
        run: () => {
          setToast(undefined);
          void api
            .restoreTrashedFile(vaultId, file.id)
            .then((meta) => {
              onRestoredFile(meta);
              void qc.invalidateQueries({ queryKey: ['trash', vaultId] });
              if (meta.name !== file.name) setToast(`Restored as “${meta.name}”.`);
            })
            .catch(alertError);
        },
      },
    });
  };
  /**
   * Move the open note to the trash, through the sync engine (M11a: queued offline). Its
   * version guards against trashing unseen changes; `changed` is "anyway" after that 409.
   * Unsent text would be discarded, so that asks first (`confirmed` once answered).
   */
  const trashingRef = useRef<string>(undefined);
  const trashNote = async (opts: { changed?: Note; confirmed?: boolean } = {}) => {
    if (!vaultId || !noteId || !engine) return;
    let version = opts.changed?.version;
    if (version === undefined) {
      // Save pending edits first so our own autosave can't look like someone else's.
      await ctl.current?.flush();
      version = ctl.current?.current()?.version ?? currentMeta?.version;
      if (version === undefined) return;
      if (!opts.confirmed && (await engine.hasUnsentText(vaultId, noteId))) {
        setDialog({ kind: 'discardDelete' });
        return;
      }
    }
    // Our own delete emits `gone` before it resolves: not a note that went missing.
    trashingRef.current = noteId;
    let r: Awaited<ReturnType<typeof engine.trash>>;
    try {
      r = await engine.trash(vaultId, noteId, version);
    } finally {
      trashingRef.current = undefined;
    }
    if (r.kind === 'conflict') {
      setDialog({ kind: 'delete', changed: r.current });
      return;
    }
    ctl.current?.discard();
    qc.setQueryData<Tree>(['tree', vaultId], (t) =>
      t ? { ...t, notes: t.notes.filter((n) => n.id !== noteId) } : t,
    );
    void qc.invalidateQueries({ queryKey: ['tags', vaultId] });
    void qc.invalidateQueries({ queryKey: ['trash', vaultId] });
    setDialog(null);
    navigate({ vaultId });
    undoTrashNote(noteId, currentMeta?.title ?? 'the note');
  };

  /** M11a: folder changes the server refused for good; the sync chip lists them. */
  const [failedFolders, setFailedFolders] = useState<FailedFolder[]>([]);
  useEffect(() => {
    if (!engine || !syncStatus.failed) {
      setFailedFolders([]);
      return;
    }
    let live = true;
    void engine
      .failedFolders()
      .then((f) => live && setFailedFolders(f))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [engine, syncStatus.failed]);

  /** M11a: rename, move and trash wait while the server refuses this note's change. */
  const [blocked, setBlocked] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a refusal changes the failed count
  useEffect(() => {
    setBlocked(false); // never a stale value for a note just switched to
    if (!engine || !vaultId || !noteId) return;
    let live = true;
    void engine
      .blocked(vaultId, noteId)
      .then((b) => live && setBlocked(b))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [engine, vaultId, noteId, syncStatus.failed]);
  /** Rename, move and trash work offline (M11a), but not on a note with a refused change. */
  const unlessBlocked = <T extends object>(item: T) =>
    blocked ? { ...item, disabled: true as const, hint: BLOCKED_MESSAGE } : item;

  // Names for "Deleted by …" in the trash.
  const membersQ = useQuery({
    queryKey: membersKey(vaultId ?? ''),
    queryFn: () => api.members(vaultId ?? ''),
    enabled: !!vaultId && view === 'trash',
  });
  const nameOf = (userId: string) =>
    userId === me.user.id
      ? 'you'
      : (membersQ.data?.members.find((m) => m.userId === userId)?.name ??
        membersQ.data?.members.find((m) => m.userId === userId)?.email ??
        'someone else');

  const setPinsCache = (id: string, next: string[]) =>
    qc.setQueryData<Me>(['me'], (m) =>
      m ? { ...m, vaults: m.vaults.map((x) => (x.id === id ? { ...x, pins: next } : x)) } : m,
    );
  /** Optimistic: the sidebar updates at once and rolls back if the server refuses. */
  const togglePinned = async (id: string) => {
    if (!vaultId) return;
    const before = pins;
    const next = togglePin(before, id);
    setPinsCache(vaultId, next);
    try {
      const res = await api.setPins(vaultId, next);
      setPinsCache(vaultId, res.noteIds);
    } catch (e) {
      setPinsCache(vaultId, before);
      setToast(
        e instanceof ApiError && e.code === 'too_many_pins'
          ? 'You can pin up to 50 notes. Unpin one first.'
          : `Couldn’t update your pins. ${errText(e)}`,
      );
    }
  };

  /** Today's daily note: open it, or create it from the vault's template. */
  const openDaily = async () => {
    if (!vault || !vaultId) return;
    try {
      const fresh = await qc.fetchQuery({
        queryKey: ['tree', vaultId],
        queryFn: engine ? treeQueryFn(engine, vaultId, api.tree) : () => api.tree(vaultId),
        staleTime: 0,
        networkMode: 'always',
      });
      const now = new Date();
      const plan = planDaily(vault.settings, fresh.notes, now);
      if (plan.kind === 'open') {
        openNote(plan.noteId);
        return;
      }
      if (!canEdit) {
        setToast('There’s no daily note for today, and this vault is read-only for you.');
        return;
      }
      const tpl = plan.templatePath
        ? fresh.notes.find((n) => n.path.toLowerCase() === plan.templatePath?.toLowerCase())
        : undefined;
      const template = tpl ? await loadBody(vaultId, tpl.id) : undefined;
      await createNoteAt(plan.path, bodyFromTemplate(template, plan.path, now));
    } catch (e) {
      alertError(e);
    }
  };
  /** A note's text, local first (M10). */
  async function loadBody(inVault: string, id: string): Promise<string> {
    if (engine) return (await engine.loadNote(inVault, id)).note.body;
    return (await api.getNote(inVault, id)).body;
  }
  const dailyRef = useRef(openDaily);
  dailyRef.current = openDaily;

  // M5 attachments: file list, editor embeds + paste/drop upload, Attach file.
  const files = useAttachments({
    vaultId,
    canEdit,
    offline,
    notify: setToast,
    engine,
    treeFiles: treeQ.data?.files,
    noteFolder: noteFolderOf(currentMeta?.path),
  });

  // M10: a note created offline got its real id: follow it. Refusals and conflicts on notes
  // that aren't open are told here (the open one shows its own conflict).
  const routeRef = useRef({ vaultId, noteId });
  routeRef.current = { vaultId, noteId };
  useEffect(
    () =>
      engine?.onNote((e) => {
        const cur = routeRef.current;
        if (e.kind === 'created' && cur.vaultId === e.vaultId && cur.noteId === e.tempId) {
          navigate({ vaultId: e.vaultId, noteId: e.note.id }, { replace: true });
        } else if (e.kind === 'kept') {
          setToast(`“${e.note.title}” was changed on another device, so it was kept.`);
        } else if (e.kind === 'moved' && e.path !== e.requested) {
          setToast(
            `“${titleFromPath(e.requested)}” was saved as “${titleFromPath(e.path)}”, because that name was taken.`,
          );
        } else if (e.kind === 'recreated') {
          setToast(
            `“${e.note.title}” was deleted on another device; your changes were saved as a new note.`,
          );
        } else if (e.kind === 'failed' && e.noteId === '') {
          setToast('A folder change couldn’t sync.');
        } else if (e.kind === 'failed' && cur.noteId !== e.noteId) {
          setToast('Some offline changes couldn’t sync. Open the note to copy or discard them.');
        } else if (e.kind === 'conflict' && cur.noteId !== e.noteId) {
          setToast(
            `“${e.current.title}” changed on another device. Your offline edits are kept: open it to choose.`,
          );
        }
      }),
    [engine, navigate],
  );

  // M12: folder moves and renames run as a server job (online only).
  const folderMove = useFolderMove({
    vaultId,
    engine,
    offline,
    beforeMove: async () => {
      await ctl.current?.flush();
    },
    onDone: (move, job) => {
      lastWriteAt.current = Date.now();
      for (const key of ['tree', 'files', 'tags', 'backlinks']) {
        void qc.invalidateQueries({ queryKey: [key, move.vaultId] });
      }
      const renamed = dirname(move.from) === dirname(move.to);
      const skipped = job.stats?.skipped ?? 0;
      setToast(
        (renamed
          ? `Renamed “${basename(move.from)}” to “${basename(move.to)}”.`
          : `Moved “${basename(move.from)}” to ${folderLabel(dirname(move.to))}.`) +
          (skipped > 0 ? ` ${skippedText(skipped, move.from)}` : ''),
      );
    },
    onFailed: (message, move) => {
      void qc.invalidateQueries({ queryKey: ['tree', move.vaultId] });
      if (!move.retry) {
        setToast(message);
        return;
      }
      // The server resumes a failed move when the same from/to is sent again.
      setToast({
        text: message,
        action: {
          label: 'Try again',
          run: () => {
            setToast(undefined);
            void folderMove
              .start(move.from, move.to)
              .then((err) => err && setToast(err))
              .catch(alertError);
          },
        },
      });
    },
  });

  /**
   * M12: move a note into `folder`, keeping its name. The open note goes through its editor
   * (saves first); others straight through the sync engine. Both work offline.
   */
  async function moveNoteTo(
    item: Extract<MoveItem, { kind: 'note' }>,
    folder: string,
  ): Promise<string | undefined> {
    if (!vaultId || !engine) return undefined;
    const target = movedNotePath(item.path, folder);
    let err: string | undefined;
    if (item.id === noteId && ctl.current) {
      err = await ctl.current.moveTo(target);
    } else {
      const meta = notes.find((n) => n.id === item.id);
      if (!meta) return 'That note no longer exists.';
      try {
        const r = await engine.move(vaultId, item.id, meta.version, target);
        if (r.kind === 'conflict') {
          err = 'This note was changed on another device. Try again.';
        } else if (r.kind === 'moved') onMeta(r.meta);
      } catch (e) {
        if (e instanceof PathTakenError) {
          err = `There’s already a note at “${target.replace(/\.md$/, '')}”.`;
        } else err = e instanceof Error ? e.message : String(e);
      }
    }
    if (!err) setToast(`Moved “${item.title}” to ${folderLabel(folder)}.`);
    return err;
  }

  /** M12: "Move to folder…" and drag-and-drop. Resolves with what went wrong, if anything. */
  async function moveItemTo(item: MoveItem, folder: string): Promise<string | undefined> {
    if (item.kind === 'note') return moveNoteTo(item, folder);
    if (item.kind === 'folder')
      return folderMove.start(item.path, movedFolderPath(item.path, folder));
    const file = files.files?.find((f) => f.id === item.id);
    if (!file) return 'That attachment no longer exists.';
    try {
      const moved = await files.move(file, folder);
      setToast(`Moved “${moved.name}” to ${folderLabel(moved.folder)}.`);
      return undefined;
    } catch (e) {
      return moveErrorText(e, item.name, folder);
    }
  }

  // Wikilinks: resolve against the tree; clicking a missing one creates it. The editor keeps
  // one LinkContext for its lifetime, so it reads the latest state through this ref.
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const fromPathRef = useRef('');
  fromPathRef.current = currentMeta?.path ?? '';
  const openTarget = (raw: string) => {
    const hit = resolveWikilink(raw, notesRef.current, fromPathRef.current);
    if (hit) openNote(hit.id);
    else if (canEdit) void createNoteAt(newNotePathFor(raw)).catch(alertError);
    else setToast('That note doesn’t exist, and this vault is read-only for you.');
  };
  const showTag = (t: string) => {
    setTagFilter(t);
    setPanes({ ...panes, left: true });
  };
  const actions = useRef({ openTarget, showTag });
  actions.current = { openTarget, showTag };
  const links = useMemo<LinkContext>(
    () => ({
      notes: () => notesRef.current,
      resolve: (raw) => resolveWikilink(raw, notesRef.current, fromPathRef.current),
      open: (raw) => actions.current.openTarget(raw),
      tag: (t) => actions.current.showTag(t),
    }),
    [],
  );
  const linksKey = useMemo(() => notes.map((n) => n.path).join('\n'), [notes]);

  // Global shortcuts: Ctrl/⌘-K switcher, Ctrl/⌘-S save now.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        // M6: Ctrl/⌘-Shift-F opens the palette in full-text mode.
        e.preventDefault();
        setDialog({ kind: 'switcher', mode: 'fulltext' });
      } else if (mod && e.altKey && e.code === 'KeyD') {
        // M9: Ctrl/⌘-Alt-D opens today's daily note (code, not key: Alt changes the key on Mac).
        e.preventDefault();
        void dailyRef.current();
      } else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setDialog((d) => (d?.kind === 'switcher' ? null : { kind: 'switcher' }));
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void ctl.current?.flush();
      }
    };
    addEventListener('keydown', onKey, { capture: true });
    return () => removeEventListener('keydown', onKey, { capture: true });
  }, []);

  // Close drawers when the viewport changes between phone and desktop widths.
  useEffect(() => {
    const mq = matchMedia(NARROW);
    const onChange = () =>
      setPanes(mq.matches ? { left: false, right: false } : { left: true, right: true });
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [setPanes]);

  const headings = useMemo(() => (noteId ? outline(text) : []), [text, noteId]);
  const path = currentMeta?.path;
  const title = currentMeta?.title ?? '';
  const close = () => setDialog(null);

  /** M9: keep the tree's publicToken in step after publish / unpublish. */
  const setPublicToken = (id: string, token: string | undefined) =>
    qc.setQueryData<Tree>(['tree', vaultId], (t) =>
      t
        ? {
            ...t,
            notes: t.notes.map((n) => {
              if (n.id !== id) return n;
              const { publicToken: _old, ...rest } = n;
              return token ? { ...rest, publicToken: token } : rest;
            }),
          }
        : t,
    );
  const publishedToken = currentMeta?.publicToken;

  // M10: a note created offline exists only here until the outbox sends it.
  const localOnly = needsServerFor(offline, noteId);
  /** Downloads take the editor's text as it is now (the local copy offline). */
  const currentText = () => ctl.current?.current()?.text ?? text;
  /** For downloads: the copy kept on this device (M11b), else a signed URL. */
  const signedUrl = async (fileId: string) => {
    const kept =
      engine && vaultId && files.held.has(fileId)
        ? await engine.localFile(vaultId, fileId).catch(() => undefined)
        : undefined;
    if (kept) {
      const url = URL.createObjectURL(kept);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return url;
    }
    return (await api.fileUrl(vaultId ?? '', fileId)).url;
  };
  const noteFolder = noteFolderOf(path);
  const noteActions = noteId
    ? [
        ...(canEdit
          ? [
              unlessBlocked({
                label: 'Move or rename…',
                onSelect: () => setDialog({ kind: 'move' }),
              }),
              unlessBlocked({
                label: 'Move to folder…',
                onSelect: () =>
                  path &&
                  setDialog({
                    kind: 'moveTo',
                    item: { kind: 'note', id: noteId, path, title },
                  }),
              }),
            ]
          : []),
        ...(canEdit
          ? [onlineOnly({ label: 'Attach file…', onSelect: files.attach }, localOnly)]
          : []),
        ...(canEdit || publishedToken
          ? [
              onlineOnly(
                {
                  label: publishedToken ? 'Published link…' : 'Publish to web…',
                  onSelect: () => setDialog({ kind: 'publish' }),
                },
                localOnly,
              ),
            ]
          : []),
        onlineOnly(
          {
            label: pins.includes(noteId) ? 'Unpin' : 'Pin to sidebar',
            onSelect: () => void togglePinned(noteId),
          },
          localOnly,
        ),
        shareAction(() => void shareCurrent().catch(alertError), localOnly),
        onlineOnly(
          { label: 'Version history', onSelect: () => setDialog({ kind: 'history' }) },
          localOnly,
        ),
        { separator: true as const },
        ...downloadItems({
          body: text,
          files: files.files,
          noteFolder,
          offline,
          held: files.held,
          onMarkdown: () => downloadMarkdown(title, currentText()),
          onZip: () =>
            void downloadZip(title, currentText(), files.files ?? [], noteFolder, signedUrl).catch(
              (e) => setToast(`Couldn’t download the note. ${errText(e)}`),
            ),
          onPdf: () =>
            void printNote(
              title,
              currentText(),
              files.files ?? [],
              noteFolder,
              signedUrl,
              newsreaderFont,
            ).catch((e) => setToast(`Couldn’t prepare the PDF. ${errText(e)}`)),
        }),
        ...(canEdit
          ? [
              { separator: true as const },
              unlessBlocked({
                label: 'Move to trash',
                danger: true,
                onSelect: () => void trashNote().catch(alertError),
              }),
            ]
          : []),
      ]
    : undefined;

  // ───── M13 interactions: palette actions, shortcuts, link previews (wiring only) ─────
  // The shell (trail columns) adds toggleRead, toggleFocus, openBeside, goToHeading,
  // closeColumn, switchVault and the previews' nextColumn / openBeside here.
  const keptPin = noteId ? files.pinFor?.(noteFolder) : undefined;
  const m13 = useWorkspaceInteractions({
    commands: {
      role: vault?.role,
      offline,
      noteId,
      title,
      pinned: !!noteId && pins.includes(noteId),
      published: !!publishedToken,
      blocked,
      keptOffline: keptPin?.state,
      theme: theme.mode,
      vaultCount: me.vaults.length,
      newNote: () => newNote(noteFolder),
      newFolder: () => setDialog({ kind: 'newFolder', parent: noteFolder }),
      daily: () => void dailyRef.current(),
      rename: () => setDialog({ kind: 'move' }),
      moveTo: () =>
        noteId &&
        path &&
        setDialog({ kind: 'moveTo', item: { kind: 'note', id: noteId, path, title } }),
      togglePin: () => noteId && void togglePinned(noteId),
      trash: () => void trashNote().catch(alertError),
      toggleKeptOffline: keptPin?.onToggle,
      publish: () => setDialog({ kind: 'publish' }),
      history: () => setDialog({ kind: 'history' }),
      searchText: () => setDialog({ kind: 'switcher', mode: 'fulltext' }),
      shareVault: () => setDialog({ kind: 'share' }),
      exportVault: () => setDialog({ kind: 'export' }),
      importVault: () => setDialog({ kind: 'import' }),
      setTheme: (mode) => {
        const next = { ...theme, mode };
        setThemeState(next);
        setTheme(next);
      },
      settings: () => setDialog({ kind: 'settings' }),
    },
    links: {
      resolve: (raw) => resolveWikilink(raw, notesRef.current, fromPathRef.current),
      loadBody: (id) =>
        loadPreviewBody(id, {
          readLocal:
            engine && vaultId
              ? async (i) => (await engine.readNote(vaultId, i))?.note.body
              : undefined,
          fetchRemote: vaultId ? async (i) => (await api.getNote(vaultId, i)).body : undefined,
          offline,
        }),
      follow: (raw) => actions.current.openTarget(raw),
    },
    editorExtensions: files.extensions,
  });
  // ───── end M13 interactions ─────

  const narrowDrawer = panes.left || panes.right;

  return (
    <div
      className={`workspace${panes.left ? ' left-open' : ''}${panes.right ? ' right-open' : ''}`}
    >
      <a className="skip-link" href="#main">
        Skip to note
      </a>
      <Header
        user={me.user}
        vaultName={vault?.name}
        path={path}
        status={noteId ? status : undefined}
        sync={syncStatus}
        movingFolder={!!folderMove.moving}
        onFailedFolders={
          failedFolders.length ? () => setDialog({ kind: 'failedFolders' }) : undefined
        }
        published={!!noteId && !!publishedToken}
        onPublished={() => setDialog({ kind: 'publish' })}
        leftOpen={panes.left}
        rightOpen={panes.right}
        noteActions={noteActions}
        onToggleLeft={() =>
          setPanes({ ...panes, left: !panes.left, ...(isNarrow() && { right: false }) })
        }
        onToggleRight={() =>
          setPanes({ ...panes, right: !panes.right, ...(isNarrow() && { left: false }) })
        }
        onSearch={() => setDialog({ kind: 'switcher' })}
        onRetrySave={() => void ctl.current?.flush()}
        onFolder={() => setPanes({ ...panes, left: true })}
        onSignOut={() => {
          // Refused writes are lost on sign-out too.
          const unsent = syncStatus.pending + (syncStatus.failed ?? 0);
          if (unsent > 0) setDialog({ kind: 'signOut', pending: unsent });
          else onSignOut();
        }}
        onSettings={() => setDialog({ kind: 'settings' })}
        onDeleteAccount={() => {
          void meQ.refetch(); // list the vaults the user owns right now, not 15 s ago
          setDialog({ kind: 'deleteAccount' });
        }}
      />

      {narrowDrawer && (
        <button
          type="button"
          className="scrim only-narrow"
          aria-label="Close panel"
          onClick={() => setPanes({ left: false, right: false })}
        />
      )}

      {panes.left && (
        <Sidebar
          vaults={me.vaults}
          vault={vault}
          tree={treeQ.data}
          treeError={treeQ.error}
          tags={tagsQ.data?.tags ?? []}
          tagFilter={tagFilter}
          currentNoteId={noteId}
          currentPath={path}
          canEdit={canEdit}
          offline={offline}
          onSwitchVault={(id) => navigate({ vaultId: id })}
          onNewVault={() => setDialog({ kind: 'newVault' })}
          onRenameVault={() => setDialog({ kind: 'renameVault' })}
          onShare={() => setDialog({ kind: 'share' })}
          onNewNote={newNote}
          onNewFolder={(parent) => setDialog({ kind: 'newFolder', parent })}
          onDeleteFolder={(p) => setDialog({ kind: 'deleteFolder', path: p })}
          onOpenNote={openNote}
          onTag={setTagFilter}
          onClose={() => setPanes({ ...panes, left: false })}
          pinned={pinnedNotes}
          recent={recentNotes}
          view={view}
          onDaily={() => void openDaily()}
          onExport={() => setDialog({ kind: 'export' })}
          onDownloadFolder={(folder) => setDialog({ kind: 'export', folder })}
          onOpenFile={(t) => {
            const f = files.files?.find((x) => x.id === t.id);
            if (f) void files.open(f, false);
          }}
          heldFiles={files.held}
          pinFor={files.pinFor}
          onMoveItem={(item) => setDialog({ kind: 'moveTo', item })}
          onRenameFolder={(p) => setDialog({ kind: 'renameFolder', path: p })}
          onDropItem={(item, folder) =>
            void moveItemTo(item, folder)
              .then((err) => err && setToast(err))
              .catch(alertError)
          }
          folderMoveBusy={!!folderMove.moving}
          onImport={canEdit ? () => setDialog({ kind: 'import' }) : undefined}
          onView={(v) => {
            if (!vaultId) return;
            navigate({ vaultId, view: v });
            if (isNarrow()) setPanes({ left: false, right: false });
          }}
        >
          <FilesSection
            files={files.files}
            error={files.filesError}
            canEdit={canEdit}
            offline={offline}
            held={files.held}
            onOpen={(f) => void files.open(f, false)}
            onDelete={trashFile}
            onMove={(file) =>
              setDialog({
                kind: 'moveTo',
                item: { kind: 'file', id: file.id, name: file.name, folder: file.folder ?? '' },
              })
            }
          />
        </Sidebar>
      )}

      <main id="main" className="center" tabIndex={-1}>
        {view === 'share' ? (
          <ShareTargetForm
            vaults={me.vaults}
            lastVaultId={(() => {
              try {
                return localStorage.getItem(LAST_VAULT_KEY) ?? undefined;
              } catch {
                return undefined;
              }
            })()}
            shared={shared}
            onCancel={() => navigate({}, { replace: true })}
            onSave={async (target, noteTitle, body) => {
              try {
                const note = await createUnique(target, `${INBOX}/${noteTitle}.md`, body);
                void qc.invalidateQueries({ queryKey: ['tree', target] });
                navigate({ vaultId: target, noteId: note.id }, { replace: true });
                return undefined;
              } catch (e) {
                return `Couldn’t save. ${errText(e)}`;
              }
            }}
          />
        ) : me.vaults.length === 0 ? (
          <EmptyState
            title="Create your first vault"
            text="A vault holds your notes and folders. You can share it with others later."
            action="New vault"
            onAction={() => setDialog({ kind: 'newVault' })}
          />
        ) : !vaultId ? null : view === 'trash' ? (
          <TrashView
            vaultId={vaultId}
            canEdit={canEdit}
            nameOf={nameOf}
            onRestoredNote={onMeta}
            onRestoredFile={onRestoredFile}
            notify={setToast}
          />
        ) : view === 'tasks' ? (
          <TasksView
            vaultId={vaultId}
            canEdit={canEdit}
            onMeta={onMeta}
            notify={setToast}
            onOpen={(id, line) => {
              setPendingLine({ noteId: id, line });
              openNote(id);
            }}
          />
        ) : noteId && engine ? (
          <NotePane
            initialLine={pendingLine?.noteId === noteId ? pendingLine.line : undefined}
            key={`${vaultId}/${noteId}`}
            vaultId={vaultId}
            noteId={noteId}
            readOnly={!canEdit}
            sync={engine}
            links={links}
            linksKey={linksKey}
            focusTitle={focusTitleFor === noteId}
            controller={ctl}
            onStatus={setStatus}
            onText={setText}
            onMeta={onMeta}
            onOpenNote={openNote}
            editorExtensions={m13.editorExtensions}
            onMissing={() => {
              if (trashingRef.current === noteId) return;
              setToast('That note no longer exists.');
              navigate({ vaultId }, { replace: true });
            }}
          />
        ) : treeQ.data && notes.length === 0 ? (
          canEdit ? (
            <EmptyState
              title="Create your first note"
              text="Write in Markdown. Link notes with [[double brackets]] and tag them with #tags."
              action="New note"
              onAction={() => newNote('')}
            />
          ) : (
            <EmptyState title="Nothing here yet" text="This vault has no notes yet." />
          )
        ) : treeQ.data ? (
          <EmptyState
            title={vault?.name ?? ''}
            text={`${notes.length} ${notes.length === 1 ? 'note' : 'notes'}. Pick one from the sidebar, or jump to any note by name.`}
            action="Go to note"
            onAction={() => setDialog({ kind: 'switcher' })}
            secondary={canEdit ? { label: 'New note', onAction: () => newNote('') } : undefined}
          />
        ) : null}
      </main>

      {panes.right && (
        <RightPanel
          hasNote={!!noteId}
          backlinks={backlinksQ.data?.notes}
          offline={offline}
          backlinksError={backlinksQ.error}
          headings={headings}
          onOpenNote={openNote}
          onHeading={(line) => {
            ctl.current?.goToLine(line);
            if (isNarrow()) setPanes({ left: false, right: false });
          }}
          onClose={() => setPanes({ ...panes, right: false })}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {typeof toast === 'string' ? toast : toast.text}
          {typeof toast !== 'string' && (
            <button type="button" className="toast-action" onClick={toast.action.run}>
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss"
            onClick={() => setToast(undefined)}
          >
            ×
          </button>
        </div>
      )}

      {dialog?.kind === 'switcher' && vaultId && (
        <QuickSwitcher
          key={dialog.mode ?? 'title'}
          vaultId={vaultId}
          mode={dialog.mode}
          offline={offline}
          mayLag={Date.now() - lastWriteAt.current < 30_000}
          notes={notes}
          recent={recentIds.vaultId === vaultId ? recentIds.ids : []}
          canCreate={canEdit}
          onOpen={openNote}
          onCreate={(q) => void createNoteAt(newNotePathFor(q)).catch(alertError)}
          templatesFolder={vault?.settings.templatesFolder}
          onTemplate={(template) => setDialog({ kind: 'fromTemplate', template })}
          commands={m13.commands}
          onClose={close}
        />
      )}
      {m13.overlay}
      {dialog?.kind === 'fromTemplate' && vaultId && (
        <PromptDialog
          title={`New note from “${dialog.template.title}”`}
          label="Note name"
          hint="Use “/” to put it in a folder, like Meetings/Kickoff."
          submitLabel="Create note"
          onClose={close}
          onSubmit={async (raw) => {
            const p = newNotePathFor(raw.replace(/^\/+|\/+$/g, ''));
            const tpl = await loadBody(vaultId, dialog.template.id);
            await createNoteAt(p, bodyFromTemplate(tpl, p, new Date()));
            close();
            return undefined;
          }}
        />
      )}
      {dialog?.kind === 'newVault' && (
        <PromptDialog
          title="New vault"
          label="Vault name"
          submitLabel="Create vault"
          onClose={close}
          onSubmit={async (name) => {
            const v = await api.createVault({ name });
            qc.setQueryData<Me>(['me'], (m) => (m ? { ...m, vaults: [...m.vaults, v] } : m));
            close();
            navigate({ vaultId: v.id });
            return undefined;
          }}
        />
      )}
      {dialog?.kind === 'renameVault' && vault && (
        <PromptDialog
          title="Rename vault"
          label="Vault name"
          initial={vault.name}
          submitLabel="Rename"
          onClose={close}
          onSubmit={async (name) => {
            const v = await api.renameVault(vault.id, { name });
            qc.setQueryData<Me>(['me'], (m) =>
              m ? { ...m, vaults: m.vaults.map((x) => (x.id === v.id ? v : x)) } : m,
            );
            close();
            return undefined;
          }}
        />
      )}
      {dialog?.kind === 'newFolder' && vaultId && (
        <PromptDialog
          title="New folder"
          label="Folder path"
          initial={dialog.parent ? `${dialog.parent}/` : ''}
          hint="Use “/” for nested folders, like Projects/2027."
          submitLabel="Create folder"
          onClose={close}
          onSubmit={async (raw) => {
            const p = raw.replace(/^\/+|\/+$/g, '');
            if (!p) return 'Enter a folder name.';
            if (treeQ.data?.folders.includes(p)) return `“${p}” already exists.`;
            // M11a: through the engine, so it works offline too.
            if (engine) await engine.createFolder(vaultId, p);
            else await api.createFolder(vaultId, { path: p });
            await qc.invalidateQueries({ queryKey: ['tree', vaultId] });
            close();
            return undefined;
          }}
        />
      )}
      {dialog?.kind === 'deleteFolder' && vaultId && (
        <ConfirmDialog
          title="Delete folder?"
          message={<p>The empty folder “{dialog.path}” will be removed.</p>}
          confirmLabel="Delete folder"
          danger
          onClose={close}
          onConfirm={async () => {
            try {
              if (engine) await engine.deleteFolder(vaultId, dialog.path);
              else await api.deleteFolder(vaultId, dialog.path);
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) {
                throw new Error(
                  'This folder isn’t empty any more. Move or delete its notes first.',
                );
              }
              throw e;
            }
            await qc.invalidateQueries({ queryKey: ['tree', vaultId] });
            close();
          }}
        />
      )}
      {dialog?.kind === 'moveTo' && (
        <MoveToFolderDialog
          item={dialog.item}
          folders={treeQ.data?.folders ?? []}
          notePaths={notes.map((n) => n.path)}
          onClose={close}
          onMove={async (folder) => {
            const err = await moveItemTo(dialog.item, folder);
            if (!err) close();
            return err;
          }}
        />
      )}
      {dialog?.kind === 'renameFolder' && (
        <PromptDialog
          title={`Rename “${nameOfItem({ kind: 'folder', path: dialog.path })}”`}
          label="Folder name"
          initial={basename(dialog.path)}
          submitLabel="Rename"
          onClose={close}
          onSubmit={async (name) => {
            const to = renameTarget(dialog.path, name);
            if (to === dialog.path) {
              close();
              return undefined;
            }
            const err = await folderMove.start(dialog.path, to);
            if (!err) close();
            return err;
          }}
        />
      )}
      {dialog?.kind === 'move' && path && (
        <PromptDialog
          title="Move or rename note"
          label="Path in the vault"
          initial={path.replace(/\.md$/, '')}
          hint="Change the folder part to move it, like Archive/2026/Plan."
          submitLabel="Move"
          onClose={close}
          onSubmit={async (raw) => {
            const p = `${raw.replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')}.md`;
            if (p === path) {
              close();
              return undefined;
            }
            const err = await ctl.current?.moveTo(p);
            if (!err) close();
            return err;
          }}
        />
      )}
      {dialog?.kind === 'delete' && dialog.changed && vaultId && noteId && (
        <ConfirmDialog
          title="This note changed since you opened it"
          message={
            <p>
              A newer version (v{dialog.changed.version}, saved{' '}
              {new Date(dialog.changed.updatedAt).toLocaleString()}) exists. Move “{title}” to the
              trash anyway? You can restore it from the trash for 30 days.
            </p>
          }
          confirmLabel="Move to trash anyway"
          danger
          onClose={close}
          onConfirm={() => trashNote({ changed: dialog.changed })}
        />
      )}
      {dialog?.kind === 'discardDelete' && vaultId && noteId && (
        <ConfirmDialog
          title="Delete this note?"
          message={<p>This note has changes that haven’t synced yet. Deleting it discards them.</p>}
          confirmLabel="Move to trash"
          danger
          onClose={close}
          onConfirm={() => trashNote({ confirmed: true })}
        />
      )}
      {dialog?.kind === 'deleteAccount' && <DeleteAccountDialog me={me} onClose={close} />}
      {dialog?.kind === 'failedFolders' && engine && (
        <FailedFoldersDialog
          items={failedFolders}
          onClose={close}
          onDiscard={async (f) => {
            await engine.discardFailed(f.vaultId, f.seq);
            const left = await engine.failedFolders();
            setFailedFolders(left);
            if (!left.length) close();
          }}
        />
      )}
      {dialog?.kind === 'signOut' && (
        <ConfirmDialog
          title="Sign out with changes not synced?"
          message={
            <p>
              {dialog.pending === 1 ? '1 change' : `${dialog.pending} changes`} made offline haven’t
              reached the server yet. Signing out removes this device’s copy of your notes, and
              those changes with it.
            </p>
          }
          confirmLabel="Sign out anyway"
          danger
          onClose={close}
          onConfirm={async () => onSignOut()}
        />
      )}
      {dialog?.kind === 'export' && vault && (
        <ExportDialog
          vaultId={vault.id}
          vaultName={vault.name}
          folder={dialog.folder}
          onClose={close}
        />
      )}
      {dialog?.kind === 'import' && vault && canEdit && (
        <ImportDialog
          vaultId={vault.id}
          vaultName={vault.name}
          onImported={() => {
            lastWriteAt.current = Date.now();
            for (const key of ['tree', 'files', 'tags', 'tasks', 'backlinks']) {
              void qc.invalidateQueries({ queryKey: [key, vault.id] });
            }
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === 'publish' && vaultId && noteId && (
        <PublishDialog
          title={title}
          url={publishedToken ? publicUrl(location.origin, publishedToken) : undefined}
          canEdit={canEdit}
          onPublish={async () => {
            const res = await api.publish(vaultId, noteId);
            setPublicToken(noteId, res.token);
          }}
          onUnpublish={async () => {
            await api.unpublish(vaultId, noteId);
            setPublicToken(noteId, undefined);
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === 'settings' && (
        <SettingsDialog
          prefs={theme}
          onTheme={(next) => {
            setThemeState(next);
            setTheme(next);
          }}
          vault={vault?.role === 'owner' ? vault : undefined}
          notes={notes}
          offline={offline}
          onSaveVault={async (settings) => {
            if (!vault) return 'No vault is open.';
            try {
              const v = await api.renameVault(vault.id, { settings });
              qc.setQueryData<Me>(['me'], (m) =>
                m ? { ...m, vaults: m.vaults.map((x) => (x.id === v.id ? v : x)) } : m,
              );
              return undefined;
            } catch (e) {
              return `Couldn’t save. ${errText(e)}`;
            }
          }}
          onClose={close}
        />
      )}

      {dialog?.kind === 'share' && vault && (
        <ShareDialog
          vault={vault}
          me={me.user}
          onClose={close}
          onLeft={async () => {
            close();
            // Refresh /api/me, but drop the vault we left: its GSI1 entry may lag behind.
            const fresh = await qc.fetchQuery({ queryKey: ['me'], queryFn: api.me });
            const { vaults, next } = nextVaultAfterLeaving(fresh.vaults, vault.id);
            qc.setQueryData<Me>(['me'], { ...fresh, vaults });
            navigate(next ? { vaultId: next } : {}, { replace: true });
            setToast(`You left “${vault.name}”.`);
          }}
        />
      )}
      {dialog?.kind === 'history' && vaultId && noteId && (
        <HistoryDrawer
          vaultId={vaultId}
          noteId={noteId}
          title={title}
          canRestore={canEdit}
          onRestore={async (v) => (ctl.current ? ctl.current.restore(v) : 'The note is not open.')}
          onClose={close}
        />
      )}
    </div>
  );
}

function EmptyState({
  title,
  text,
  action,
  onAction,
  secondary,
}: {
  title: string;
  text: string;
  action?: string;
  onAction?: () => void;
  secondary?: { label: string; onAction: () => void };
}) {
  return (
    <div className="empty">
      <h1>{title}</h1>
      <p>{text}</p>
      <div className="empty-actions">
        {action && onAction && (
          <button type="button" className="btn btn-primary" onClick={onAction}>
            {action}
          </button>
        )}
        {secondary && (
          <button type="button" className="btn" onClick={secondary.onAction}>
            {secondary.label}
          </button>
        )}
      </div>
    </div>
  );
}
