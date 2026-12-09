import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

export type MenuItem =
  | {
      label: string;
      onSelect: () => void;
      danger?: boolean;
      current?: boolean;
      hint?: string;
      /** Shown but not selectable; `hint` says why (M10: offline). */
      disabled?: boolean;
      /** A toggle (menuitemcheckbox) when set, on or off. */
      checked?: boolean;
    }
  | { separator: true }
  | { heading: string };

type Props = {
  label: string;
  button: ReactNode;
  buttonClassName?: string;
  items: MenuItem[];
  align?: 'start' | 'end';
  /** Render open (tests render the list statically). */
  defaultOpen?: boolean;
};

/** Disclosure-style menu: arrow keys move, Escape closes and returns focus to the button. */
export function Menu({
  label,
  button,
  buttonClassName = 'icon-btn',
  items,
  align = 'start',
  defaultOpen = false,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const first = root.current?.querySelector<HTMLButtonElement>(
      '[role^="menuitem"]:not(:disabled)',
    );
    first?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    const all = [
      ...(root.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ??
        []),
    ];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      btn.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      all[(i + 1) % all.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      all[(i - 1 + all.length) % all.length]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: key handling for the menu inside
    <div className="menu" ref={root} onKeyDown={onKey}>
      <button
        ref={btn}
        type="button"
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        {button}
      </button>
      {open && (
        <div className={`menu-list menu-${align}`} role="menu" id={id} aria-label={label}>
          {items.map((item, i) => {
            // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity; the list is static
            if ('separator' in item) return <hr key={`s${i}`} />;
            if ('heading' in item) {
              return (
                <div key={`h-${item.heading}`} className="menu-heading" role="presentation">
                  {item.heading}
                </div>
              );
            }
            return (
              <button
                key={item.label}
                type="button"
                {...(item.checked === undefined
                  ? { role: 'menuitem' }
                  : { role: 'menuitemcheckbox', 'aria-checked': item.checked })}
                className={`menu-item${item.danger ? ' danger' : ''}${item.current ? ' current' : ''}${item.checked ? ' checked' : ''}`}
                aria-current={item.current || undefined}
                disabled={item.disabled}
                title={item.disabled ? item.hint : undefined}
                onClick={() => {
                  setOpen(false);
                  btn.current?.focus();
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
                {item.hint && <small>{item.hint}</small>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
