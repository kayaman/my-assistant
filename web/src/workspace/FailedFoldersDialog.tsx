/** M11a: folder changes the server refused for good, each with Discard (opened from the sync chip). */
import { useState } from 'react';
import { Modal } from '../ui/Modal';

export type FailedFolder = { vaultId: string; seq: number; kind: 'mkdir' | 'rmdir'; path: string };

export function FailedFoldersDialog({
  items,
  onDiscard,
  onClose,
}: {
  items: FailedFolder[];
  onDiscard: (item: FailedFolder) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<number>();
  const [error, setError] = useState<string>();
  return (
    <Modal title="Folder changes that couldn’t sync" onClose={onClose}>
      <div className="modal-text">
        <p>The server refused these. Discard them; the folders then show as the server has them.</p>
      </div>
      <ul className="failed-folders">
        {items.map((f) => (
          <li key={f.seq}>
            <span className="failed-folder-path">
              {f.path}
              <small>{f.kind === 'mkdir' ? 'New folder' : 'Delete folder'}</small>
            </span>
            <button
              type="button"
              className="btn btn-small"
              disabled={busy !== undefined}
              onClick={async () => {
                setBusy(f.seq);
                setError(undefined);
                try {
                  await onDiscard(f);
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(undefined);
                }
              }}
            >
              Discard
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
