/**
 * M13 toasts: a stack of at most three, newest first, each with a severity. Info and success
 * leave on their own (an action, like Undo, stays a little longer); errors stay until
 * dismissed.
 */
import { useEffect } from 'react';
import { useT } from '../i18n';
import { Icon } from './Icon';

export type ToastSeverity = 'info' | 'success' | 'error';
export type ToastAction = { label: string; run: () => void };
/** What callers pass: a plain message (info), or one with a severity and/or an action. */
export type Toast =
  | string
  | {
      text: string;
      severity?: ToastSeverity;
      action?: ToastAction;
      /** Stays until acted on or dismissed (like an error, but not one). */
      sticky?: boolean;
    };
export type ToastItem = {
  id: number;
  text: string;
  severity: ToastSeverity;
  action?: ToastAction;
  sticky?: boolean;
};

export const TOAST_MAX = 3;

export function normalizeToast(t: Toast, id: number): ToastItem {
  if (typeof t === 'string') return { id, text: t, severity: 'info' };
  return {
    id,
    text: t.text,
    severity: t.severity ?? 'info',
    ...(t.action ? { action: t.action } : {}),
    ...(t.sticky ? { sticky: true } : {}),
  };
}

/** Newest first; the same message again replaces the old one instead of stacking. */
export function pushToast(list: ToastItem[], item: ToastItem): ToastItem[] {
  return [item, ...list.filter((t) => t.text !== item.text)].slice(0, TOAST_MAX);
}

/** How long a toast stays, in ms; undefined for errors (until dismissed). */
export function toastDelay(t: ToastItem): number | undefined {
  if (t.severity === 'error' || t.sticky) return undefined;
  return t.action ? 10_000 : 6000;
}

export function Toasts({
  items,
  onDismiss,
}: {
  items: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="toasts">
      {items.map((t) => (
        <ToastView key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastView({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const { t } = useT();
  useEffect(() => {
    const ms = toastDelay(toast);
    if (ms === undefined) return;
    const timer = setTimeout(() => onDismiss(toast.id), ms);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);
  return (
    <div
      className={`toast toast-${toast.severity}`}
      role={toast.severity === 'error' ? 'alert' : 'status'}
    >
      <span className="toast-text">{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            onDismiss(toast.id);
            toast.action?.run();
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label={t('note.toast.dismiss')}
        onClick={() => onDismiss(toast.id)}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
