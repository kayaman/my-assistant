import type { NoteMeta, Tree, TreeFile, VaultSummary } from '@notes/core';
import { type ReactNode, useMemo, useState } from 'react';
import { formatBytes } from '../files/upload';
import type { PinState } from '../offline/attachments';
import { OFFLINE_HINT, onlineOnly } from '../offline/ui';
import type { View } from '../route';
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
  onView?: (view: 'tasks' | 'trash') => void;
  /** Vault menu: export (anyone), import (editors). */
  onExport?: () => void;
  onImport?: () => void;
  /** Folder menu: "Download folder (.zip)" (anyone in the vault; online only). */
  onDownloadFolder?: (path: string) => void;
  /** M11b: an attachment row in the tree was clicked (open or download it). */
  onOpenFile?: (file: TreeFile) => void;
  /** M11b: attachments kept on this device (offline, the others can't be opened). */
  heldFiles?: ReadonlySet<string>;
  /** M11b: "Keep attachments offline" for a folder ('' = the vault, in the vault menu). */
  pinFor?: (folder: string) => FolderPin;
  /** Extra sections at the bottom of the scroll area (e.g. Attachments). */
  children?: ReactNode;
};

/** M11b: a folder's "Keep attachments offline" state, its size and its toggle. */
export type FolderPin = { state: PinState; size: number; onToggle: () => void };

/** The "Keep attachments offline" toggle of a folder's menu (or the vault menu). */
export function pinItem(pin: FolderPin, what: 'folder' | 'vault' = 'folder'): MenuItem {
  const label = what === 'vault' ? 'Keep all attachments offline' : 'Keep attachments offline';
  const { state } = pin;
  if (state.pinned && state.via !== undefined) {
    return {
      label,
      checked: true,
      disabled: true,
      hint: state.via ? `Kept with “${state.via}”` : 'Kept with the whole vault',
      onSelect: pin.onToggle,
    };
  }
  return {
    label,
    checked: state.pinned,
    hint: pin.size > 0 ? formatBytes(pin.size) : 'No attachments yet',
    onSelect: pin.onToggle,
  };
}

/** The tree's per-folder menu. */
export function folderMenuItems(
  path: string,
  offline: boolean,
  onDownload: (path: string) => void,
  pin?: FolderPin,
): MenuItem[] {
  return [
    onlineOnly({ label: 'Download folder (.zip)', onSelect: () => onDownload(path) }, offline),
    ...(pin ? [{ separator: true as const }, pinItem(pin)] : []),
  ];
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

export function Sidebar(props: Props) {
  const { vault, tree, tagFilter } = props;
  const offline = !!props.offline;
  const offlineAttrs = offline ? { disabled: true, title: OFFLINE_HINT } : {};
  const nodes = useMemo(
    () => (tree ? buildTree(tree.folders, tree.notes, tagFilter, tree.files) : []),
    [tree, tagFilter],
  );
  const { isOpen, toggle } = useExpanded(vault?.id, props.currentPath);
  const files: FileRowProps = {
    onOpen: props.onOpenFile,
    held: props.heldFiles,
    offline,
    pinFor: props.pinFor,
  };
  const [tagsOpen, setTagsOpen] = useState(true);
  const currentFolder = props.currentPath?.includes('/')
    ? props.currentPath.slice(0, props.currentPath.lastIndexOf('/'))
    : '';

  const vaultItems: MenuItem[] = [
    { heading: 'Switch vault' },
    ...props.vaults.map((v) => ({
      label: v.name,
      hint: v.role === 'owner' ? undefined : v.role,
      current: v.id === vault?.id,
      onSelect: () => props.onSwitchVault(v.id),
    })),
    { separator: true },
    ...(vault && props.onShare
      ? [onlineOnly({ label: 'Share…', onSelect: props.onShare }, offline)]
      : []),
    onlineOnly({ label: 'New vault…', onSelect: props.onNewVault }, offline),
    ...(vault?.role === 'owner'
      ? [onlineOnly({ label: `Rename “${vault.name}”…`, onSelect: props.onRenameVault }, offline)]
      : []),
    ...(vault && (props.onExport || props.onImport) ? [{ separator: true as const }] : []),
    ...(vault && props.onExport
      ? [onlineOnly({ label: 'Export as .zip…', onSelect: props.onExport }, offline)]
      : []),
    ...(vault && props.onImport
      ? [onlineOnly({ label: 'Import a .zip…', onSelect: props.onImport }, offline)]
      : []),
    ...(vault && props.pinFor
      ? [{ separator: true as const }, pinItem(props.pinFor(''), 'vault')]
      : []),
  ];
  const [pinsOpen, setPinsOpen] = useState(true);
  const [recentOpen, setRecentOpen] = useState(true);

  return (
    <nav className="sidebar" aria-label="Vault">
      <div className="sidebar-head">
        <Menu
          label="Vaults"
          buttonClassName="vault-switch"
          button={
            <>
              <span className="vault-name">{vault?.name ?? 'No vault'}</span>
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
          aria-label="Close sidebar"
        >
          <Icon name="close" />
        </button>
      </div>

      {vault && props.canEdit && (
        <div className="sidebar-actions">
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => props.onNewNote(currentFolder)}
          >
            <Icon name="notePlus" /> New note
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => props.onNewFolder(currentFolder)}
            aria-label="New folder"
            title="New folder"
          >
            <Icon name="folderPlus" />
          </button>
        </div>
      )}

      {vault && (
        <ul className="sidebar-nav" aria-label="Views">
          {props.onDaily && (
            <li>
              <button type="button" className="nav-row" onClick={props.onDaily}>
                <Icon name="calendar" /> Today’s note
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
                  <Icon name="check" /> Tasks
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
                  <Icon name="trash" /> Trash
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
            title="Pinned"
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
            title="Recent"
            notes={props.recent}
            open={recentOpen}
            onToggle={() => setRecentOpen((o) => !o)}
            currentNoteId={props.currentNoteId}
            onOpenNote={props.onOpenNote}
          />
        )}
        {tagFilter && (
          <div className="filter-chip" role="status">
            <span>
              Showing <strong>#{tagFilter}</strong>
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Clear the #${tagFilter} filter`}
              onClick={() => props.onTag(undefined)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {props.treeError ? (
          <p className="sidebar-note" role="alert">
            Couldn't load the notes: {String(props.treeError)}
          </p>
        ) : !tree ? (
          <div className="tree-skeleton" aria-busy="true">
            <span className="sr-only">Loading notes…</span>
            <i />
            <i />
            <i />
          </div>
        ) : nodes.length === 0 && !tagFilter ? (
          <p className="sidebar-note">No notes yet.</p>
        ) : (
          <ul className="tree" aria-label="Notes and folders">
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
                files={files}
              />
            ))}
          </ul>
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
                <Icon name="chevron" size={12} /> Tags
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
                  className={current ? 'tree-row note current' : 'tree-row note'}
                  style={{ '--depth': 0 } as React.CSSProperties}
                  aria-current={current ? 'page' : undefined}
                  title={n.path.replace(/\.md$/, '')}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpenNote(n.id);
                  }}
                >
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
  files,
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
  files: FileRowProps;
}) {
  const indent = { '--depth': depth } as React.CSSProperties;
  if (node.kind === 'file') return <FileRow file={node.file} indent={indent} {...files} />;
  if (node.kind === 'note') {
    const current = node.note.id === currentNoteId;
    return (
      <li className="tree-row-li">
        <a
          href={`#${node.note.id}`}
          className={current ? 'tree-row note current' : 'tree-row note'}
          style={indent}
          aria-current={current ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            onOpenNote(node.note.id);
          }}
        >
          <span className="tree-label">{node.name}</span>
        </a>
      </li>
    );
  }
  const open = isOpen(node.path);
  return (
    <li className="tree-row-li">
      <div className="tree-row folder" style={indent}>
        <button
          type="button"
          className="tree-toggle"
          aria-expanded={open}
          onClick={() => toggle(node.path, !open)}
          aria-label={`Folder ${node.name}`}
        >
          <Icon name="chevron" size={12} />
          <span className="tree-label" aria-hidden="true">
            {node.name}
          </span>
        </button>
        {(canEdit || onDownloadFolder) && (
          <span className="row-actions">
            {canEdit && (
              <button
                type="button"
                className="icon-btn"
                aria-label={`New note in ${node.name}`}
                title="New note here"
                onClick={() => onNewNote(node.path)}
              >
                <Icon name="plus" size={14} />
              </button>
            )}
            {canEdit && node.children.length === 0 && (
              <button
                type="button"
                className="icon-btn"
                aria-label={`Delete empty folder ${node.name}`}
                title="Delete folder"
                onClick={() => onDeleteFolder(node.path)}
              >
                <Icon name="trash" size={14} />
              </button>
            )}
            {onDownloadFolder && (
              <Menu
                label={`Actions for folder ${node.name}`}
                button={<Icon name="more" size={14} />}
                items={folderMenuItems(
                  node.path,
                  offline,
                  onDownloadFolder,
                  files.pinFor?.(node.path),
                )}
                align="end"
              />
            )}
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
              files={files}
            />
          ))}
        </ul>
      )}
      {open && node.children.length === 0 && (
        <p className="tree-empty" style={{ '--depth': depth + 1 } as React.CSSProperties}>
          Empty folder
        </p>
      )}
    </li>
  );
}

type FileRowProps = {
  onOpen?: (file: TreeFile) => void;
  held?: ReadonlySet<string>;
  offline: boolean;
  pinFor?: (folder: string) => FolderPin;
};

/** M11b: an attachment in the tree. Offline, only the ones kept on this device open. */
function FileRow({
  file,
  indent,
  onOpen,
  held,
  offline,
}: FileRowProps & { file: TreeFile; indent: React.CSSProperties }) {
  const unavailable = offline && !held?.has(file.id);
  return (
    <li className="tree-row-li">
      <button
        type="button"
        className={held?.has(file.id) ? 'tree-row file kept' : 'tree-row file'}
        style={indent}
        aria-label={`Attachment ${file.name}`}
        disabled={unavailable || !onOpen}
        title={
          unavailable
            ? OFFLINE_HINT
            : `${file.name}, ${formatBytes(file.size)}${held?.has(file.id) ? ', kept offline' : ''}`
        }
        onClick={() => onOpen?.(file)}
      >
        <Icon name="paperclip" size={13} />
        <span className="tree-label">{file.name}</span>
      </button>
    </li>
  );
}
