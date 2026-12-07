import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { Modal } from '../ui/Modal';

type Props = {
  vaultId: string;
  noteId: string;
  title: string;
  canRestore: boolean;
  onRestore: (version: number) => Promise<string | undefined>;
  onClose: () => void;
};

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function HistoryDrawer({ vaultId, noteId, title, canRestore, onRestore, onClose }: Props) {
  const history = useQuery({
    queryKey: ['history', vaultId, noteId],
    queryFn: () => api.history(vaultId, noteId),
    staleTime: 0,
  });
  const versions = history.data?.versions ?? [];
  const current = versions.reduce((m, v) => Math.max(m, v.version), 0);
  const [picked, setPicked] = useState<number>();
  const selected = picked ?? versions[1]?.version ?? versions[0]?.version;
  const preview = useQuery({
    queryKey: ['historyVersion', vaultId, noteId, selected],
    queryFn: () => api.historyVersion(vaultId, noteId, selected ?? 0),
    enabled: selected !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  return (
    <Modal title={`History of “${title}”`} onClose={onClose} variant="drawer">
      {history.isError ? (
        <p className="field-error" role="alert">
          Couldn't load the history: {String(history.error)}
        </p>
      ) : (
        <div className="history">
          <ol className="history-list" aria-label="Versions, newest first">
            {versions.map((v) => (
              <li key={v.version}>
                <button
                  type="button"
                  aria-pressed={v.version === selected}
                  className={v.version === selected ? 'selected' : undefined}
                  onClick={() => {
                    setPicked(v.version);
                    setError(undefined);
                  }}
                >
                  <span className="history-v">
                    Version {v.version}
                    {v.version === current && <em> current</em>}
                  </span>
                  <small>{fmt.format(new Date(v.updatedAt))}</small>
                </button>
              </li>
            ))}
          </ol>
          <section className="history-preview" aria-label="Preview">
            {preview.data ? (
              <pre>{preview.data.body || '(empty)'}</pre>
            ) : preview.isError ? (
              <p className="field-error">Couldn't load this version.</p>
            ) : (
              <p className="panel-note">
                {selected === undefined ? 'No versions yet.' : 'Loading…'}
              </p>
            )}
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            {canRestore && selected !== undefined && selected !== current && (
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !preview.data}
                  onClick={async () => {
                    setBusy(true);
                    const err = await onRestore(selected).catch((e: unknown) => String(e));
                    setBusy(false);
                    if (err) setError(err);
                    else onClose();
                  }}
                >
                  Restore version {selected}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
