import { type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useT } from '../i18n';
import { Icon } from './Icon';

type Props = {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** 'dialog' is centered; 'drawer' slides in from the right; 'palette' sits near the top. */
  variant?: 'dialog' | 'drawer' | 'palette';
  wide?: boolean;
  className?: string;
  hideTitle?: boolean;
};

/**
 * In-app modal on top of the native <dialog>: focus is trapped, Escape closes, and focus
 * returns to the opener afterwards.
 */
const noSubscribe = () => () => {};
const notStatic = () => false;
const isStatic = () => true;

export function Modal({
  title,
  onClose,
  children,
  variant = 'dialog',
  wide,
  className,
  hideTitle,
}: Props) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // The content mounts only once the dialog is open: an element in a closed <dialog> can't take
  // focus, so `autoFocus` inside it would be lost to showModal() focusing the Close button.
  // Rendered to static HTML (no effects, nothing to focus), the content is there at once.
  const [shown, setShown] = useState(false);
  const staticRender = useSyncExternalStore(noSubscribe, notStatic, isStatic);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    setShown(true);
    const cancel = (e: Event) => {
      e.preventDefault();
      closeRef.current();
    };
    d.addEventListener('cancel', cancel);
    return () => {
      d.removeEventListener('cancel', cancel);
      if (d.open) d.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape is handled by the dialog's cancel event
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`modal modal-${variant}${wide ? ' modal-wide' : ''} ${className ?? ''}`}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // backdrop click
      }}
    >
      <div className="modal-body">
        <header className={hideTitle ? 'modal-head sr-only' : 'modal-head'}>
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <Icon name="close" />
          </button>
        </header>
        {(shown || staticRender) && children}
      </div>
    </dialog>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <Modal title={title} onClose={onClose}>
      <div className="modal-text">{message}</div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        {/* biome-ignore lint/a11y/noAutofocus: destructive confirmations start on Cancel */}
        <button type="button" className="btn" onClick={onClose} autoFocus={danger}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className={danger ? 'btn btn-danger' : 'btn btn-primary'}
          disabled={busy}
          // biome-ignore lint/a11y/noAutofocus: non-destructive confirmations start on the action
          autoFocus={!danger}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function PromptDialog({
  title,
  label,
  initial = '',
  submitLabel,
  hint,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial?: string;
  submitLabel: string;
  hint?: ReactNode;
  /** Resolve with an error message to keep the dialog open and show it inline. */
  onSubmit: (value: string) => Promise<string | undefined> | string | undefined;
  onClose: () => void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const errId = useId();
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const v = value.trim();
          if (!v) {
            setError(t('note.modal.enterName'));
            return;
          }
          setBusy(true);
          try {
            const err = await onSubmit(v);
            if (err) setError(err);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field" htmlFor={inputId}>
          <span>{label}</span>
          <input
            id={inputId}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(undefined);
            }}
            aria-invalid={!!error}
            aria-describedby={error ? errId : undefined}
            // biome-ignore lint/a11y/noAutofocus: the dialog exists to fill this field
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            autoComplete="off"
          />
        </label>
        {hint && <p className="field-hint">{hint}</p>}
        {error && (
          <p className="field-error" id={errId} role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
