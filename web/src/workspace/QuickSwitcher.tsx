import type { NoteMeta, SearchHit } from '@notes/core';
import { useId, useMemo, useState } from 'react';
import { mergeResults, type PaletteMode } from '../search/fullText';
import { Snippet } from '../search/Snippet';
import { useFullTextSearch } from '../search/useFullTextSearch';
import { Modal } from '../ui/Modal';

type Props = {
  vaultId: string;
  notes: readonly NoteMeta[];
  canCreate: boolean;
  /** 'fulltext' (Ctrl/⌘-Shift-F) lists only note-text hits. */
  mode?: PaletteMode;
  /** The vault was written to moments ago, so full-text hits may not reflect it yet. */
  mayLag?: boolean;
  onOpen: (id: string) => void;
  onCreate: (title: string) => void;
  onClose: () => void;
};

type Option =
  | { kind: 'note'; note: NoteMeta }
  | { kind: 'create'; title: string }
  | { kind: 'hit'; hit: SearchHit };

const isMac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform);

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/**
 * Ctrl/⌘-K: fuzzy-jump to a note by title or path (instant, from the tree), or create one;
 * full-text hits from the server follow under "In notes". Ctrl/⌘-Shift-F: note text only.
 */
export function QuickSwitcher({
  vaultId,
  notes,
  canCreate,
  mode = 'title',
  mayLag,
  onOpen,
  onCreate,
  onClose,
}: Props) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const sectionId = useId();
  const server = useFullTextSearch(vaultId, query);
  const q = query.trim();

  const { titleOptions, hitOptions } = useMemo(() => {
    const merged = mergeResults(mode, query, notes, server.hits);
    const titleOptions: Option[] = merged.titles.map((note) => ({ kind: 'note', note }));
    const exact = notes.some((n) => n.title.toLowerCase() === q.toLowerCase());
    if (mode === 'title' && q && !exact && canCreate)
      titleOptions.push({ kind: 'create', title: q });
    const hitOptions: Option[] = merged.hits.map((hit) => ({ kind: 'hit', hit }));
    return { titleOptions, hitOptions };
  }, [mode, query, q, notes, server.hits, canCreate]);
  const options = useMemo(() => [...titleOptions, ...hitOptions], [titleOptions, hitOptions]);
  const current = Math.min(active, Math.max(0, options.length - 1));

  const pick = (o: Option | undefined) => {
    if (!o) return;
    onClose();
    if (o.kind === 'note') onOpen(o.note.id);
    else if (o.kind === 'hit') onOpen(o.hit.note.id);
    else onCreate(o.title);
  };
  const optId = (i: number) => `${listId}-${i}`;

  const renderOption = (o: Option, i: number) => (
    <div
      key={o.kind === 'note' ? o.note.id : o.kind === 'hit' ? `hit-${o.hit.note.id}` : 'create'}
      id={optId(i)}
      role="option"
      tabIndex={-1}
      aria-selected={i === current}
      className={[o.kind === 'hit' ? 'palette-hit' : '', i === current ? 'active' : '']
        .filter(Boolean)
        .join(' ')}
      onMouseMove={() => setActive(i)}
      onMouseDown={(e) => {
        e.preventDefault();
        pick(o);
      }}
    >
      {o.kind === 'note' ? (
        <>
          <span>{o.note.title}</span>
          {folderOf(o.note.path) && <small>{folderOf(o.note.path)}</small>}
        </>
      ) : o.kind === 'hit' ? (
        <>
          <span className="palette-hit-head">
            <span>{o.hit.note.title}</span>
            {folderOf(o.hit.note.path) && <small>{folderOf(o.hit.note.path)}</small>}
          </span>
          {o.hit.snippet && <Snippet text={o.hit.snippet} highlights={o.hit.highlights} />}
        </>
      ) : (
        <span className="palette-create">Create note “{o.title}”</span>
      )}
    </div>
  );

  const fulltext = mode === 'fulltext';
  const serverNote =
    server.status === 'error'
      ? 'Full-text search is unavailable right now.'
      : hitOptions.length === 0 && server.status === 'loading'
        ? 'Searching…'
        : hitOptions.length === 0 && server.status === 'done'
          ? fulltext || titleOptions.length === 0
            ? 'No notes contain that.'
            : 'No other notes contain that.'
          : undefined;

  return (
    <Modal
      title={fulltext ? 'Search in notes' : 'Go to note'}
      onClose={onClose}
      variant="palette"
      hideTitle
    >
      <input
        className="palette-input"
        // biome-ignore lint/a11y/noAutofocus: the palette exists to type into
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={options[current] ? optId(current) : undefined}
        aria-label={fulltext ? 'Search the text of every note' : 'Find or create a note'}
        placeholder={fulltext ? 'Search in notes…' : 'Find or create a note…'}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive(Math.min(current + 1, options.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive(Math.max(current - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(options[current]);
          }
        }}
      />
      <div className="palette-list" id={listId} role="listbox" aria-label="Matching notes">
        {titleOptions.map((o, i) => renderOption(o, i))}
        {!fulltext && !q && titleOptions.length === 0 && (
          <p className="palette-empty">No notes yet.</p>
        )}
        {fulltext && !q && <p className="palette-empty">Type to search the text of every note.</p>}
        {q && (
          // biome-ignore lint/a11y/useSemanticElements: an option group inside a listbox, not a form
          <div role="group" aria-labelledby={sectionId}>
            <div className="palette-section" id={sectionId} role="presentation">
              In notes
              {server.status === 'loading' && hitOptions.length > 0 && (
                <span className="palette-section-busy" aria-hidden="true">
                  {' '}
                  · searching…
                </span>
              )}
            </div>
            {hitOptions.map((o, i) => renderOption(o, titleOptions.length + i))}
            {serverNote && (
              <p className="palette-empty" role="status">
                {serverNote}
              </p>
            )}
            {mayLag && (
              <p className="palette-lag">Recent edits can take a few seconds to show up here.</p>
            )}
          </div>
        )}
      </div>
      <p className="palette-help" aria-hidden="true">
        <kbd>↑</kbd>
        <kbd>↓</kbd> to choose, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close
        {!fulltext && (
          <>
            {' '}
            · <kbd>{isMac ? '⌘⇧F' : 'Ctrl Shift F'}</kbd> searches note text only
          </>
        )}
      </p>
    </Modal>
  );
}
