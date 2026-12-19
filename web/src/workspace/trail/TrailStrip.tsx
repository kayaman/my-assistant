/**
 * M13 phone trail strip (52 px): Back (the previous column, then the folders), a menu button (the folder drawer), the trail as pills (the
 * active one filled, kept in view) and a search button (the palette).
 */
import type { Trail } from '@notes/core';
import { useEffect, useRef } from 'react';
import { useT } from '../../i18n';
import { Icon } from '../../ui/Icon';

export function TrailStrip({
  trail,
  title,
  menuOpen,
  emptyLabel,
  onMenu,
  onSearch,
  onActivate,
  onBack,
}: {
  trail: Trail;
  title: (id: string) => string;
  menuOpen: boolean;
  /** What the strip says with no note open: the view's name, or Home. */
  emptyLabel?: string;
  onMenu: () => void;
  onSearch: () => void;
  onActivate: (index: number) => void;
  /** Shown only when given (a note is open). */
  onBack?: () => void;
}) {
  const { t } = useT();
  const activeRef = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the active pill or the trail changes
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [trail.active, trail.ids.length]);
  return (
    <header className="strip">
      {onBack && (
        <button
          type="button"
          className="icon-btn strip-btn"
          aria-label={t('common.back')}
          onClick={onBack}
        >
          <Icon name="back" size={20} />
        </button>
      )}
      <button
        type="button"
        className="icon-btn strip-btn"
        aria-label={t('note.rail.folders')}
        aria-expanded={menuOpen}
        onClick={onMenu}
      >
        <Icon name="menu" size={20} />
      </button>
      <nav className="strip-pills" aria-label={t('note.strip.trail')}>
        {trail.ids.length === 0 ? (
          <span className="strip-empty">{emptyLabel ?? t('note.rail.home')}</span>
        ) : (
          <ol>
            {trail.ids.map((id, i) => {
              const active = i === trail.active;
              return (
                <li key={id}>
                  <button
                    ref={active ? activeRef : undefined}
                    type="button"
                    className={active ? 'pill active' : 'pill'}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onActivate(i)}
                  >
                    <span className="pill-num">{i + 1}</span>
                    <span className="pill-title">{title(id)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </nav>
      <button
        type="button"
        className="icon-btn strip-btn"
        aria-label={t('note.rail.anything')}
        onClick={onSearch}
      >
        <Icon name="search" size={20} />
      </button>
    </header>
  );
}
