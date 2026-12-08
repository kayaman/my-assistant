import { roleAtLeast, type VaultSummary } from '@notes/core';
import { useId, useState } from 'react';
import { defaultShareVault, type SharedContent, safeTitle, sharedNote } from '../share';

export const INBOX = 'Inbox';

/**
 * /share (the PWA share target): pick a vault and a title, preview what arrived, and save it
 * as Inbox/<title>.md.
 */
export function ShareTargetForm({
  vaults,
  lastVaultId,
  shared,
  onSave,
  onCancel,
}: {
  vaults: readonly VaultSummary[];
  lastVaultId: string | undefined;
  shared: SharedContent;
  /** Resolves with an error message, or undefined once saved. */
  onSave: (vaultId: string, title: string, body: string) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const note = sharedNote(shared);
  const editable = vaults.filter((v) => roleAtLeast(v.role, 'editor'));
  const [vaultId, setVaultId] = useState(() => defaultShareVault(vaults, lastVaultId) ?? '');
  const [title, setTitle] = useState(note.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ids = { vault: useId(), title: useId() };
  const clean = safeTitle(title);

  return (
    <section className="view-page share-target" aria-labelledby="share-h">
      <header className="view-head">
        <h1 id="share-h">Save to Notes</h1>
      </header>
      {editable.length === 0 ? (
        <>
          <p className="view-intro">
            You need a vault you can edit to save this. Create one, or ask to be made an editor.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              Back to notes
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!clean) {
              setError('Enter a title.');
              return;
            }
            setBusy(true);
            const err = await onSave(vaultId, clean, note.body);
            setBusy(false);
            setError(err);
          }}
        >
          <label className="field" htmlFor={ids.vault}>
            <span>Vault</span>
            <select id={ids.vault} value={vaultId} onChange={(e) => setVaultId(e.target.value)}>
              {editable.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field" htmlFor={ids.title}>
            <span>Title</span>
            <input
              id={ids.title}
              value={title}
              autoComplete="off"
              onChange={(e) => {
                setTitle(e.target.value);
                setError(undefined);
              }}
            />
          </label>
          <p className="field-hint">
            Saved as <code>{`${INBOX}/${clean || '…'}.md`}</code>
          </p>
          <figure className="share-preview" aria-label="What will be saved">
            {note.body ? <pre>{note.body}</pre> : <p className="panel-note">Nothing was shared.</p>}
          </figure>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || !vaultId}>
              Save note
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
