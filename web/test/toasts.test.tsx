// @vitest-environment jsdom
/** M13: toasts stack (max 3) with severity; errors stay until dismissed. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeToast, pushToast, type ToastItem, Toasts, toastDelay } from '../src/ui/Toasts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('toast rules', () => {
  it('a plain string is info; an object keeps its severity and action', () => {
    expect(normalizeToast('Saved.', 1)).toEqual({ id: 1, text: 'Saved.', severity: 'info' });
    const run = () => {};
    expect(
      normalizeToast({ text: 'Moved.', severity: 'success', action: { label: 'Undo', run } }, 2),
    ).toEqual({ id: 2, text: 'Moved.', severity: 'success', action: { label: 'Undo', run } });
  });

  it('keeps at most three, newest first, and never repeats the same text twice in a row', () => {
    let list: ToastItem[] = [];
    for (let i = 1; i <= 4; i++) list = pushToast(list, normalizeToast(`t${i}`, i));
    expect(list.map((t) => t.text)).toEqual(['t4', 't3', 't2']);
    list = pushToast(list, normalizeToast('t4', 9));
    expect(list.map((t) => t.id)).toEqual([9, 3, 2]);
  });

  it('errors stay; an action stays longer than a plain message', () => {
    expect(toastDelay(normalizeToast({ text: 'x', severity: 'error' }, 1))).toBeUndefined();
    expect(toastDelay(normalizeToast('x', 1))).toBe(6000);
    expect(
      toastDelay(normalizeToast({ text: 'x', action: { label: 'Undo', run: () => {} } }, 1)),
    ).toBe(10_000);
  });

  it('a sticky message stays until it is acted on or dismissed', () => {
    const t = normalizeToast(
      { text: 'New version', sticky: true, action: { label: 'Reload', run: () => {} } },
      1,
    );
    expect(t.sticky).toBe(true);
    expect(toastDelay(t)).toBeUndefined();
    expect(t.severity).toBe('info');
  });
});

describe('<Toasts>', () => {
  let root: Root | undefined;
  let host: HTMLDivElement;
  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.append(host);
  });
  afterEach(async () => {
    await act(async () => root?.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('shows severity, runs and dismisses an action, and times out all but errors', async () => {
    const run = vi.fn();
    const items: ToastItem[] = [
      normalizeToast({ text: 'Oops', severity: 'error' }, 2),
      normalizeToast({ text: 'Moved', action: { label: 'Undo', run } }, 1),
    ];
    const onDismiss = vi.fn();
    root = createRoot(host);
    await act(async () => root?.render(<Toasts items={items} onDismiss={onDismiss} />));
    const toasts = [...host.querySelectorAll('.toast')];
    expect(toasts.map((t) => t.className)).toEqual(['toast toast-error', 'toast toast-info']);
    expect(toasts[0]?.getAttribute('role')).toBe('alert');
    expect(toasts[1]?.getAttribute('role')).toBe('status');
    const undo = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Undo');
    await act(async () => undo?.click());
    expect(run).toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledWith(1);
    onDismiss.mockClear();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(onDismiss).toHaveBeenCalledWith(1);
    expect(onDismiss).not.toHaveBeenCalledWith(2);
  });
});
