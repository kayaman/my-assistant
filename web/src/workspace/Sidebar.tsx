import {
  isPromptPath,
  type NoteMeta,
  PROMPTS_FOLDER,
  SKILLS_FOLDER,
  skillDirOf,
  skillFolderDir,
  type Tree,
  type TreeFile,
  type VaultSummary,
} from '@notes/core';
import { type ReactNode, useMemo, useState } from 'react';
import { formatBytes } from '../files/upload';
import { dropRule, type MoveItem } from '../folderMove';
import { t, useT } from '../i18n';
import type { PinState } from '../offline/attachments';
import { offlineHint, onlineOnly } from '../offline/ui';
import type { VaultView, View } from '../route';
import { SharedBadge } from '../sharing/SharedBadge';
import { buildTree, type TreeNode } from '../tree';
import { Icon } from '../ui/Icon';
import { Menu, type MenuItem } from '../ui/Menu';

type Props = {
  vaults: VaultSummary[];
  vault: VaultSummary | undefined;
  tree: Tree | undefined;
  treeError: unknown;
  tags: { tag: string; count: number }[];
  tagFilter: string | undefined;
  currentNoteId: string | undefined;
  currentPath: string | undefined;
  canEdit: boolean;
  /** M10: online-only actions are disabled (with a tooltip) while offline. */
  offline?: boolean;
  onSwitchVault: (id: string) => void;
  onNewVault: () => void;
  onRenameVault: () => void;
  /** M7: opens the Share dialog for the current vault. */
  onShare?: () => void;
  onNewNote: (folder: string) => void;
  /** The New menu's Prompt item; without it, a new note in Prompts/. */
  onNewPrompt?: () => void;
  /** The New menu's Skill item. */
  onNewSkill?: () => void;
  /** The Home row: the library's dashboard (no note, no view). */
  onHome?: () => void;
  /** The dashboard is on screen. */
  atHome?: boolean;
  onNewFolder: (parent: string) => void;
  onDeleteFolder: (path: string) => void;
  onOpenNote: (id: string) => void;
  onTag: (tag: string | undefined) => void;
  onClose: () => void;
  /** M9: pinned notes (server, per user) and recently opened ones (this device). */
  pinned?: NoteMeta[];
  recent?: NoteMeta[];
  /** The open vault-wide view, if any. */
  view?: View;
  onDaily?: () => void;
  onView?: (view: VaultView) => void;
  /** Vault menu: export (anyone), import (editors). */
  onExport?: () => void;
  onImport?: () => void;
  /** Folder menu: "Download folder (.zip)" (anyone in the vault; online only). */
  onDownloadFolder?: (path: string) => void;
  /** Folder menu of a skill (`Skills/<dir>` holding a SKILL.md): "Download for Claude (.zip)". */
  onDownloadSkill?: (path: string) => void;
  /** M11b: an attachment row in the tree was clicked (open or download it). */
  onOpenFile?: (file: TreeFile) => void;
  /** The actions menu of an attachment row (open, share, move, trash). */
  fileMenu?: (file: TreeFile) => MenuItem[];
  /** M11b: attachments kept on this device (offline, the others can't be opened). */
  heldFiles?: ReadonlySet<string>;
  /** M11b: "Keep attachments offline" for a folder ('' = the vault, in the vault menu). */
  pinFor?: (folder: string) => FolderPin;
  /** M12: "Move to folder…" on a note or folder row (editors). */
  onMoveItem?: (item: MoveItem) => void;
  /** M12: "Rename folder…" (editors). */
  onRenameFolder?: (path: string) => void;
  /** Folder menu: "Upload here…", and the folder row's upload button (editors; online only). */
  onUploadTo?: (folder: string) => void;
  /** Files dragged from the computer and dropped on a folder row (editors; online only). */
  onDropFiles?: (files: File[], folder: string) => void;
  /** M12: an item dragged onto a folder row, or onto the root drop zone (''). */
  onDropItem?: (item: MoveItem, folder: string) => void;
  /** M12: a folder move is running; other folder moves wait for it. */
  folderMoveBusy?: boolean;
  /** M13: a note row's full menu (rename, move, pin, delete). */
  noteMenu?: (note: NoteMeta) => MenuItem[];
  /**
   * Hide the top-level Prompts/ and Skills/ folders from the tree: they have their own views
   * (a tag filter still shows what matches inside them).
   */
  hideFeatureFolders?: boolean;
  /** Extra sections at the bottom of the scroll area (e.g. Attachments). */
  children?: ReactNode;
};

/** M11b: a folder's "Keep attachments offline" state, its size and its toggle. */
export type FolderPin = { state: PinState; size: number; onToggle: () => void };

/** The "Keep attachments offline" toggle of a folder's menu (or the vault menu). */
export function pinItem(pin: FolderPin, what: 'folder' | 'vault' = 'folder'): MenuItem {
  const label = what === 'vault' ? t('sidebar.pin.keepAll') : t('sidebar.pin.keep');
  const { state } = pin;
  if (state.pinned && state.via !== undefined) {
    return {
      label,
      checked: true,
      disabled: true,
      hint: state.via
        ? t('sidebar.pin.keptWith', { name: state.via })
        : t('sidebar.pin.keptWithLibrary'),
      onSelect: pin.onToggle,
    };
  }
  return {
    label,
    checked: state.pinned,
    hint: pin.size > 0 ? formatBytes(pin.size) : t('sidebar.pin.none'),
    onSelect: pin.onToggle,
  };
}

/** M12: the folder menu's structure actions (editors). `busy`: another folder move runs. */
export type FolderEdit = {
  onMove: (path: string) => void;
  onRename: (path: string) => void;
  onNewNote?: (path: string) => void;
  /** Pick files and upload them into the folder (online only). */
  onUpload?: (path: string) => void;
  /** Delete the folder; one that isn't empty goes to the trash with what it holds. */
  onDelete?: (path: string) => void;
  /** Nothing inside: deleting it needs no server (the sync engine queues it offline). */
  empty?: boolean;
  busy?: boolean;
};

/**
 * The tree's per-folder menu. `onSkillZip`: the folder is a skill (`Skills/<dir>` holding a
 * SKILL.md), downloaded for Claude.
 */
export function folderMenuItems(
  path: string,
  offline: boolean,
  onDownload?: (path: string) => void,
  pin?: FolderPin,
  edit?: FolderEdit,
  onSkillZip?: (path: string) => void,
): MenuItem[] {
  const waits = <T extends object>(item: T) =>
    edit?.busy && !offline
      ? { ...item, disabled: true as const, hint: t('sidebar.folder.moveBusy') }
      : item;
  const structure: MenuItem[] = edit
    ? [
        ...(edit.onNewNote
          ? [{ label: t('sidebar.folder.newNoteHere'), onSelect: () => edit.onNewNote?.(path) }]
          : []),
        ...(edit.onUpload
          ? [
              onlineOnly(
                { label: t('sidebar.folder.uploadHere'), onSelect: () => edit.onUpload?.(path) },
                offline,
              ),
            ]
          : []),
        waits(
          onlineOnly(
            { label: t('sidebar.folder.rename'), onSelect: () => edit.onRename(path) },
            offline,
          ),
        ),
        waits(
          onlineOnly(
            { label: t('sidebar.moveToFolder'), onSelect: () => edit.onMove(path) },
            offline,
          ),
        ),
      ]
    : [];
  const download: MenuItem[] = [
    ...(onDownload
      ? [
          onlineOnly(
            { label: t('sidebar.folder.download'), onSelect: () => onDownload(path) },
            offline,
          ),
        ]
      : []),
    ...(onSkillZip
      ? [
          onlineOnly(
            { label: t('sidebar.folder.downloadSkill'), onSelect: () => onSkillZip(path) },
            offline,
          ),
        ]
      : []),
  ];
  return [
    ...structure,
    ...(structure.length && download.length ? [{ separator: true as const }] : []),
    ...download,
    ...(pin ? [{ separator: true as const }, pinItem(pin)] : []),
    ...(edit?.onDelete
      ? [
          { separator: true as const },
          waits(
            onlineOnly(
              {
                label: t('sidebar.folder.delete'),
                danger: true,
                onSelect: () => edit.onDelete?.(path),
              },
              offline && !edit.empty,
            ),
          ),
        ]
      : []),
  ];
}

/**
 * M12 drag-and-drop in the tree. Notes move offline too; attachments and folders need the
 * server. A target takes the item unless it is where it already is, or (for a folder) the
 * folder itself or a folder inside it. Keyboard users have the menus.
 *
 * Files dragged in from the computer drop onto a folder row and upload into that folder
 * (editors, online). Never the root zone: files live in folders.
 */
type Dnd = {
  canDrag: (item: MoveItem) => boolean;
  start: (item: MoveItem, e: React.DragEvent) => void;
  end: () => void;
  /** Props for a drop target (a folder row, or the root zone with ''). */
  target: (folder: string) => {
    onDragOver: (e: React.DragEvent) => void;
    onDragLeave: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
  };
  over: string | undefined;
};

/** A drag that carries files from outside the page (the OS file manager, the desktop). */
export const isFileDrag = (e: React.DragEvent) =>
  !!e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes('Files');

function useDnd(props: {
  canEdit: boolean;
  offline: boolean;
  busy: boolean;
  onDrop?: (item: MoveItem, folder: string) => void;
  onDropFiles?: (files: File[], folder: string) => void;
}): Dnd & { dragging: MoveItem | undefined } {
  const [dragging, setDragging] = useState<MoveItem>();
  const [over, setOver] = useState<string>();
  const { onDrop, onDropFiles } = props;
  /** Whether `folder` takes files dragged in from the computer. */
  const takesFiles = (e: React.DragEvent, folder: string) =>
    !dragging && !!onDropFiles && props.canEdit && !props.offline && folder !== '' && isFileDrag(e);
  const canDrag = (item: MoveItem) =>
    !!onDrop &&
    props.canEdit &&
    (item.kind === 'note' || (!props.offline && !(item.kind === 'folder' && props.busy)));
  const end = () => {
    setDragging(undefined);
    setOver(undefined);
  };
  return {
    dragging,
    over,
    canDrag,
    start: (item, e) => {
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.kind === 'folder' ? item.path : '');
      }
      setDragging(item);
    },
    end,
    target: (folder) => ({
      onDragOver: (e) => {
        const files = takesFiles(e, folder);
        if (!files && (!dragging || dropRule(dragging, folder) !== 'ok')) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = files ? 'copy' : 'move';
        if (over !== folder) setOver(folder);
      },
      onDragLeave: (e) => {
        const to = e.relatedTarget as Node | null;
        if (to && e.currentTarget.contains(to)) return;
        if (over === folder) setOver(undefined);
      },
      onDrop: (e) => {
        if (takesFiles(e, folder)) {
          e.preventDefault();
          e.stopPropagation();
          end();
          const picked = Array.from(e.dataTransfer.files ?? []);
          if (picked.length) onDropFiles?.(picked, folder);
          return;
        }
        const item = dragging;
        end();
        if (!item || dropRule(item, folder) !== 'ok') return;
        e.preventDefault();
        e.stopPropagation();
        onDrop?.(item, folder);
      },
    }),
  };
}

const EXPANDED_KEY = 'notes.expanded';

function useExpanded(vaultId: string | undefined, currentPath: string | undefined) {
  const [manual, setManual] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '{}') as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const toggle = (path: string, open: boolean) => {
    const next = { ...manual, [`${vaultId}:${path}`]: open };
    setManual(next);
    localStorage.setItem(EXPANDED_KEY, JSON.stringify(next));
  };
  const isOpen = (path: string) => {
    const m = manual[`${vaultId}:${path}`];
    if (m !== undefined) return m;
    // Folders on the way to the open note start expanded.
    return !!currentPath?.startsWith(`${path}/`);
  };
  return { isOpen, toggle };
}

/** The vault menu (switch, share, new, rename, export, import, keep offline): sidebar and rail. */
export function vaultMenuItems(
  props: Pick<
    Props,
    | 'vaults'
    | 'vault'
    | 'offline'
    | 'onSwitchVault'
    | 'onShare'
    | 'onNewVault'
    | 'onRenameVault'
    | 'onExport'
    | 'onImport'
    | 'pinFor'
  >,
): MenuItem[] {
  const { vault } = props;
  const offline = !!props.offline;
  return [
    { heading: t('sidebar.library.switch') },
    ...props.vaults.map((v) => ({
      label: v.name,
      hint: v.role === 'owner' ? undefined : t(`sidebar.role.${v.role}`),
      current: v.id === vault?.id,
      onSelect: () => props.onSwitchVault(v.id),
    })),
    { separator: true },
    ...(vault && props.onShare
      ? [onlineOnly({ label: t('sidebar.library.share'), onSelect: props.onShare }, offline)]
      : []),
    onlineOnly({ label: t('sidebar.library.new'), onSelect: props.onNewVault }, offline),
    ...(vault?.role === 'owner'
      ? [
          onlineOnly(
            {
              label: t('sidebar.library.rename', { name: vault.name }),
              onSelect: props.onRenameVault,
            },
            offline,
          ),
        ]
      : []),
    ...(vault && (props.onExport || props.onImport) ? [{ separator: true as const }] : []),
    ...(vault && props.onExport
      ? [onlineOnly({ label: t('sidebar.library.export'), onSelect: props.onExport }, offline)]
      : []),
    ...(vault && props.onImport
      ? [onlineOnly({ label: t('sidebar.importZip'), onSelect: props.onImport }, offline)]
      : []),
    ...(vault && props.pinFor
      ? [{ separator: true as const }, pinItem(props.pinFor(''), 'vault')]
      : []),
  ];
}

/** A top-level Prompts/ or Skills/ folder: those have their own views. */
export function isFeatureFolder(n: TreeNode): boolean {
  if (n.kind !== 'folder') return false;
  const p = n.path.toLowerCase();
  return p === PROMPTS_FOLDER.toLowerCase() || p === SKILLS_FOLDER.toLowerCase();
}

/**
 * The sidebar's single New menu: what to create, and where. A note or folder goes in the
 * folder of the open note (`folder`; '' = the library root); a prompt and a skill go in their
 * own folders. Items whose handler is missing are left out.
 */
export function newMenuItems(o: {
  folder: string;
  offline: boolean;
  onNote: (folder: string) => void;
  onPrompt: () => void;
  onSkill?: () => void;
  onFolder: (parent: string) => void;
  onDaily?: () => void;
  onUpload?: (folder: string) => void;
}): MenuItem[] {
  return [
    {
      label: t('sidebar.new.note'),
      hint: o.folder ? t('sidebar.new.in', { folder: o.folder }) : undefined,
      onSelect: () => o.onNote(o.folder),
    },
    { label: t('sidebar.new.prompt'), onSelect: o.onPrompt },
    ...(o.onSkill ? [{ label: t('sidebar.new.skill'), onSelect: o.onSkill }] : []),
    ...(o.onDaily ? [{ label: t('sidebar.todaysNote'), onSelect: o.onDaily }] : []),
    { separator: true as const },
    { label: t('sidebar.new.folder'), onSelect: () => o.onFolder(o.folder) },
    ...(o.onUpload
      ? [
          onlineOnly(
            { label: t('sidebar.new.upload'), onSelect: () => o.onUpload?.(o.folder) },
            o.offline,
          ),
        ]
      : []),
  ];
}

export function Sidebar(props: Props) {
  const { tx } = useT();
  const { vault, tree, tagFilter } = props;
  const offline = !!props.offline;
  const offlineAttrs = offline ? { disabled: true, title: offlineHint() } : {};
  const hideFeatures = !!props.hideFeatureFolders && !tagFilter;
  const nodes = useMemo(() => {
    const all = tree ? buildTree(tree.folders, tree.notes, tagFilter, tree.files) : [];
    return hideFeatures ? all.filter((n) => !isFeatureFolder(n)) : all;
  }, [tree, tagFilter, hideFeatures]);
  const { isOpen, toggle } = useExpanded(vault?.id, props.currentPath);
  const dnd = useDnd({
    canEdit: props.canEdit,
    offline,
    busy: !!props.folderMoveBusy,
    onDrop: props.onDropItem,
    onDropFiles: props.onDropFiles,
  });
  const files: FileRowProps = {
    onOpen: props.onOpenFile,
    menu: props.fileMenu,
    held: props.heldFiles,
    offline,
    pinFor: props.pinFor,
    dnd,
  };
  const edit: TreeEdit | undefined =
    props.canEdit && props.onMoveItem && props.onRenameFolder
      ? {
          onMoveItem: props.onMoveItem,
          onRenameFolder: props.onRenameFolder,
          onUpload: props.onUploadTo,
          busy: !!props.folderMoveBusy,
        }
      : undefined;
  const [tagsOpen, setTagsOpen] = useState(true);
  const currentFolder = props.currentPath?.includes('/')
    ? props.currentPath.slice(0, props.currentPath.lastIndexOf('/'))
    : '';

  const vaultItems = vaultMenuItems(props);
  const [pinsOpen, setPinsOpen] = useState(true);
  // Recent starts closed: the tree is what the sidebar is for.
  const [recentOpen, setRecentOpen] = useState(false);

  return (
    <nav
      className="sidebar"
      aria-label={t('sidebar.label')}
      // A file dragged in but dropped off every folder row is ignored, not opened in this tab.
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
      }}
      onDrop={(e) => {
        if (isFileDrag(e)) e.preventDefault();
      }}
    >
      <div className="sidebar-head">
        <Menu
          label={t('sidebar.libraries')}
          buttonClassName="vault-switch"
          button={
            <>
              <span className="vault-name">{vault?.name ?? t('sidebar.noLibrary')}</span>
              {vault && <SharedBadge vault={vault} />}
              <Icon name="chevron" size={14} />
            </>
          }
          items={vaultItems}
        />
        <button
          type="button"
          className="icon-btn only-narrow"
          onClick={props.onClose}
          aria-label={t('sidebar.close')}
        >
          <Icon name="close" />
        </button>
      </div>

      {vault && props.canEdit && (
        <div className="sidebar-actions">
          <Menu
            label={t('sidebar.new')}
            buttonClassName="btn btn-primary sidebar-new"
            button={
              <>
                <Icon name="plus" /> {t('sidebar.new')}
              </>
            }
            items={newMenuItems({
              folder: currentFolder,
              offline,
              onNote: props.onNewNote,
              onPrompt: props.onNewPrompt ?? (() => props.onNewNote(PROMPTS_FOLDER)),
              onSkill: props.onNewSkill,
              onFolder: props.onNewFolder,
              onDaily: props.onDaily,
              onUpload: props.onUploadTo,
            })}
          />
        </div>
      )}

      {vault && (
        <ul className="sidebar-nav" aria-label={t('sidebar.views')}>
          {props.onHome && (
            <li>
              <button
                type="button"
                className="nav-row"
                aria-current={props.atHome ? 'page' : undefined}
                onClick={props.onHome}
              >
                <Icon name="home" /> {t('sidebar.home')}
              </button>
            </li>
          )}
          {props.onView && (
            <li>
              <button
                type="button"
                className="nav-row"
                aria-current={props.view === 'prompts' ? 'page' : undefined}
                onClick={() => props.onView?.('prompts')}
              >
                <Icon name="prompt" /> {t('sidebar.prompts')}
              </button>
            </li>
          )}
          {props.onView && (
            <li>
              <button
                type="button"
                className="nav-row"
                aria-current={props.view === 'skills' ? 'page' : undefined}
                onClick={() => props.onView?.('skills')}
              >
                <Icon name="skill" /> {t('sidebar.skills')}
              </button>
            </li>
          )}
          {props.onView && (
            <>
              <li>
                <button
                  type="button"
                  className="nav-row"
                  aria-current={props.view === 'tasks' ? 'page' : undefined}
                  {...offlineAttrs}
                  onClick={() => props.onView?.('tasks')}
                >
                  <Icon name="check" /> {t('sidebar.tasks')}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="nav-row"
                  aria-current={props.view === 'trash' ? 'page' : undefined}
                  {...offlineAttrs}
                  onClick={() => props.onView?.('trash')}
                >
                  <Icon name="trash" /> {t('sidebar.trash')}
                </button>
              </li>
            </>
          )}
        </ul>
      )}

      <div className="sidebar-scroll">
        {!tagFilter && props.pinned && props.pinned.length > 0 && (
          <NoteSection
            id="pins-h"
            title={t('sidebar.pinned')}
            notes={props.pinned}
            open={pinsOpen}
            onToggle={() => setPinsOpen((o) => !o)}
            currentNoteId={props.currentNoteId}
            onOpenNote={props.onOpenNote}
          />
        )}
        {!tagFilter && props.recent && props.recent.length > 0 && (
          <NoteSection
            id="recent-h"
            title={t('sidebar.recent')}
            notes={props.recent}
            open={recentOpen}
            onToggle={() => setRecentOpen((o) => !o)}
            currentNoteId={props.currentNoteId}
            onOpenNote={props.onOpenNote}
          />
        )}
        {tagFilter && (
          <div className="filter-chip" role="status">
            <span>{tx('sidebar.filter.showing', { tag: <strong>#{tagFilter}</strong> })}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('sidebar.filter.clear', { tag: tagFilter })}
              onClick={() => props.onTag(undefined)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {props.treeError ? (
          <p className="sidebar-note" role="alert">
            {t('sidebar.loadError', { error: String(props.treeError) })}
          </p>
        ) : !tree ? (
          <div className="tree-skeleton" aria-busy="true">
            <span className="sr-only">{t('sidebar.loadingNotes')}</span>
            <i />
            <i />
            <i />
          </div>
        ) : nodes.length === 0 && !tagFilter ? (
          <div className="sidebar-empty">
            <p>{t('sidebar.noNotesYet')}</p>
            {props.canEdit && (
              <button type="button" className="btn" onClick={() => props.onNewNote('')}>
                <Icon name="notePlus" /> {t('sidebar.newNote')}
              </button>
            )}
          </div>
        ) : (
          <>
            {hideFeatures && <h2 className="sidebar-section-title">{t('sidebar.notes')}</h2>}
            <ul className="tree" aria-label={t('sidebar.tree')}>
              {nodes.map((n) => (
                <TreeItem
                  key={n.path}
                  node={n}
                  depth={0}
                  isOpen={(p) => !!tagFilter || isOpen(p)}
                  toggle={toggle}
                  currentNoteId={props.currentNoteId}
                  canEdit={props.canEdit}
                  offline={offline}
                  onOpenNote={props.onOpenNote}
                  onNewNote={props.onNewNote}
                  onDeleteFolder={props.onDeleteFolder}
                  onDownloadFolder={props.onDownloadFolder}
                  onDownloadSkill={props.onDownloadSkill}
                  files={files}
                  edit={edit}
                  noteMenu={props.noteMenu}
                />
              ))}
            </ul>
          </>
        )}
        {dnd.dragging && dropRule(dnd.dragging, '') === 'ok' && (
          // Pointer-only, like the drag itself: "Move to folder…" is the keyboard path.
          <div
            className={dnd.over === '' ? 'tree-root-drop over' : 'tree-root-drop'}
            aria-hidden="true"
            {...dnd.target('')}
          >
            {t('sidebar.rootDrop')}
          </div>
        )}

        {props.tags.length > 0 && (
          <section className="tags" aria-labelledby="tags-h">
            <h2 id="tags-h">
              <button
                type="button"
                className="section-toggle"
                aria-expanded={tagsOpen}
                onClick={() => setTagsOpen((o) => !o)}
              >
                <Icon name="chevron" size={12} /> {t('sidebar.tags')}
              </button>
            </h2>
            {tagsOpen && (
              <ul className="tag-list">
                {props.tags.map(({ tag, count }) => (
                  <li key={tag}>
                    <button
                      type="button"
                      className={tag === tagFilter ? 'tag active' : 'tag'}
                      aria-pressed={tag === tagFilter}
                      onClick={() => props.onTag(tag === tagFilter ? undefined : tag)}
                    >
                      #{tag} <small>{count}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {props.children}
      </div>
    </nav>
  );
}

function NoteSection({
  id,
  title,
  notes,
  open,
  onToggle,
  currentNoteId,
  onOpenNote,
}: {
  id: string;
  title: string;
  notes: NoteMeta[];
  open: boolean;
  onToggle: () => void;
  currentNoteId: string | undefined;
  onOpenNote: (id: string) => void;
}) {
  return (
    <section className="note-section" aria-labelledby={id}>
      <h2 id={id}>
        <button type="button" className="section-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name="chevron" size={12} /> {title}
        </button>
      </h2>
      {open && (
        <ul className="tree">
          {notes.map((n) => {
            const current = n.id === currentNoteId;
            const folder = n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '';
            return (
              <li key={n.id} className="tree-row-li">
                <a
                  href={`#${n.id}`}
                  className={noteRowClass(n.path, current)}
                  style={{ '--depth': 0 } as React.CSSProperties}
                  aria-current={current ? 'page' : undefined}
                  title={n.path.replace(/\.md$/, '')}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpenNote(n.id);
                  }}
                >
                  {isPromptPath(n.path) && <Icon name="prompt" size={14} />}
                  <span className="tree-label">{n.title}</span>
                  {folder && <small className="tree-folder">{folder}</small>}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function TreeItem({
  node,
  depth,
  isOpen,
  toggle,
  currentNoteId,
  canEdit,
  offline,
  onOpenNote,
  onNewNote,
  onDeleteFolder,
  onDownloadFolder,
  onDownloadSkill,
  files,
  edit,
  noteMenu,
}: {
  node: TreeNode;
  depth: number;
  isOpen: (path: string) => boolean;
  toggle: (path: string, open: boolean) => void;
  currentNoteId: string | undefined;
  canEdit: boolean;
  offline: boolean;
  onOpenNote: (id: string) => void;
  onNewNote: (folder: string) => void;
  onDeleteFolder: (path: string) => void;
  onDownloadFolder?: (path: string) => void;
  onDownloadSkill?: (path: string) => void;
  files: FileRowProps;
  edit?: TreeEdit;
  noteMenu?: (note: NoteMeta) => MenuItem[];
}) {
  const indent = { '--depth': depth } as React.CSSProperties;
  const { dnd } = files;
  if (node.kind === 'file') return <FileRow file={node.file} indent={indent} {...files} />;
  if (node.kind === 'note') {
    const current = node.note.id === currentNoteId;
    const item: MoveItem = {
      kind: 'note',
      id: node.note.id,
      path: node.note.path,
      title: node.note.title,
    };
    const draggable = dnd.canDrag(item);
    return (
      <li className="tree-row-li">
        <a
          href={`#${node.note.id}`}
          className={noteRowClass(node.note.path, current)}
          style={indent}
          aria-current={current ? 'page' : undefined}
          draggable={draggable}
          onDragStart={draggable ? (e) => dnd.start(item, e) : undefined}
          onDragEnd={dnd.end}
          onClick={(e) => {
            e.preventDefault();
            onOpenNote(node.note.id);
          }}
        >
          {isPromptPath(node.note.path) && <Icon name="prompt" size={14} />}
          <span className="tree-label">{node.name}</span>
        </a>
        {noteMenu ? (
          <span className="row-more note-actions">
            <Menu
              label={t('sidebar.noteActions', { name: node.name })}
              button={<Icon name="more" size={14} />}
              items={noteMenu(node.note)}
              align="end"
            />
          </span>
        ) : (
          edit && (
            <span className="row-more note-actions">
              <Menu
                label={t('sidebar.noteActions', { name: node.name })}
                button={<Icon name="more" size={14} />}
                items={[
                  { label: t('sidebar.moveToFolder'), onSelect: () => edit.onMoveItem(item) },
                ]}
                align="end"
              />
            </span>
          )
        )}
      </li>
    );
  }
  const open = isOpen(node.path);
  const folderItem: MoveItem = { kind: 'folder', path: node.path };
  const draggable = dnd.canDrag(folderItem);
  const isSkill =
    skillFolderDir(node.path) !== undefined &&
    node.children.some((c) => c.kind === 'note' && skillDirOf(c.note.path) !== undefined);
  const menuItems = folderMenuItems(
    node.path,
    offline,
    onDownloadFolder,
    files.pinFor?.(node.path),
    edit && {
      onMove: () => edit.onMoveItem(folderItem),
      onRename: edit.onRenameFolder,
      onNewNote,
      onUpload: edit.onUpload,
      onDelete: onDeleteFolder,
      empty: node.children.length === 0,
      busy: edit.busy,
    },
    isSkill ? onDownloadSkill : undefined,
  );
  return (
    <li className="tree-row-li">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer drag-and-drop only; the folder menu is the keyboard path */}
      <div
        className={dnd.over === node.path ? 'tree-row folder drop-target' : 'tree-row folder'}
        style={indent}
        draggable={draggable}
        onDragStart={draggable ? (e) => dnd.start(folderItem, e) : undefined}
        onDragEnd={dnd.end}
        {...dnd.target(node.path)}
      >
        <button
          type="button"
          className="tree-toggle"
          aria-expanded={open}
          onClick={() => toggle(node.path, !open)}
          aria-label={t('sidebar.folderToggle', { name: node.name })}
        >
          <Icon name="chevron" size={12} />
          <span className="tree-label" aria-hidden="true">
            {node.name}
          </span>
        </button>
        {canEdit && (
          <span className="row-actions">
            {edit?.onUpload && (
              <button
                type="button"
                className="icon-btn"
                aria-label={t('sidebar.uploadTo', { name: node.name })}
                title={offline ? offlineHint() : t('sidebar.uploadHereTitle')}
                disabled={offline}
                onClick={() => edit.onUpload?.(node.path)}
              >
                <Icon name="upload" size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label={t('sidebar.newNoteIn', { name: node.name })}
              title={t('sidebar.folder.newNoteHere')}
              onClick={() => onNewNote(node.path)}
            >
              <Icon name="plus" size={14} />
            </button>
          </span>
        )}
        {menuItems.length > 0 && (
          <span className="row-more">
            <Menu
              label={t('sidebar.folderActions', { name: node.name })}
              button={<Icon name="more" size={14} />}
              items={menuItems}
              align="end"
            />
          </span>
        )}
      </div>
      {open && node.children.length > 0 && (
        <ul>
          {node.children.map((c) => (
            <TreeItem
              key={c.path}
              node={c}
              depth={depth + 1}
              isOpen={isOpen}
              toggle={toggle}
              currentNoteId={currentNoteId}
              canEdit={canEdit}
              offline={offline}
              onOpenNote={onOpenNote}
              onNewNote={onNewNote}
              onDeleteFolder={onDeleteFolder}
              onDownloadFolder={onDownloadFolder}
              onDownloadSkill={onDownloadSkill}
              files={files}
              edit={edit}
              noteMenu={noteMenu}
            />
          ))}
        </ul>
      )}
      {open && node.children.length === 0 && (
        <p className="tree-empty" style={{ '--depth': depth + 1 } as React.CSSProperties}>
          <span>{t('sidebar.emptyFolder')}</span>
          {canEdit && (
            <button type="button" className="link-btn" onClick={() => onNewNote(node.path)}>
              {t('sidebar.folder.newNoteHere')}
            </button>
          )}
          {edit?.onUpload && (
            <button
              type="button"
              className="link-btn"
              disabled={offline}
              title={offline ? offlineHint() : undefined}
              onClick={() => edit.onUpload?.(node.path)}
            >
              {t('sidebar.uploadFiles')}
            </button>
          )}
        </p>
      )}
    </li>
  );
}

type FileRowProps = {
  onOpen?: (file: TreeFile) => void;
  menu?: (file: TreeFile) => MenuItem[];
  held?: ReadonlySet<string>;
  offline: boolean;
  pinFor?: (folder: string) => FolderPin;
  dnd: Dnd;
};

/** M12: the tree's move actions for editors. */
type TreeEdit = {
  onMoveItem: (item: MoveItem) => void;
  onRenameFolder: (path: string) => void;
  onUpload?: (path: string) => void;
  busy: boolean;
};

/** M11b: an attachment in the tree. Offline, only the ones kept on this device open. */
function FileRow({
  file,
  indent,
  onOpen,
  menu,
  held,
  offline,
  dnd,
}: FileRowProps & { file: TreeFile; indent: React.CSSProperties }) {
  const unavailable = offline && !held?.has(file.id);
  const item: MoveItem = { kind: 'file', id: file.id, name: file.name, folder: file.folder };
  const draggable = dnd.canDrag(item);
  return (
    <li
      className="tree-row-li"
      draggable={draggable}
      onDragStart={draggable ? (e) => dnd.start(item, e) : undefined}
      onDragEnd={dnd.end}
    >
      <button
        type="button"
        className={held?.has(file.id) ? 'tree-row file kept' : 'tree-row file'}
        style={indent}
        aria-label={t('sidebar.file.label', { name: file.name })}
        disabled={unavailable || !onOpen}
        title={
          unavailable
            ? offlineHint()
            : t(held?.has(file.id) ? 'sidebar.file.titleKept' : 'sidebar.file.title', {
                name: file.name,
                size: formatBytes(file.size),
              })
        }
        onClick={() => onOpen?.(file)}
      >
        <Icon name="paperclip" size={13} />
        <span className="tree-label">{file.name}</span>
      </button>
      {menu && (
        <span className="row-more note-actions">
          <Menu
            label={t('sidebar.fileActions', { name: file.name })}
            button={<Icon name="more" size={14} />}
            items={menu(file)}
            align="end"
          />
        </span>
      )}
    </li>
  );
}

/** A note row's classes: a saved prompt carries the prompt mark. */
function noteRowClass(path: string, current: boolean): string {
  return `tree-row note${isPromptPath(path) ? ' prompt' : ''}${current ? ' current' : ''}`;
}
