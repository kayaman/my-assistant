import type { NoteMeta } from '@notes/core';
import { useId, useMemo, useState } from 'react';
import { fuzzyFilter } from '../fuzzy';
import { Modal } from '../ui/Modal';

type Props = {
  notes: readonly NoteMeta[];
  canCreate: boolean;
  onOpen: (id: string) => void;
  onCreate: (title: string) => void;
  onClose: () => void;
};

type Option = { kind: 'note'; note: NoteMeta } | { kind: 'create'; title: string };

/** Ctrl/⌘-K: fuzzy-jump to a note by title or path, or create one. */
export function QuickSwitcher({ notes, canCreate, onOpen, onCreate, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();

  const options = useMemo<Option[]>(() => {
    const hits: Option[] = fuzzyFilter(query, notes)
      .slice(0, 50)
      .map((note) => ({ kind: 'note', note }));
    const q = query.trim();
    const exact = notes.some((n) => n.title.toLowerCase() === q.toLowerCase());
    if (q && !exact && canCreate) hits.push({ kind: 'create', title: q });
    return hits;
  }, [query, notes, canCreate]);

  const pick = (o: Option | undefined) => {
    if (!o) return;
    onClose();
    if (o.kind === 'note') onOpen(o.note.id);
    else onCreate(o.title);
  };
  const optId = (i: number) => `${listId}-${i}`;

  return (
    <Modal title="Go to note" onClose={onClose} variant="palette" hideTitle>
      <input
        className="palette-input"
        // biome-ignore lint/a11y/noAutofocus: the palette exists to type into
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={options[active] ? optId(active) : undefined}
        aria-label="Find or create a note"
        placeholder="Find or create a note…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, options.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(options[active]);
          }
        }}
      />
      <div className="palette-list" id={listId} role="listbox" aria-label="Matching notes">
        {options.map((o, i) => (
          <div
            key={o.kind === 'note' ? o.note.id : 'create'}
            id={optId(i)}
            role="option"
            tabIndex={-1}
            aria-selected={i === active}
            className={i === active ? 'active' : undefined}
            onMouseMove={() => setActive(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(o);
            }}
          >
            {o.kind === 'note' ? (
              <>
                <span>{o.note.title}</span>
                {o.note.path.includes('/') && (
                  <small>{o.note.path.slice(0, o.note.path.lastIndexOf('/'))}</small>
                )}
              </>
            ) : (
              <span className="palette-create">Create note “{o.title}”</span>
            )}
          </div>
        ))}
        {options.length === 0 && <p className="palette-empty">No matching notes.</p>}
      </div>
      <p className="palette-help" aria-hidden="true">
        <kbd>↑</kbd>
        <kbd>↓</kbd> to choose, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close
      </p>
    </Modal>
  );
}
