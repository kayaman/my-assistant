import type { Me } from '@notes/core';
import { useId, useState } from 'react';
import {
  confirmMatches,
  type DeletionOutcome,
  submitDeletion,
  vaultsAffectedByDeletion,
} from '../account';
import { api } from '../api';
import { Modal } from '../ui/Modal';

export type DeletionError = Exclude<DeletionOutcome, { kind: 'deleted' }>;

/**
 * "Delete account…" from the account menu. On success the account-deleted event ends the
 * session (App), so this dialog never closes itself after a deletion.
 */
export function DeleteAccountDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DeletionError>();
  return (
    <Modal title="Delete account" onClose={() => !busy && onClose()}>
      <DeleteAccountForm
        me={me}
        typed={typed}
        onTyped={(v) => {
          setTyped(v);
          setError(undefined);
        }}
        busy={busy}
        error={error}
        onCancel={onClose}
        onSubmit={async () => {
          setBusy(true);
          setError(undefined);
          const out = await submitDeletion(api, typed);
          if (out.kind === 'deleted') return; // the app is already showing the signed-out notice
          setError(out);
          setBusy(false);
        }}
      />
    </Modal>
  );
}

export function DeleteAccountForm({
  me,
  typed,
  onTyped,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  me: Me;
  typed: string;
  onTyped: (value: string) => void;
  busy: boolean;
  error: DeletionError | undefined;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const inputId = useId();
  const errId = useId();
  const email = me.user.email;
  const { owned, left } = vaultsAffectedByDeletion(me);
  const matches = confirmMatches(typed, email);
  const errorText =
    error?.kind === 'mismatch' ? 'That doesn’t match the email on your account.' : error?.message;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (matches && !busy) onSubmit();
      }}
    >
      <div className="modal-text account-delete">
        <p>
          This permanently deletes your account, <strong>{email}</strong>, and signs you out on
          every device. It can’t be undone.
        </p>
        {owned.length > 0 ? (
          <>
            <p>
              These libraries you own will be deleted for everyone who has access, with all their
              notes, history and files:
            </p>
            <ul>
              {owned.map((v) => (
                <li key={v.id}>{v.name}</li>
              ))}
            </ul>
          </>
        ) : (
          <p>You don’t own any libraries, so none will be deleted.</p>
        )}
        {left.length > 0 && (
          <>
            <p>You’ll be removed from these shared libraries; they stay with their owners:</p>
            <ul>
              {left.map((v) => (
                <li key={v.id}>{v.name}</li>
              ))}
            </ul>
          </>
        )}
      </div>
      <label className="field" htmlFor={inputId}>
        <span>
          To confirm, type your email, <strong>{email}</strong>
        </span>
        <input
          id={inputId}
          value={typed}
          onChange={(e) => onTyped(e.target.value)}
          aria-invalid={error?.kind === 'mismatch'}
          aria-describedby={error ? errId : undefined}
          // biome-ignore lint/a11y/noAutofocus: the dialog exists to fill this field
          autoFocus
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </label>
      {errorText && (
        <p className="field-error" id={errId} role="alert">
          {errorText}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-danger" disabled={!matches || busy}>
          {busy ? 'Deleting…' : error?.kind === 'error' ? 'Try again' : 'Delete account'}
        </button>
      </div>
    </form>
  );
}
