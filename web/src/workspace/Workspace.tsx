import printDisplayFont from '@fontsource-variable/fraunces/files/fraunces-latin-opsz-normal.woff2?url';
import printTextFont from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-opsz-normal.woff2?url';
import type { FileMeta, Me, Note, NoteMeta, Trail, Tree } from '@notes/core';
import {
  BRAND,
  parentFolder as dirname,
  emptyTrail,
  folderContents,
  isPromptPath,
  NEW_PROMPT_BODY,
  NEW_SKILL_BODY,
  NEW_SKILL_DESCRIPTION,
  PROMPTS_FOLDER,
  pathKey,
  roleAtLeast,
  SKILL_FILE,
  SKILLS_FOLDER,
  skillDirOf,
  skillFiles,
  skillFolderDir,
  skillName,
  skillNote,
  titleFromPath,
  trailActivate,
  trailClose,
  trailLayout,
  trailRemove,
  trailSwapId,
  trailSync,
} from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, PathTakenError } from '../api';
import type { AutosaveStatus } from '../autosave';
import { bodyFromTemplate, planDaily } from '../daily';
import {
  downloadItems,
  downloadMarkdown,
  downloadSkillZip,
  downloadZip,
  printNote,
} from '../download';
import type { LinkContext } from '../editor/livePreview';
import { folderLabel, moveErrorText, noteFolderOf } from '../files/fileList';
import { fileMenuItems } from '../files/fileMenu';
import { uploadFile } from '../files/upload';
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
import { usePwa } from '../pwa';
import { liveNotes, loadRecent, pushRecent, togglePin } from '../recent';
import type { VaultView, View } from '../route';
import type { PaletteMode } from '../search/fullText';
import {
  browserFileShareDeps,
  browserShareDeps,
  canShareFiles,
  LAST_VAULT_KEY,
  parseShareParams,
  shareFile,
  shareNote,
} from '../share';
import { dropSharedFiles, readSharedFiles } from '../sharedFiles';
import { membersKey, nextVaultAfterLeaving } from '../sharing/model';
import { ShareDialog } from '../sharing/ShareDialog';
import { loadTheme, setTheme, type ThemePrefs } from '../theme';
import { Icon } from '../ui/Icon';
import { Menu, type MenuItem } from '../ui/Menu';
import { ConfirmDialog, PromptDialog } from '../ui/Modal';
import { normalizeToast, pushToast, type Toast, type ToastItem, Toasts } from '../ui/Toasts';
import { mcpConfig, relativeTime } from './ConnectClaude';
import { DeleteAccountDialog } from './DeleteAccountDialog';
import { type FailedFolder, FailedFoldersDialog } from './FailedFoldersDialog';
import { folderDeleteSummary, restoreFolderContents, trashFolder } from './folderDelete';
import { HistoryDrawer } from './HistoryDrawer';
import { HomeView, homeConnection } from './HomeView';
import { InstallIosDialog } from './InstallIosDialog';
import { MoveToFolderDialog } from './MoveToFolderDialog';
import { type NoteController, NotePane } from './NotePane';
import { PromptLibraryView } from './PromptLibrary';
import { PromptPanel } from './PromptPanel';
import { PublishDialog, publicUrl } from './PublishDialog';
import { QuickSwitcher } from './QuickSwitcher';
import { SettingsDialog, type SettingsTab } from './SettingsDialog';
import { INBOX, ShareTargetForm } from './ShareTarget';
import { Sidebar, vaultMenuItems } from './Sidebar';
import { SkillLibraryView } from './SkillLibrary';
import { TasksView } from './TasksView';
import { ExportDialog, ImportDialog } from './TransferDialog';
import { TrashView } from './TrashView';
import { Backlinks } from './trail/Backlinks';
import { OutlineDialog } from './trail/OutlineDialog';
import { Rail } from './trail/Rail';
import { noteViewKey, ReadView } from './trail/ReadView';
import { SaveStatus } from './trail/Status';
import { TrailColumns } from './trail/TrailColumns';
import { type TrailCommands, TrailCommandsContext } from './trail/TrailCommands';
import { TrailStrip } from './trail/TrailStrip';
import {
  loadFolders,
  loadReadSet,
  loadTrail,
  localStore,
  type Placement,
  placeNote,
  saveFolders,
  saveTrail,
  sessionStore,
  toggleReadSet,
} from './trail/trailStore';
import { useFolderMove } from './useFolderMove';
import { loadPreviewBody } from './useLinkInteractions';
import { useRoute } from './useRoute';
import { useWorkspaceInteractions } from './useWorkspaceInteractions';

type Dialog =
  | { kind: 'newVault' }
  | { kind: 'renameVault' }
  | { kind: 'newFolder'; parent: string }
  | { kind: 'newSkill' }
  | { kind: 'deleteFolder'; path: string }
  | { kind: 'move' }
  /** M12 "Move to folder…" for a note, an attachment (M11b) or a folder. */
  | { kind: 'moveTo'; item: MoveItem }
  /** M12 "Rename folder…". */
  | { kind: 'renameFolder'; path: string }
  /** `changed`: the delete hit a 409 because someone saved the note since it was opened. */
  | { kind: 'delete'; id: string; changed?: Note }
  /** M11a: deleting a note whose text hasn't synced yet discards that text: ask first. */
  | { kind: 'discardDelete'; id: string }
  /** M13: "Rename…" from a note row's menu (any note, open or not). */
  | { kind: 'renameNote'; id: string }
  /** M13: "Go to heading" (was the right panel's outline). */
  | { kind: 'outline' }
  | { kind: 'history' }
  | { kind: 'switcher'; mode?: PaletteMode; beside?: boolean }
  | { kind: 'share' }
  | { kind: 'deleteAccount' }
  | { kind: 'settings'; tab?: SettingsTab }
  | { kind: 'installIos' }
  | { kind: 'fromTemplate'; template: NoteMeta }
  | { kind: 'publish' }
  /** M9 export of the vault, or (with `folder`) a folder download. */
  | { kind: 'export'; folder?: string }
  | { kind: 'import' }
  /** M10: signing out would discard changes not synced yet. */
  | { kind: 'signOut'; pending: number }
  /** M11a: folder changes the server refused, each with Discard (from the sync chip). */
  | { kind: 'failedFolders' };

/** The layout tier for the window's width, kept up to date on resize. */
function useLayout() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, []);
  return trailLayout(width);
}

const sameTrail = (a: Trail, b: Trail) =>
  a.active === b.active && a.win === b.win && a.ids.join('\n') === b.ids.join('\n');

const isMacPlatform = () =>
  typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform ?? '');

function local(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The last segment of a folder path. */
const VIEW_LABELS: Record<View, string> = {
  prompts: 'Prompts',
  skills: 'Skills',
  tasks: 'Tasks',
  trash: 'Trash',
  share: 'Share',
};

/** What the first library is called unless the user types another name. */
export const DEFAULT_LIBRARY_NAME = 'Assistant';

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
  /** This build's MCP server, if any: Home and Settings then offer to connect an AI client. */
  const mcp = mcpConfig(import.meta.env);
  /** Home asks for approval while a connection waits, and stops suggesting one once connected. */
  const connectionsQ = useQuery({
    queryKey: ['mcp-connections'],
    queryFn: () => api.mcpConnections(),
    enabled: !!mcp && !offline,
    select: (r) => homeConnection(r.connections),
    staleTime: 60_000,
    retry: 0,
  });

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

  // M13 trail: the columns of this vault, kept in sessionStorage. The URL names the active
  // note; back/forward and deep links go through trailSync.
  const [trailState, setTrailState] = useState<{ vaultId?: string; trail: Trail }>(() => ({
    vaultId,
    trail: vaultId ? trailSync(loadTrail(sessionStore(), vaultId), noteId) : { ...emptyTrail },
  }));
  const trail: Trail =
    trailState.vaultId === vaultId
      ? trailState.trail
      : vaultId && !view
        ? trailSync(loadTrail(sessionStore(), vaultId), noteId)
        : { ...emptyTrail };
  const trailRef = useRef(trail);
  trailRef.current = trail;
  /** The library's home (its dashboard) is on screen: no view and no note open. */
  const homeShown = !!vaultId && !view && trail.ids.length === 0;
  useEffect(() => {
    if (!vaultId || view) return;
    setTrailState((s) => {
      const base = s.vaultId === vaultId ? s.trail : loadTrail(sessionStore(), vaultId);
      const next = trailSync(base, noteId);
      return s.vaultId === vaultId && sameTrail(next, s.trail) ? s : { vaultId, trail: next };
    });
  }, [vaultId, noteId, view]);
  useEffect(() => {
    if (trailState.vaultId) saveTrail(sessionStore(), trailState.vaultId, trailState.trail);
  }, [trailState]);

  const layout = useLayout();
  const phone = layout === 'phone';
  /** Folder panel: remembered per device on a desktop; an overlay (drawer) below that. */
  const [foldersPref, setFoldersPref] = useState(() => loadFolders(localStore()));
  const [overlay, setOverlay] = useState(
    () => trailLayout(window.innerWidth) === 'tablet' && loadFolders(localStore()) && !noteId,
  );
  const foldersOpen = layout === 'desktop' ? foldersPref : overlay;
  // A new tier starts with the overlay closed.
  const [shownLayout, setShownLayout] = useState(layout);
  if (shownLayout !== layout) {
    setShownLayout(layout);
    setOverlay(false);
  }
  const setFolders = (open: boolean) => {
    if (layout === 'desktop') {
      setFoldersPref(open);
      saveFolders(localStore(), open);
    } else setOverlay(open);
  };
  const [focus, setFocus] = useState(false);
  const [readSet, setReadSet] = useState(() => loadReadSet(sessionStore()));
  const reading = !!noteId && readSet.has(noteId);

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

  /** Make `next` the trail and show its active note (the URL follows). */
  const applyTrail = useCallback(
    (next: Trail, opts: { replace?: boolean } = {}) => {
      if (!vaultId) return;
      trailRef.current = next;
      setTrailState({ vaultId, trail: next });
      const id = next.ids[next.active];
      navigate(id ? { vaultId, noteId: id } : { vaultId }, opts);
    },
    [vaultId, navigate],
  );
  const overlayRef = useRef(setOverlay);
  /**
   * Open a note. Without `how` it comes from outside a column (tree, palette, search, tasks,
   * daily note, new note): a fresh trail. `from`: a link in that column (`shift` replaces
   * it); `beside`: as the trail's last column.
   */
  const openNote = useCallback(
    (id: string, how: Placement = {}) => {
      if (!vaultId) return;
      applyTrail(placeNote(trailRef.current, id, how));
      if (trailLayout(window.innerWidth) !== 'desktop') overlayRef.current(false);
    },
    [vaultId, applyTrail],
  );
  const activateColumn = (index: number) =>
    applyTrail(trailActivate(trailRef.current, index), { replace: true });
  const closeColumn = (index = trailRef.current.active) => {
    const next = trailClose(trailRef.current, index);
    if (next.ids.length === 0) setFocus(false);
    applyTrail(next, { replace: true });
  };
  /** Phones: Back goes to the previous column, then from the first to the library's home. */
  const back = () => {
    const t = trailRef.current;
    if (t.active > 0) return activateColumn(t.active - 1);
    applyTrail({ ...emptyTrail }, { replace: true });
  };
  /** A note was trashed or went missing: it leaves the trail. */
  const dropFromTrail = (id: string, opts: { replace?: boolean } = {}) =>
    applyTrail(trailRemove(trailRef.current, id), opts);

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
      void qc.invalidateQueries({ queryKey: noteViewKey(vaultId, meta.id) });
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

  async function createNoteAt(path: string, body = '', focusTitle = false, how: Placement = {}) {
    if (!vaultId) return;
    const note = await createUnique(vaultId, path, body);
    onMeta(note);
    if (focusTitle) setFocusTitleFor(note.id);
    openNote(note.id, how);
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
  // Files that came with a share (POST /share, kept by the service worker).
  const [sharedFiles, setSharedFiles] = useState<File[]>();
  useEffect(() => {
    if (view !== 'share' || !shared.files) return;
    let live = true;
    readSharedFiles(shared.files)
      .then((f) => live && setSharedFiles(f))
      .catch(() => live && setSharedFiles([]));
    return () => {
      live = false;
    };
  }, [view, shared.files]);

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

  // A new note in Prompts/ starts from the prompt starter text.
  const newNote = (folder: string) => {
    const path = folder ? `${folder}/Untitled.md` : 'Untitled.md';
    const body = isPromptPath(path) ? NEW_PROMPT_BODY : '';
    void createNoteAt(path, body, true).catch((e) => alertError(e));
  };

  // M13: a stack of up to three toasts; errors stay until dismissed.
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  const setToast = useCallback((t: Toast) => {
    toastSeq.current += 1;
    const item = normalizeToast(t, toastSeq.current);
    setToasts((list) => pushToast(list, item));
  }, []);
  const dismissToast = useCallback(
    (id: number) => setToasts((list) => list.filter((t) => t.id !== id)),
    [],
  );
  const errorToast = (text: string) => setToast({ text, severity: 'error' });

  // The installed app (src/pwa.ts): "Install app" where the browser allows it (iPhone: how to
  // add it to the Home Screen), and a new version waits for the user to reload into it.
  const pwa = usePwa();
  const installApp =
    pwa.install === 'available'
      ? () => void pwa.promptInstall()
      : pwa.install === 'ios'
        ? () => setDialog({ kind: 'installIos' })
        : undefined;
  const { updateReady, applyUpdate } = pwa;
  useEffect(() => {
    if (!updateReady) return;
    setToast({
      text: `A new version of ${BRAND} is ready.`,
      sticky: true,
      action: {
        label: 'Reload',
        // Save what's typed first: the reload starts the new version from scratch.
        run: () =>
          void (ctl.current?.flush() ?? Promise.resolve()).finally(() => void applyUpdate()),
      },
    });
  }, [updateReady, applyUpdate, setToast]);
  const alertError = (e: unknown) => errorToast(`Something went wrong. ${errText(e)}`);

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
  /** A tree row carries less than the file list; act on the listed file. */
  const withFile = (t: { id: string }, fn: (f: FileMeta) => void) => {
    const f = files.files?.find((x) => x.id === t.id);
    if (f) fn(f);
  };
  /** Share an attachment through the system share sheet (Web Share API with files). */
  const shareAttachment = async (meta: FileMeta) => {
    let file: File;
    try {
      file = await files.asFile(meta);
    } catch (e) {
      errorToast(`Couldn’t share “${meta.name}”. ${errText(e)}`);
      return;
    }
    const share = async () => {
      const outcome = await shareFile(file, browserFileShareDeps());
      // Fetching a large file can outlast the tap; the browser then wants a new one.
      if (outcome === 'needs-tap')
        setToast({
          text: `“${meta.name}” is ready to share.`,
          sticky: true,
          action: { label: 'Share', run: () => void share() },
        });
      else if (outcome === 'unsupported') setToast('This browser can’t share files.');
      else if (outcome === 'failed') errorToast(`Couldn’t share “${meta.name}”.`);
    };
    await share();
  };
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
   * Move a note (default: the open one) to the trash, through the sync engine (M11a: queued offline). Its
   * version guards against trashing unseen changes; `changed` is "anyway" after that 409.
   * Unsent text would be discarded, so that asks first (`confirmed` once answered).
   */
  const trashingRef = useRef<string>(undefined);
  const trashNote = async (opts: { id?: string; changed?: Note; confirmed?: boolean } = {}) => {
    const id = opts.id ?? noteId;
    if (!vaultId || !id || !engine) return;
    const isOpen = id === noteId;
    const meta = notes.find((n) => n.id === id);
    let version = opts.changed?.version;
    if (version === undefined) {
      if (isOpen) {
        // Save pending edits first so our own autosave can't look like someone else's.
        await ctl.current?.flush();
        version = ctl.current?.current()?.version ?? meta?.version;
      } else version = meta?.version;
      if (version === undefined) return;
      if (!opts.confirmed && (await engine.hasUnsentText(vaultId, id))) {
        setDialog({ kind: 'discardDelete', id });
        return;
      }
    }
    // Our own delete emits `gone` before it resolves: not a note that went missing.
    trashingRef.current = id;
    let r: Awaited<ReturnType<typeof engine.trash>>;
    try {
      r = await engine.trash(vaultId, id, version);
    } finally {
      trashingRef.current = undefined;
    }
    if (r.kind === 'conflict') {
      setDialog({ kind: 'delete', id, changed: r.current });
      return;
    }
    if (isOpen) ctl.current?.discard();
    qc.setQueryData<Tree>(['tree', vaultId], (t) =>
      t ? { ...t, notes: t.notes.filter((n) => n.id !== id) } : t,
    );
    void qc.invalidateQueries({ queryKey: ['tags', vaultId] });
    void qc.invalidateQueries({ queryKey: ['trash', vaultId] });
    setDialog(null);
    dropFromTrail(id);
    undoTrashNote(id, meta?.title ?? 'the note');
  };

  /**
   * Delete a folder and what it holds: notes and attachments to the trash (Undo restores
   * them), then the folders. Notes changed meanwhile, or with edits not yet sent, stay.
   */
  /** A note's text for a download: the open editor's, the copy kept here, else the server's. */
  const noteBody = async (id: string): Promise<string> => {
    if (id === noteId) {
      const open = ctl.current?.current()?.text;
      if (open !== undefined) return open;
    }
    return loadPreviewBody(id, {
      readLocal:
        engine && vaultId ? async (i) => (await engine.readNote(vaultId, i))?.note.body : undefined,
      fetchRemote: vaultId ? async (i) => (await api.getNote(vaultId, i)).body : undefined,
      offline,
    });
  };

  const deleteFolderWithContents = async (path: string) => {
    if (!vaultId) return;
    const tree = qc.getQueryData<Tree>(['tree', vaultId]) ?? treeQ.data;
    const contents = folderContents(tree ?? { folders: [], notes: [] }, path);
    await ctl.current?.flush();
    let r: Awaited<ReturnType<typeof trashFolder>>;
    try {
      r = await trashFolder(contents, {
        trashNote: async (n) => {
          if (!engine) {
            await api.deleteNote(vaultId, n.id, n.version);
            return 'ok';
          }
          const isOpen = n.id === noteId;
          const version = isOpen ? (ctl.current?.current()?.version ?? n.version) : n.version;
          if (!isOpen && (await engine.hasUnsentText(vaultId, n.id))) return 'kept';
          trashingRef.current = n.id;
          try {
            if ((await engine.trash(vaultId, n.id, version)).kind === 'conflict') return 'kept';
          } finally {
            trashingRef.current = undefined;
          }
          if (isOpen) ctl.current?.discard();
          dropFromTrail(n.id);
          return 'ok';
        },
        trashFile: async (f) => {
          const meta = files.files?.find((x) => x.id === f.id);
          if (meta) await files.remove(meta);
        },
        deleteFolder: async (p) => {
          if (engine) await engine.deleteFolder(vaultId, p);
          else await api.deleteFolder(vaultId, p);
        },
      });
    } finally {
      for (const key of ['tree', 'tags', 'trash', 'files'])
        void qc.invalidateQueries({ queryKey: [key, vaultId] });
    }
    const name = path.split('/').pop() ?? path;
    if (r.kept.length) {
      errorToast(
        `Kept ${r.kept.length === 1 ? `“${r.kept[0]?.title}”` : `${r.kept.length} notes`} in “${name}”: changed meanwhile or not yet saved. The rest went to the trash.`,
      );
    }
    const trashed = r.notes.length + r.files.length;
    if (!trashed) {
      if (r.folderGone) setToast(`Deleted “${name}”.`);
      return;
    }
    setToast({
      text: `Moved “${name}” to the trash.`,
      action: {
        label: 'Undo',
        run: () =>
          void restoreFolderContents(r, contents.folders, {
            restoreNote: async (n) => void (await api.restoreTrashedNote(vaultId, n.id)),
            createFolder: async (p) => {
              if (engine) await engine.createFolder(vaultId, p);
              else await api.createFolder(vaultId, { path: p });
            },
            restoreFile: async (f) => onRestoredFile(await api.restoreTrashedFile(vaultId, f.id)),
          })
            .catch(alertError)
            .finally(() => {
              for (const key of ['tree', 'tags', 'trash', 'files'])
                void qc.invalidateQueries({ queryKey: [key, vaultId] });
            }),
      },
    });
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
        setToast('There’s no daily note for today, and this library is read-only for you.');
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

  // M10: a note created offline got its real id: follow it (M13: its column stays). Refusals and conflicts on notes
  // that aren't open are told here (the open one shows its own conflict).
  const routeRef = useRef({ vaultId, noteId });
  routeRef.current = { vaultId, noteId };
  useEffect(
    () =>
      engine?.onNote((e) => {
        const cur = routeRef.current;
        if (e.kind === 'created' && cur.vaultId === e.vaultId) {
          const swapped = trailSwapId(trailRef.current, e.tempId, e.note.id);
          if (swapped !== trailRef.current) {
            trailRef.current = swapped;
            setTrailState({ vaultId: e.vaultId, trail: swapped });
          }
          if (cur.noteId === e.tempId) {
            navigate({ vaultId: e.vaultId, noteId: e.note.id }, { replace: true });
          }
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
          setToast({ text: 'A folder change couldn’t sync.', severity: 'error' });
        } else if (e.kind === 'failed' && cur.noteId !== e.noteId) {
          setToast({
            text: 'Some offline changes couldn’t sync. Open the note to copy or discard them.',
            severity: 'error',
          });
        } else if (e.kind === 'conflict' && cur.noteId !== e.noteId) {
          setToast(
            `“${e.current.title}” changed on another device. Your offline edits are kept: open it to choose.`,
          );
        }
      }),
    [engine, navigate, setToast],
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
    const err = await moveNoteToPath(item.id, movedNotePath(item.path, folder));
    if (!err) setToast(`Moved “${item.title}” to ${folderLabel(folder)}.`);
    return err;
  }

  /** Move or rename any note to `target`: the open one through its editor (saves first). */
  async function moveNoteToPath(id: string, target: string): Promise<string | undefined> {
    if (!vaultId || !engine) return undefined;
    if (id === noteId && ctl.current) return ctl.current.moveTo(target);
    const meta = notes.find((n) => n.id === id);
    if (!meta) return 'That note no longer exists.';
    try {
      const r = await engine.move(vaultId, id, meta.version, target);
      if (r.kind === 'conflict') return 'This note was changed on another device. Try again.';
      if (r.kind === 'moved') onMeta(r.meta);
      return undefined;
    } catch (e) {
      if (e instanceof PathTakenError) {
        return `There’s already a note at “${target.replace(/\.md$/, '')}”.`;
      }
      return e instanceof Error ? e.message : String(e);
    }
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

  // Wikilinks: resolve against the tree; clicking a missing one creates it. M13: each column
  // has its own link context (links follow from that column; shift-click replaces it). An
  // editor keeps its context for its lifetime, so it reads the latest state through refs.
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const pathOf = (id: string | undefined) => notesRef.current.find((n) => n.id === id)?.path ?? '';
  const openTarget = (raw: string, from: number, opts: { shift?: boolean; beside?: boolean }) => {
    const fromId = trailRef.current.ids[from];
    const hit = resolveWikilink(raw, notesRef.current, pathOf(fromId));
    const how: Placement = from >= 0 ? { from, ...opts } : opts;
    if (hit) openNote(hit.id, how);
    else if (canEdit) void createNoteAt(newNotePathFor(raw), '', false, how).catch(alertError);
    else setToast('That note doesn’t exist, and this library is read-only for you.');
  };
  const showTag = (t: string) => {
    setTagFilter(t);
    setFolders(true);
  };
  const actions = useRef({ openTarget, showTag });
  actions.current = { openTarget, showTag };
  const linkCache = useRef(new Map<string, LinkContext>());
  /** The link context of the column showing note `id` (its index can change as columns close). */
  const linksFor = (id: string): LinkContext => {
    let ctx = linkCache.current.get(id);
    if (!ctx) {
      ctx = {
        notes: () => notesRef.current,
        resolve: (raw) =>
          resolveWikilink(
            raw,
            notesRef.current,
            notesRef.current.find((n) => n.id === id)?.path ?? '',
          ),
        open: (raw: string, opts: { shift?: boolean; beside?: boolean } = {}) =>
          actions.current.openTarget(raw, trailRef.current.ids.indexOf(id), opts),
        tag: (t) => actions.current.showTag(t),
        prompt: () => isPromptPath(notesRef.current.find((n) => n.id === id)?.path ?? ''),
      };
      linkCache.current.set(id, ctx);
    }
    return ctx;
  };
  const linksKey = useMemo(() => notes.map((n) => n.path).join('\n'), [notes]);

  // Global shortcuts: Ctrl/⌘-K switcher, Ctrl/⌘-S save now.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl/⌘-. (focus), -E (read) and -W (close column) belong to the command registry
      // (useCommandShortcuts); keys it handled are not handled again here.
      if (e.defaultPrevented) return;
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
    // Esc leaves focus mode, unless something else (a menu, a dialog) took it first.
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) {
        return;
      }
      keys.current.leaveFocus();
    };
    addEventListener('keydown', onKey, { capture: true });
    addEventListener('keydown', onEsc);
    return () => {
      removeEventListener('keydown', onKey, { capture: true });
      removeEventListener('keydown', onEsc);
    };
  }, []);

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
  /** A new prompt: beside the open one when it is a prompt, else at the top of Prompts/. */
  const newPrompt = () => newNote(isPromptPath(`${noteFolder}/x`) ? noteFolder : PROMPTS_FOLDER);
  /** A new skill: asks for its name, then Skills/<name>/SKILL.md from the starter text. */
  const newSkill = () => setDialog({ kind: 'newSkill' });
  /** "Download for Claude (.zip)" of the skill in folder `Skills/<dir>` (or of `dir`). */
  const downloadSkill = (dirOrFolder: string) => {
    const tree = treeQ.data;
    if (!vaultId || !tree) return;
    const key = pathKey(skillFolderDir(dirOrFolder) ?? dirOrFolder);
    const skill = tree.notes.find((n) => {
      const d = skillDirOf(n.path);
      return d !== undefined && pathKey(d) === key;
    });
    const dir = skill && skillDirOf(skill.path);
    if (!skill || !dir) {
      errorToast(`There is no ${SKILL_FILE} in that folder.`);
      return;
    }
    void downloadSkillZip({
      dir,
      skillId: skill.id,
      files: skillFiles(dir, tree),
      readNote: (id) => loadBody(vaultId, id),
      fileUrl: signedUrl,
    }).catch((e) => errorToast(`Couldn’t download the skill. ${errText(e)}`));
  };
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
            void printNote(title, currentText(), files.files ?? [], noteFolder, signedUrl, {
              text: printTextFont,
              display: printDisplayFont,
            }).catch((e) => setToast(`Couldn’t prepare the PDF. ${errText(e)}`)),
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

  const hasColumn = !view && trail.ids.length > 0 && !!noteId;
  const toggleFocus = () => {
    if (!trailRef.current.ids.length) return;
    setFocus((f) => !f);
  };
  const toggleRead = () => {
    const id = routeRef.current.noteId;
    if (!id) return;
    // Save what's typed before the editor remounts read-only (and back).
    void (ctl.current?.flush() ?? Promise.resolve()).finally(() =>
      setReadSet((set) => toggleReadSet(sessionStore(), set, id)),
    );
  };
  const goToHeading = (line: number) => {
    if (reading) toggleRead();
    ctl.current?.goToLine(line);
  };
  const keys = useRef({
    hasColumn: (): boolean => false,
    toggleFocus,
    toggleRead,
    closeColumn: () => {},
    leaveFocus: () => {},
  });
  keys.current = {
    hasColumn: () => hasColumn,
    toggleFocus,
    toggleRead,
    closeColumn: () => closeColumn(),
    leaveFocus: () => setFocus(false),
  };
  const commands: TrailCommands = {
    toggleFocus,
    focus,
    toggleRead,
    reading,
    openBeside: (id) => openNote(id, { beside: true }),
    closeColumn,
    headings,
    goToHeading,
    openOutline: () => setDialog({ kind: 'outline' }),
  };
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
      newPrompt,
      newSkill,
      skills: () => goView('skills'),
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
      shareNote: () => void shareCurrent().catch(alertError),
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
      installApp,
      toggleFocus,
      toggleRead,
      // "Open link beside…": pick a note; it opens as a new column after the trail.
      openBeside: noteId ? () => setDialog({ kind: 'switcher', beside: true }) : undefined,
      goToHeading: headings.length ? () => setDialog({ kind: 'outline' }) : undefined,
      closeColumn: hasColumn ? () => closeColumn() : undefined,
    },
    links: {
      resolve: (raw) =>
        resolveWikilink(
          raw,
          notesRef.current,
          pathOf(trailRef.current.ids[trailRef.current.active]),
        ),
      loadBody: (id) =>
        loadPreviewBody(id, {
          readLocal:
            engine && vaultId
              ? async (i) => (await engine.readNote(vaultId, i))?.note.body
              : undefined,
          fetchRemote: vaultId ? async (i) => (await api.getNote(vaultId, i)).body : undefined,
          offline,
        }),
      follow: (raw) => actions.current.openTarget(raw, trailRef.current.active, {}),
      nextColumn: () => (trailRef.current.ids.length ? trailRef.current.active + 2 : undefined),
      openBeside: (raw) => {
        const hit = resolveWikilink(
          raw,
          notesRef.current,
          pathOf(trailRef.current.ids[trailRef.current.active]),
        );
        if (hit) openNote(hit.id, { beside: true });
      },
    },
    editorExtensions: files.extensions,
  });
  // ───── end M13 interactions ─────

  /** M13: a tree row's full menu (rename, move, pin, delete). */
  const noteMenu = (n: NoteMeta): MenuItem[] => {
    const item: MoveItem = { kind: 'note', id: n.id, path: n.path, title: n.title };
    const pinned = pins.includes(n.id);
    return [
      ...(canEdit
        ? [
            { label: 'Rename…', onSelect: () => setDialog({ kind: 'renameNote', id: n.id }) },
            { label: 'Move to folder…', onSelect: () => setDialog({ kind: 'moveTo', item }) },
          ]
        : []),
      onlineOnly(
        { label: pinned ? 'Unpin' : 'Pin to sidebar', onSelect: () => void togglePinned(n.id) },
        needsServerFor(offline, n.id),
      ),
      { label: 'Open beside', onSelect: () => openNote(n.id, { beside: true }) },
      {
        label: 'Download (.md)',
        onSelect: () =>
          void noteBody(n.id)
            .then((body) => downloadMarkdown(n.title, body))
            .catch((e) => errorToast(`Couldn’t download “${n.title}”. ${errText(e)}`)),
      },
      ...(canEdit
        ? [
            { separator: true as const },
            {
              label: 'Move to trash',
              danger: true,
              onSelect: () => void trashNote({ id: n.id }).catch(alertError),
            },
          ]
        : []),
    ];
  };

  const info = (id: string) => {
    const m = notes.find((n) => n.id === id);
    const p = m?.path ?? '';
    return {
      title: m?.title ?? (id === noteId && title ? title : 'Untitled'),
      folder: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '',
    };
  };

  const sidebar = (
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
      onNewPrompt={newPrompt}
      onNewFolder={(parent) => setDialog({ kind: 'newFolder', parent })}
      onDeleteFolder={(p) => setDialog({ kind: 'deleteFolder', path: p })}
      onOpenNote={(id) => openNote(id)}
      onTag={setTagFilter}
      onClose={() => setFolders(false)}
      pinned={pinnedNotes}
      recent={recentNotes}
      view={view}
      atHome={homeShown}
      onHome={goHome}
      onNewSkill={newSkill}
      hideFeatureFolders
      onDaily={() => void openDaily()}
      onExport={() => setDialog({ kind: 'export' })}
      onDownloadFolder={(folder) => setDialog({ kind: 'export', folder })}
      onDownloadSkill={downloadSkill}
      onOpenFile={(t) => {
        const f = files.files?.find((x) => x.id === t.id);
        if (f) void files.open(f, false);
      }}
      fileMenu={(t) =>
        fileMenuItems(
          t,
          {
            canEdit,
            offline,
            held: files.held.has(t.id),
            canShare: canShareFiles(browserFileShareDeps()),
          },
          {
            open: (x) => withFile(x, (f) => void files.open(f, false)),
            download: (x) => withFile(x, (f) => void files.open(f, true)),
            share: (x) => withFile(x, (f) => void shareAttachment(f)),
            move: (x) =>
              setDialog({
                kind: 'moveTo',
                item: { kind: 'file', id: x.id, name: x.name, folder: x.folder },
              }),
            trash: (x) => withFile(x, (f) => void trashFile(f)),
          },
        )
      }
      heldFiles={files.held}
      pinFor={files.pinFor}
      onMoveItem={(item) => setDialog({ kind: 'moveTo', item })}
      onRenameFolder={(p) => setDialog({ kind: 'renameFolder', path: p })}
      onUploadTo={canEdit ? files.uploadTo : undefined}
      onDropFiles={canEdit ? (picked, folder) => void files.uploadFiles(picked, folder) : undefined}
      onDropItem={(item, folder) =>
        void moveItemTo(item, folder)
          .then((err) => err && errorToast(err))
          .catch(alertError)
      }
      folderMoveBusy={!!folderMove.moving}
      onImport={canEdit ? () => setDialog({ kind: 'import' }) : undefined}
      onView={(v) => goView(v)}
      noteMenu={noteMenu}
    ></Sidebar>
  );

  /** The library's dashboard: the open columns close (the logo, the Home row). */
  function goHome() {
    if (!vaultId) return;
    setFocus(false);
    if (view) navigate({ vaultId });
    else applyTrail({ ...emptyTrail });
    if (layout !== 'desktop') setOverlay(false);
  }

  function goView(v: VaultView) {
    if (!vaultId) return;
    setFocus(false);
    navigate({ vaultId, view: v });
    if (layout !== 'desktop') setOverlay(false);
  }

  const rail = (row: boolean) => (
    <Rail
      row={row}
      user={me.user}
      vault={vault}
      vaultItems={vaultMenuItems({
        vaults: me.vaults,
        vault,
        offline,
        onSwitchVault: (id) => navigate({ vaultId: id }),
        onShare: () => setDialog({ kind: 'share' }),
        onNewVault: () => setDialog({ kind: 'newVault' }),
        onRenameVault: () => setDialog({ kind: 'renameVault' }),
        onExport: () => setDialog({ kind: 'export' }),
        onImport: canEdit ? () => setDialog({ kind: 'import' }) : undefined,
        pinFor: files.pinFor,
      })}
      view={view}
      atHome={homeShown}
      onHome={goHome}
      foldersOpen={foldersOpen}
      sync={syncStatus}
      movingFolder={!!folderMove.moving}
      onFailedFolders={
        failedFolders.length ? () => setDialog({ kind: 'failedFolders' }) : undefined
      }
      onToggleFolders={() => setFolders(!foldersOpen)}
      onSearch={() => setDialog({ kind: 'switcher' })}
      onView={goView}
      onSettings={() => setDialog({ kind: 'settings' })}
      theme={theme}
      onTheme={(next) => {
        setThemeState(next);
        setTheme(next);
      }}
      onInstall={installApp}
      onSignOut={() => {
        // Refused writes are lost on sign-out too.
        const unsent = syncStatus.pending + (syncStatus.failed ?? 0);
        if (unsent > 0) setDialog({ kind: 'signOut', pending: unsent });
        else onSignOut();
      }}
      onDeleteAccount={() => {
        void meQ.refetch(); // list the vaults the user owns right now, not 15 s ago
        setDialog({ kind: 'deleteAccount' });
      }}
    />
  );

  const mod = isMacPlatform() ? '⌘' : 'Ctrl ';
  const activeTools = (
    <>
      <SaveStatus
        status={noteId ? status : undefined}
        online={syncStatus.online}
        onRetry={() => void ctl.current?.flush()}
      />
      {publishedToken && (
        <button
          type="button"
          className="published-badge"
          onClick={() => setDialog({ kind: 'publish' })}
          title="Anyone with the link can read this note"
        >
          <Icon name="globe" size={14} />
          <span>Published</span>
        </button>
      )}
      <button
        type="button"
        className="tool-btn"
        aria-pressed={reading}
        title={`Read (${mod}E)`}
        onClick={toggleRead}
      >
        <Icon name="book" size={15} />
        <span className="tool-label">Read</span>
      </button>
      <button
        type="button"
        className="tool-btn"
        aria-pressed={focus}
        title={`Focus (${mod}.)`}
        onClick={toggleFocus}
      >
        <Icon name="focus" size={15} />
        <span className="tool-label">Focus</span>
      </button>
      {noteActions && (
        <Menu
          label="Note actions"
          button={<Icon name="more" />}
          items={[
            ...noteActions,
            { separator: true },
            { label: 'Go to heading…', onSelect: () => setDialog({ kind: 'outline' }) },
            { label: 'Close column', onSelect: () => closeColumn() },
          ]}
          align="end"
        />
      )}
    </>
  );

  const renderBody = (index: number, id: string, active: boolean) => {
    if (!vaultId || !engine) return null;
    if (active && id === noteId) {
      return (
        <NotePane
          initialLine={pendingLine?.noteId === noteId ? pendingLine.line : undefined}
          key={`${vaultId}/${noteId}/${reading ? 'read' : 'edit'}`}
          vaultId={vaultId}
          noteId={noteId}
          readOnly={!canEdit || reading}
          sync={engine}
          links={linksFor(noteId)}
          linksKey={linksKey}
          focusTitle={focusTitleFor === noteId && !reading}
          controller={ctl}
          onStatus={setStatus}
          onText={setText}
          onMeta={onMeta}
          onOpenNote={(nid) => openNote(nid, { from: index })}
          editorExtensions={m13.editorExtensions}
          aboveEditor={
            currentMeta && isPromptPath(currentMeta.path) && currentMeta.id === noteId ? (
              <PromptPanel
                key={noteId}
                title={currentMeta.title}
                body={text}
                noteFolder={noteFolderOf(currentMeta.path)}
                files={files.files ?? []}
                asFile={files.asFile}
                notify={setToast}
              />
            ) : undefined
          }
          onMissing={() => {
            if (trashingRef.current === noteId) return;
            errorToast('That note no longer exists.');
            dropFromTrail(noteId, { replace: true });
          }}
        />
      );
    }
    return (
      <ReadView
        key={id}
        vaultId={vaultId}
        noteId={id}
        sync={engine}
        links={linksFor(id)}
        linksKey={linksKey}
        extensions={files.extensions}
      />
    );
  };

  const showFab = phone && canEdit && view === 'prompts' && !!vaultId;

  const library = vaultId ? (
    <PromptLibraryView
      vaultId={vaultId}
      vaultName={vault?.name ?? ''}
      notes={notes}
      engine={engine}
      pins={pins}
      recent={recentIds.vaultId === vaultId ? recentIds.ids : []}
      canEdit={canEdit}
      offline={offline}
      onOpen={(id) => openNote(id)}
      onNewPrompt={newPrompt}
      onGoToNote={() => setDialog({ kind: 'switcher' })}
      newButton={!phone}
    />
  ) : null;

  return (
    <TrailCommandsContext.Provider value={commands}>
      <div
        className={`workspace${foldersOpen ? ' folders-open' : ''}${focus && hasColumn ? ' focus' : ''}`}
        data-layout={layout}
      >
        <a className="skip-link" href="#main">
          Skip to note
        </a>
        {phone ? (
          <TrailStrip
            trail={view ? { ...emptyTrail } : trail}
            emptyLabel={view ? VIEW_LABELS[view] : 'Home'}
            title={(id) => info(id).title}
            menuOpen={foldersOpen}
            onMenu={() => setFolders(!foldersOpen)}
            onSearch={() => setDialog({ kind: 'switcher' })}
            onActivate={activateColumn}
            onBack={view || trail.ids.length === 0 ? undefined : back}
          />
        ) : (
          !(focus && hasColumn) && rail(false)
        )}

        {foldersOpen && !(focus && hasColumn) && (
          <>
            {layout !== 'desktop' && (
              <button
                type="button"
                className="scrim"
                aria-label="Close folders"
                onClick={() => setFolders(false)}
              />
            )}
            <div className={layout === 'desktop' ? 'folders' : 'folders folders-overlay'}>
              {sidebar}
              {phone && rail(true)}
            </div>
          </>
        )}

        <main id="main" className="stage" tabIndex={-1}>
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
              files={sharedFiles}
              onCancel={() => {
                if (shared.files) void dropSharedFiles(shared.files).catch(() => {});
                navigate({}, { replace: true });
              }}
              onSave={async (target, noteTitle, text, toAttach) => {
                try {
                  // Attachments first, into Inbox/ beside the note; the server may rename one
                  // ("photo (1).png"), so embed the names it gave.
                  const embeds: string[] = [];
                  for (const f of toAttach) {
                    const stored = await uploadFile(api, target, f, { folder: INBOX });
                    embeds.push(`![[${stored.name}]]`);
                  }
                  const body = [text.trim(), ...embeds].filter(Boolean).join('\n\n');
                  const note = await createUnique(
                    target,
                    `${INBOX}/${noteTitle}.md`,
                    body ? `${body}\n` : '',
                  );
                  if (shared.files) void dropSharedFiles(shared.files).catch(() => {});
                  void qc.invalidateQueries({ queryKey: ['files', target] });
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
              title="Create your first library"
              text="A library holds your notes and folders. You can share it with others later."
              action="New library"
              onAction={() => setDialog({ kind: 'newVault' })}
            />
          ) : !vaultId ? null : view === 'trash' ? (
            <div className="solo">
              <TrashView
                vaultId={vaultId}
                canEdit={canEdit}
                nameOf={nameOf}
                onRestoredNote={onMeta}
                onRestoredFile={onRestoredFile}
                notify={setToast}
              />
            </div>
          ) : view === 'prompts' ? (
            <div className="solo">{library}</div>
          ) : view === 'skills' ? (
            <div className="solo">
              {treeQ.data ? (
                <SkillLibraryView
                  vaultId={vaultId}
                  vaultName={vault?.name ?? ''}
                  tree={treeQ.data}
                  engine={engine}
                  canEdit={canEdit}
                  offline={offline}
                  onOpen={(id) => openNote(id)}
                  onNewSkill={newSkill}
                  onDownload={(r) => downloadSkill(r.dir)}
                />
              ) : null}
            </div>
          ) : view === 'tasks' ? (
            <div className="solo">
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
            </div>
          ) : trail.ids.length > 0 && engine ? (
            <TrailColumns
              trail={trail}
              layout={layout}
              focus={focus}
              info={info}
              onActivate={activateColumn}
              onClose={closeColumn}
              activeTools={activeTools}
              renderBody={renderBody}
              renderFoot={(index, id) => (
                <Backlinks
                  vaultId={vaultId}
                  noteId={id}
                  offline={offline}
                  onOpen={(bid) => openNote(bid, { from: index })}
                />
              )}
            />
          ) : treeQ.data ? (
            // The vault's home (no note open): its dashboard.
            <div className="solo">
              <HomeView
                vaultName={vault?.name ?? ''}
                notes={notes}
                pinned={pinnedNotes}
                recent={recentNotes}
                canEdit={canEdit}
                offline={offline}
                onConnect={mcp ? () => setDialog({ kind: 'settings', tab: 'connect' }) : undefined}
                connection={offline ? undefined : connectionsQ.data}
                ago={(iso) => relativeTime(iso)}
                onOpen={(id) => openNote(id)}
                onNewNote={() => newNote('')}
                onNewPrompt={newPrompt}
                onNewSkill={newSkill}
                onDaily={canEdit ? () => void openDaily() : undefined}
                onSearch={() => setDialog({ kind: 'switcher' })}
                onView={goView}
              />
            </div>
          ) : null}
        </main>

        {showFab && (
          <button type="button" className="fab" onClick={newPrompt}>
            <Icon name="plus" size={20} />
            <span>New prompt</span>
          </button>
        )}

        <Toasts items={toasts} onDismiss={dismissToast} />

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
            onOpen={(id) => openNote(id, dialog.beside ? { beside: true } : undefined)}
            onCreate={(q) => void createNoteAt(newNotePathFor(q)).catch(alertError)}
            templatesFolder={vault?.settings.templatesFolder}
            onTemplate={(template) => setDialog({ kind: 'fromTemplate', template })}
            commands={m13.commands}
            onClose={close}
          />
        )}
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
            title="New library"
            label="Library name"
            initial={me.vaults.length === 0 ? DEFAULT_LIBRARY_NAME : undefined}
            submitLabel="Create library"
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
            title="Rename library"
            label="Library name"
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
        {dialog?.kind === 'newSkill' && vaultId && (
          <PromptDialog
            title="New skill"
            label="Skill name"
            hint="Lowercase letters, digits and hyphens, like cover-letters: Claude knows the skill by it."
            submitLabel="Create skill"
            onClose={close}
            onSubmit={async (typed) => {
              const name = skillName(typed);
              if (!name) return 'Use letters or digits in the name.';
              const taken = (treeQ.data?.folders ?? []).some(
                (f) => pathKey(f) === pathKey(`${SKILLS_FOLDER}/${name}`),
              );
              if (taken) return `There is already a skill folder “${name}”.`;
              await createNoteAt(
                `${SKILLS_FOLDER}/${name}/${SKILL_FILE}`,
                skillNote(name, NEW_SKILL_DESCRIPTION, NEW_SKILL_BODY),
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
            message={
              <p>
                {folderDeleteSummary(
                  folderContents(treeQ.data ?? { folders: [], notes: [] }, dialog.path),
                )}
              </p>
            }
            confirmLabel="Delete folder"
            danger
            onClose={close}
            onConfirm={async () => {
              await deleteFolderWithContents(dialog.path);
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
            label="Path in the library"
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
        {dialog?.kind === 'delete' && dialog.changed && vaultId && (
          <ConfirmDialog
            title="This note changed since you opened it"
            message={
              <p>
                A newer version (v{dialog.changed.version}, saved{' '}
                {new Date(dialog.changed.updatedAt).toLocaleString()}) exists. Move “
                {notes.find((n) => n.id === dialog.id)?.title ?? title}” to the trash anyway? You
                can restore it from the trash for 30 days.
              </p>
            }
            confirmLabel="Move to trash anyway"
            danger
            onClose={close}
            onConfirm={() => trashNote({ id: dialog.id, changed: dialog.changed })}
          />
        )}
        {dialog?.kind === 'discardDelete' && vaultId && (
          <ConfirmDialog
            title="Delete this note?"
            message={
              <p>This note has changes that haven’t synced yet. Deleting it discards them.</p>
            }
            confirmLabel="Move to trash"
            danger
            onClose={close}
            onConfirm={() => trashNote({ id: dialog.id, confirmed: true })}
          />
        )}
        {dialog?.kind === 'renameNote' &&
          (() => {
            const target = notes.find((n) => n.id === dialog.id);
            if (!target) return null;
            const folder = dirname(target.path);
            return (
              <PromptDialog
                title={`Rename “${target.title}”`}
                label="Note name"
                initial={target.title}
                submitLabel="Rename"
                onClose={close}
                onSubmit={async (raw) => {
                  const name = raw.trim().replace(/\.md$/i, '');
                  if (!name) return 'Enter a name.';
                  if (name.includes('/')) {
                    return 'Names can’t contain “/”. Use Move to folder… to move the note.';
                  }
                  const to = folder ? `${folder}/${name}.md` : `${name}.md`;
                  if (to === target.path) {
                    close();
                    return undefined;
                  }
                  const err = await moveNoteToPath(target.id, to);
                  if (!err) close();
                  return err;
                }}
              />
            );
          })()}
        {dialog?.kind === 'outline' && (
          <OutlineDialog headings={headings} onGo={goToHeading} onClose={close} />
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
                {dialog.pending === 1 ? '1 change' : `${dialog.pending} changes`} made offline
                haven’t reached the server yet. Signing out removes this device’s copy of your
                notes, and those changes with it.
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
        {dialog?.kind === 'installIos' && <InstallIosDialog onClose={close} />}
        {dialog?.kind === 'settings' && (
          <SettingsDialog
            initialTab={dialog.tab}
            prefs={theme}
            onTheme={(next) => {
              setThemeState(next);
              setTheme(next);
            }}
            vault={vault?.role === 'owner' ? vault : undefined}
            notes={notes}
            offline={offline}
            onSaveVault={async (settings) => {
              if (!vault) return 'No library is open.';
              try {
                const v = await api.renameVault(vault.id, { settings });
                qc.setQueryData<Me>(['me'], (m) =>
                  m ? { ...m, vaults: m.vaults.map((x) => (x.id === v.id ? v : x)) } : m,
                );
                // Saved: the dialog closes and a toast says so.
                close();
                setToast({ text: `“${v.name}” settings saved.`, severity: 'success' });
                return undefined;
              } catch (e) {
                return `Couldn’t save. ${errText(e)}`;
              }
            }}
            onClose={() => {
              close();
              // Approvals and revokes happen in Settings; Home's prompt follows them.
              if (mcp) void qc.invalidateQueries({ queryKey: ['mcp-connections'] });
            }}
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
            onRestore={async (v) =>
              ctl.current ? ctl.current.restore(v) : 'The note is not open.'
            }
            onClose={close}
          />
        )}
        {m13.overlay}
      </div>
    </TrailCommandsContext.Provider>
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
