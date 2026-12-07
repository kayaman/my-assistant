import type { Tree, VaultSummary } from '@notes/core';
import { type ReactNode, useMemo, useState } from 'react';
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
  /** Extra sections at the bottom of the scroll area (e.g. Attachments). */
  children?: ReactNode;
};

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
  const nodes = useMemo(
    () => (tree ? buildTree(tree.folders, tree.notes, tagFilter) : []),
    [tree, tagFilter],
  );
  const { isOpen, toggle } = useExpanded(vault?.id, props.currentPath);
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
    ...(vault && props.onShare ? [{ label: 'Share…', onSelect: props.onShare }] : []),
    { label: 'New vault…', onSelect: props.onNewVault },
    ...(vault?.role === 'owner'
      ? [{ label: `Rename “${vault.name}”…`, onSelect: props.onRenameVault }]
      : []),
  ];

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

      <div className="sidebar-scroll">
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
                onOpenNote={props.onOpenNote}
                onNewNote={props.onNewNote}
                onDeleteFolder={props.onDeleteFolder}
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

function TreeItem({
  node,
  depth,
  isOpen,
  toggle,
  currentNoteId,
  canEdit,
  onOpenNote,
  onNewNote,
  onDeleteFolder,
}: {
  node: TreeNode;
  depth: number;
  isOpen: (path: string) => boolean;
  toggle: (path: string, open: boolean) => void;
  currentNoteId: string | undefined;
  canEdit: boolean;
  onOpenNote: (id: string) => void;
  onNewNote: (folder: string) => void;
  onDeleteFolder: (path: string) => void;
}) {
  const indent = { '--depth': depth } as React.CSSProperties;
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
        {canEdit && (
          <span className="row-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label={`New note in ${node.name}`}
              title="New note here"
              onClick={() => onNewNote(node.path)}
            >
              <Icon name="plus" size={14} />
            </button>
            {node.children.length === 0 && (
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
              onOpenNote={onOpenNote}
              onNewNote={onNewNote}
              onDeleteFolder={onDeleteFolder}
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
