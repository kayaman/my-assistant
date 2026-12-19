import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t, useT } from '../i18n';
import '../styles/interactions.css';

/** What a preview (card or peek sheet) shows for one link. */
export type PreviewContent =
  | {
      kind: 'note';
      title: string;
      /** Undefined while the text loads. */
      excerpt?: string;
      /** The text couldn't be read (offline and not kept on this device, say). */
      error?: string;
    }
  | { kind: 'missing'; name: string };

export const PREVIEW_CHARS = 240;

/** "Click to open as column N. Shift-click to replace this one." */
export function previewHint(content: PreviewContent, column?: number): string {
  if (content.kind === 'missing') return t('note.preview.missingHint', { name: content.name });
  return column ? t('note.preview.hintColumn', { column }) : t('note.preview.hint');
}

const GAP = 8;
const MARGIN = 8;

/** Below the chip when it fits, else above; never off the sides of the window. */
export function placeCard(
  anchor: { top: number; bottom: number; left: number },
  card: { width: number; height: number },
  win: { width: number; height: number },
): { top: number; left: number } {
  const below = anchor.bottom + GAP;
  const top =
    below + card.height + MARGIN <= win.height || anchor.top - GAP - card.height < MARGIN
      ? below
      : anchor.top - GAP - card.height;
  const left = Math.max(MARGIN, Math.min(anchor.left, win.width - card.width - MARGIN));
  return { top, left };
}

type Props = {
  anchor: HTMLElement;
  content: PreviewContent;
  /** The column number a click on the link opens the note as. */
  column?: number;
  onOpenBeside?: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
};

/** M13: the floating card shown while the mouse rests on a `[[link]]`. */
export function LinkPreviewCard({
  anchor,
  content,
  column,
  onOpenBeside,
  onPointerEnter,
  onPointerLeave,
}: Props) {
  useT();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-place when the text arrives
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = anchor.getBoundingClientRect();
    setPos(
      placeCard(
        r,
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: innerWidth, height: innerHeight },
      ),
    );
  }, [anchor, content]);

  const label = content.kind === 'note' ? content.title : content.name;
  return createPortal(
    // biome-ignore lint/a11y/useSemanticElements: a hover card, not a form group
    <div
      ref={ref}
      className={`link-card${content.kind === 'missing' ? ' link-card-missing' : ''}`}
      role="group"
      aria-label={t('note.preview.label', { name: label })}
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="link-card-title">{label}</div>
      {content.kind === 'note' &&
        (content.error ? (
          <p className="link-card-text link-card-muted">{content.error}</p>
        ) : content.excerpt === undefined ? (
          <p className="link-card-text link-card-loading" aria-busy="true">
            <span />
            <span />
          </p>
        ) : content.excerpt ? (
          <p className="link-card-text">{content.excerpt}</p>
        ) : (
          <p className="link-card-text link-card-muted">{t('note.preview.empty')}</p>
        ))}
      <div className="link-card-foot">
        <span className="link-card-hint">{previewHint(content, column)}</span>
        {content.kind === 'note' && onOpenBeside && (
          <button type="button" className="btn btn-small" onClick={onOpenBeside}>
            {t('note.preview.openBeside')}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
