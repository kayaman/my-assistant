import { useEffect, useId, useRef } from 'react';
import { useT } from '../i18n';
import '../styles/interactions.css';
import type { PreviewContent } from './LinkPreviewCard';

type Props = {
  content: PreviewContent;
  /** The column number following the link opens the note as. */
  column?: number;
  /** "Open as N": follow the link, as a tap would. */
  onFollow: () => void;
  onClose: () => void;
};

/**
 * M13 touch peek: long-press a `[[link]]` for a bottom sheet with the start of the note.
 * A modal <dialog>, so focus stays inside; Esc and a tap on the backdrop close it.
 */
export function PeekSheet({ content, column, onFollow, onClose }: Props) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const downOnBackdrop = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    const cancel = (e: Event) => {
      e.preventDefault();
      closeRef.current();
    };
    d.addEventListener('cancel', cancel);
    return () => {
      d.removeEventListener('cancel', cancel);
      if (d.open) d.close();
      // Back to where it was, but not into the editor: on a phone that pops the keyboard.
      if (opener?.isConnected && !opener.isContentEditable) opener.focus({ preventScroll: true });
    };
  }, []);

  const missing = content.kind === 'missing';
  const title = missing ? content.name : content.title;
  const action = column
    ? t(missing ? 'note.peek.createAs' : 'note.peek.openAs', { n: column })
    : t(missing ? 'note.peek.create' : 'common.open');
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape is the dialog's cancel event
    <dialog
      ref={ref}
      className="peek-sheet"
      aria-labelledby={titleId}
      // A backdrop tap closes it, but only a tap that starts there: the mouse events the
      // browser sends after the long-press that opened the sheet land on the backdrop too.
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === ref.current;
      }}
      onClick={(e) => {
        if (e.target === ref.current && downOnBackdrop.current) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div className="peek-body">
        <div className="peek-grip" aria-hidden="true" />
        <h2 id={titleId} className="peek-title">
          {title}
        </h2>
        {missing ? (
          <p className="peek-text link-card-muted">
            {t('note.peek.missing', { name: content.name })}
          </p>
        ) : content.error ? (
          <p className="peek-text link-card-muted">{content.error}</p>
        ) : content.excerpt === undefined ? (
          <p className="peek-text link-card-loading" aria-busy="true">
            <span />
            <span />
          </p>
        ) : (
          <p className="peek-text">{content.excerpt || t('note.preview.empty')}</p>
        )}
        <div className="peek-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-autofocus
            onClick={() => {
              onClose();
              onFollow();
            }}
          >
            {action}
          </button>
        </div>
      </div>
    </dialog>
  );
}
