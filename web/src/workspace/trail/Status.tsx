/** The save status (column header) and the sync status (rail), moved from the old top bar. */
import type { AutosaveStatus } from '../../autosave';
import type { SyncStatus } from '../../offline/sync';
import { syncLabel } from '../../offline/ui';

export function SaveStatus({
  status,
  online,
  onRetry,
}: {
  status: AutosaveStatus | 'loading' | undefined;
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
      <span className="save-label">{label}</span>
      {status === 'error' && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Try again
        </button>
      )}
    </span>
  );
}

/**
 * M10: "Offline · 3 changes waiting" / "Syncing…" / "Synced", shown as a dot on the rail with
 * the text as its tooltip (and for screen readers). M11a: while folder changes the server
 * refused wait, it is a button that lists them (each can be discarded there).
 */
export function SyncChip({
  status,
  movingFolder,
  onFailedFolders,
  compact,
}: {
  status: SyncStatus;
  movingFolder?: boolean;
  onFailedFolders?: () => void;
  /** The rail's dot: the text is only the tooltip and the accessible name. */
  compact?: boolean;
}) {
  const { text, tone } = syncLabel(status, { movingFolder });
  const folders = onFailedFolders ? ' Click here for folder changes.' : '';
  const detail =
    tone === 'offline'
      ? `Changes made offline are kept on this device and sent when you’re back online.${folders}`
      : tone === 'error'
        ? `The server refused some changes made offline. Open the note to copy or discard them.${folders}`
        : status.lastSyncedAt
          ? `Last synced ${new Date(status.lastSyncedAt).toLocaleTimeString()}`
          : undefined;
  const title = compact ? [text, detail].filter(Boolean).join('. ') : detail;
  const cls = `sync-chip${compact ? ' sync-dot' : ''} ${tone}`;
  const label = compact ? <span className="sr-only">{text}</span> : text;
  if (onFailedFolders) {
    return (
      <button
        type="button"
        className={`${cls} sync-chip-btn`}
        title={title}
        aria-haspopup="dialog"
        onClick={onFailedFolders}
      >
        <i aria-hidden="true" />
        {label}
      </button>
    );
  }
  return (
    <span className={cls} role="status" title={title}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}
