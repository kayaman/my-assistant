import type { Me } from '@notes/core';
import type { AutosaveStatus } from '../autosave';
import type { SyncStatus } from '../offline/sync';
import { onlineOnly, syncLabel } from '../offline/ui';
import { Icon } from '../ui/Icon';
import { Menu, type MenuItem } from '../ui/Menu';

type Props = {
  user: Me['user'];
  vaultName: string | undefined;
  path: string | undefined;
  status: AutosaveStatus | 'loading' | undefined;
  /** M10: connection and outbox state, for the status chip. */
  sync: SyncStatus;
  /** M11a: set while folder changes the server refused wait: the chip opens their list. */
  onFailedFolders?: () => void;
  /** M12: a folder move job is running: the chip says "Moving folder…". */
  movingFolder?: boolean;
  /** M9: the open note is published at /p/<token>. */
  published?: boolean;
  onPublished?: () => void;
  leftOpen: boolean;
  rightOpen: boolean;
  noteActions: MenuItem[] | undefined;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onSearch: () => void;
  onRetrySave: () => void;
  onFolder: (path: string) => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
  onSettings: () => void;
};

const isMac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform ?? '');

export function Header(props: Props) {
  const online = props.sync.online;
  const parts = props.path?.replace(/\.md$/, '').split('/') ?? [];
  const initials = props.user.name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="topbar">
      <button
        type="button"
        className="icon-btn"
        onClick={props.onToggleLeft}
        aria-label={props.leftOpen ? 'Hide sidebar' : 'Show sidebar'}
        aria-expanded={props.leftOpen}
        title="Toggle sidebar"
      >
        <Icon name="sidebar" />
      </button>

      <nav className="crumbs" aria-label="Breadcrumb">
        <ol>
          {props.vaultName && <li className="crumb-vault">{props.vaultName}</li>}
          {parts.map((p, i) => {
            const last = i === parts.length - 1;
            const folder = parts.slice(0, i + 1).join('/');
            return (
              <li key={folder} aria-current={last ? 'page' : undefined}>
                {last ? (
                  <span>{p}</span>
                ) : (
                  <button
                    type="button"
                    className="crumb-btn"
                    onClick={() => props.onFolder(folder)}
                  >
                    {p}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {props.published && (
        <button
          type="button"
          className="published-badge"
          onClick={props.onPublished}
          title="Anyone with the link can read this note"
        >
          <Icon name="globe" size={14} />
          <span>Published</span>
        </button>
      )}

      <SaveStatus status={props.status} online={online} onRetry={props.onRetrySave} />
      <SyncChip
        status={props.sync}
        movingFolder={props.movingFolder}
        onFailedFolders={props.onFailedFolders}
      />

      <div className="topbar-actions">
        <button
          type="button"
          className="search-btn"
          onClick={props.onSearch}
          aria-label="Go to note"
          aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
        >
          <Icon name="search" />
          <span className="search-label">Go to note</span>
          <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        {props.noteActions && (
          <Menu
            label="Note actions"
            button={<Icon name="more" />}
            items={props.noteActions}
            align="end"
          />
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={props.onToggleRight}
          aria-label={props.rightOpen ? 'Hide links and outline' : 'Show links and outline'}
          aria-expanded={props.rightOpen}
          title="Toggle links and outline"
        >
          <Icon name="panel" />
        </button>
        <Menu
          label={`Account: ${props.user.name}`}
          buttonClassName="avatar"
          button={<span aria-hidden="true">{initials || '?'}</span>}
          align="end"
          items={[
            { heading: props.user.email },
            { label: 'Settings…', onSelect: props.onSettings },
            { label: 'Sign out', onSelect: props.onSignOut },
            { separator: true },
            onlineOnly(
              { label: 'Delete account…', onSelect: props.onDeleteAccount, danger: true },
              !online,
            ),
          ]}
        />
      </div>
    </header>
  );
}

function SaveStatus({
  status,
  online,
  onRetry,
}: {
  status: Props['status'];
  online: boolean;
  onRetry: () => void;
}) {
  if (!status || status === 'loading') return <span className="save-status" aria-live="polite" />;
  let label: string;
  let tone: 'ok' | 'busy' | 'bad';
  if (status === 'saved') [label, tone] = ['Saved', 'ok'];
  else if (status === 'queued') [label, tone] = ['Saved on this device', 'ok'];
  else if (status === 'dirty' || status === 'saving') [label, tone] = ['Saving…', 'busy'];
  else if (status === 'conflict') [label, tone] = ['Conflict', 'bad'];
  else [label, tone] = [online ? 'Couldn’t save' : 'Offline, not saved', 'bad'];
  return (
    <span className={`save-status ${tone}`} aria-live="polite">
      <i aria-hidden="true" />
      <span>{label}</span>
      {status === 'error' && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Retry
        </button>
      )}
    </span>
  );
}

/**
 * M10: "Offline · 3 changes waiting" / "Syncing…" / "Synced". M11a: while folder changes the
 * server refused wait, it is a button that lists them (each can be discarded there).
 */
function SyncChip({
  status,
  movingFolder,
  onFailedFolders,
}: {
  status: SyncStatus;
  movingFolder?: boolean;
  onFailedFolders?: () => void;
}) {
  const { text, tone } = syncLabel(status, { movingFolder });
  const folders = onFailedFolders ? ' Click here for folder changes.' : '';
  const title =
    tone === 'offline'
      ? `Changes made offline are kept on this device and sent when you’re back online.${folders}`
      : tone === 'error'
        ? `The server refused some changes made offline. Open the note to copy or discard them.${folders}`
        : status.lastSyncedAt
          ? `Last synced ${new Date(status.lastSyncedAt).toLocaleTimeString()}`
          : undefined;
  if (onFailedFolders) {
    return (
      <button
        type="button"
        className={`sync-chip sync-chip-btn ${tone}`}
        title={title}
        aria-haspopup="dialog"
        onClick={onFailedFolders}
      >
        <i aria-hidden="true" />
        {text}
      </button>
    );
  }
  return (
    <span className={`sync-chip ${tone}`} role="status" title={title}>
      <i aria-hidden="true" />
      {text}
    </span>
  );
}
