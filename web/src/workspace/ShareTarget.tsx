import { BRAND, roleAtLeast, type VaultSummary } from '@notes/core';
import { useEffect, useId, useState } from 'react';
import { checkFileSize, formatBytes } from '../files/upload';
import { useT } from '../i18n';
import { defaultShareVault, type SharedContent, safeTitle, sharedNote } from '../share';

export const INBOX = 'Inbox';

/**
 * /share (the PWA share target): pick a vault and a title, preview what arrived, and save it
 * as Inbox/<title>.md. Shared files are saved as attachments in Inbox/ and embedded in the
 * note; one that is too big to attach is listed but left out.
 */
export function ShareTargetForm({
  vaults,
  lastVaultId,
  shared,
  files,
  onSave,
  onCancel,
}: {
  vaults: readonly VaultSummary[];
  lastVaultId: string | undefined;
  shared: SharedContent;
  /** The files that came with the share; undefined while they load. */
  files?: readonly File[];
  /** Resolves with an error message, or undefined once saved. */
  onSave: (
    vaultId: string,
    title: string,
    body: string,
    files: readonly File[],
  ) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const { t, tx } = useT();
  const loading = !!shared.files && files === undefined;
  const fits = (files ?? []).filter((f) => !checkFileSize(f));
  const note = sharedNote(
    shared,
    fits.map((f) => f.name),
  );
  const editable = vaults.filter((v) => roleAtLeast(v.role, 'editor'));
  const [vaultId, setVaultId] = useState(() => defaultShareVault(vaults, lastVaultId) ?? '');
  const [title, setTitle] = useState(note.title);
  const [edited, setEdited] = useState(false);
  // Files arrive after the first render: they may name the note, unless the user did.
  useEffect(() => {
    if (!edited) setTitle(note.title);
  }, [note.title, edited]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ids = { vault: useId(), title: useId() };
  const clean = safeTitle(title);

  return (
    <section className="view-page share-target" aria-labelledby="share-h">
      <header className="view-head">
        <h1 id="share-h">{t('dialogs.shareTarget.heading', { brand: BRAND })}</h1>
      </header>
      {shared.error ? (
        <>
          <p className="view-intro">{t('dialogs.shareTarget.error')}</p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              {t('dialogs.shareTarget.backToNotes')}
            </button>
          </div>
        </>
      ) : editable.length === 0 ? (
        <>
          <p className="view-intro">{t('dialogs.shareTarget.noEditable')}</p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              {t('dialogs.shareTarget.backToNotes')}
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!clean) {
              setError(t('dialogs.shareTarget.needTitle'));
              return;
            }
            setBusy(true);
            const err = await onSave(vaultId, clean, note.body, fits);
            setBusy(false);
            setError(err);
          }}
        >
          <label className="field" htmlFor={ids.vault}>
            <span>{t('dialogs.shareTarget.library')}</span>
            <select id={ids.vault} value={vaultId} onChange={(e) => setVaultId(e.target.value)}>
              {editable.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field" htmlFor={ids.title}>
            <span>{t('dialogs.shareTarget.title')}</span>
            <input
              id={ids.title}
              value={title}
              autoComplete="off"
              onChange={(e) => {
                setTitle(e.target.value);
                setEdited(true);
                setError(undefined);
              }}
            />
          </label>
          <p className="field-hint">
            {tx('dialogs.shareTarget.savedAs', {
              path: <code>{`${INBOX}/${clean || '…'}.md`}</code>,
            })}
          </p>
          <figure className="share-preview" aria-label={t('dialogs.shareTarget.preview')}>
            {note.body && <pre>{note.body}</pre>}
            {loading ? (
              <p className="panel-note">{t('dialogs.shareTarget.loading')}</p>
            ) : (
              files &&
              files.length > 0 && (
                <ul className="share-files">
                  {files.map((f, i) => {
                    const tooBig = checkFileSize(f);
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a share can hold two files of one name
                      <li key={i} className={tooBig ? 'too-big' : undefined}>
                        <span className="share-file-name">{f.name}</span>{' '}
                        <small>
                          {tooBig
                            ? t('dialogs.shareTarget.tooBig', { size: formatBytes(f.size) })
                            : formatBytes(f.size)}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              )
            )}
            {!loading && !note.body && fits.length === 0 && (
              <p className="panel-note">{t('dialogs.shareTarget.nothing')}</p>
            )}
          </figure>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || loading || !vaultId}
            >
              {t('dialogs.shareTarget.save')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
