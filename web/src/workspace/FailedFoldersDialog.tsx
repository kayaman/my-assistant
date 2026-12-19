/** M11a: folder changes the server refused for good, each with Discard (opened from the sync chip). */
import { useState } from 'react';
import { useT } from '../i18n';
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
  const { t } = useT();
  const [busy, setBusy] = useState<number>();
  const [error, setError] = useState<string>();
  return (
    <Modal title={t('dialogs.failedFolders.title')} onClose={onClose}>
      <div className="modal-text">
        <p>{t('dialogs.failedFolders.intro')}</p>
      </div>
      <ul className="failed-folders">
        {items.map((f) => (
          <li key={f.seq}>
            <span className="failed-folder-path">
              {f.path}
              <small>
                {f.kind === 'mkdir'
                  ? t('dialogs.failedFolders.mkdir')
                  : t('dialogs.failedFolders.rmdir')}
              </small>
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
              {t('dialogs.failedFolders.discard')}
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
          {t('common.close')}
        </button>
      </div>
    </Modal>
  );
}
