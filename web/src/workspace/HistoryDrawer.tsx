import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { type Locale, useT } from '../i18n';
import { Modal } from '../ui/Modal';

type Props = {
  vaultId: string;
  noteId: string;
  title: string;
  canRestore: boolean;
  onRestore: (version: number) => Promise<string | undefined>;
  onClose: () => void;
};

const formats = new Map<Locale, Intl.DateTimeFormat>();
/** One formatter per language, made when first needed. */
function fmt(locale: Locale): Intl.DateTimeFormat {
  let f = formats.get(locale);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
    formats.set(locale, f);
  }
  return f;
}

export function HistoryDrawer({ vaultId, noteId, title, canRestore, onRestore, onClose }: Props) {
  const { t, locale } = useT();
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
    <Modal title={t('note.history.title', { title })} onClose={onClose} variant="drawer">
      {history.isError ? (
        <p className="field-error" role="alert">
          {t('note.history.loadFailed', { error: String(history.error) })}
        </p>
      ) : (
        <div className="history">
          <ol className="history-list" aria-label={t('note.history.versions')}>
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
                    {t('note.history.version', { version: v.version })}
                    {v.version === current && <em> {t('note.history.current')}</em>}
                  </span>
                  <small>{fmt(locale).format(new Date(v.updatedAt))}</small>
                </button>
              </li>
            ))}
          </ol>
          <section className="history-preview" aria-label={t('note.history.preview')}>
            {preview.data ? (
              <pre>{preview.data.body || t('note.history.empty')}</pre>
            ) : preview.isError ? (
              <p className="field-error">{t('note.history.versionFailed')}</p>
            ) : (
              <p className="panel-note">
                {selected === undefined ? t('note.history.none') : t('common.loading')}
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
                  {t('note.history.restore', { version: selected })}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
