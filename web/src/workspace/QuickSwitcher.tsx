import type { NoteMeta, SearchHit } from '@notes/core';
import { useId, useMemo, useState } from 'react';
import { filterCommands, type ReadyCommand } from '../commands';
import { templatesIn } from '../daily';
import { fuzzyFilter } from '../fuzzy';
import { useT } from '../i18n';
import { withRecentFirst } from '../recent';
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
  /** M10: full-text search needs the server; offline, titles only. */
  offline?: boolean;
  /** The vault was written to moments ago, so full-text hits may not reflect it yet. */
  mayLag?: boolean;
  /** M9: recently opened note ids, listed first while the query is empty. */
  recent?: readonly string[];
  /** M9: `>` lists the notes in this folder as templates. */
  templatesFolder?: string;
  onOpen: (id: string) => void;
  onCreate: (title: string) => void;
  /** M9: "New note from template…" picked; the caller asks for a name. */
  onTemplate?: (template: NoteMeta) => void;
  /** M13: actions listed after `>` (from `buildCommands`), each with its shortcut. */
  commands?: readonly ReadyCommand[];
  onClose: () => void;
};

type Option =
  | { kind: 'note'; note: NoteMeta }
  | { kind: 'create'; title: string }
  | { kind: 'hit'; hit: SearchHit }
  | { kind: 'template'; note: NoteMeta }
  | { kind: 'command'; command: ReadyCommand };

/** A query starting with '>' is a command: an action (M13), or "New note from template…". */
export const isCommandQuery = (q: string) => q.trimStart().startsWith('>');

/** What the palette lists for a query; pure, so the ordering rules are testable. */
export function paletteOptions(o: {
  mode: PaletteMode;
  query: string;
  notes: readonly NoteMeta[];
  hits: readonly SearchHit[];
  recent: readonly string[];
  templatesFolder: string;
  canCreate: boolean;
  commands?: readonly ReadyCommand[];
}): { titleOptions: Option[]; hitOptions: Option[] } {
  if (o.mode === 'title' && isCommandQuery(o.query)) {
    const rest = o.query.trimStart().slice(1).trim();
    const actions: Option[] = filterCommands(rest, o.commands ?? []).map((command) => ({
      kind: 'command',
      command,
    }));
    const templates: Option[] = o.canCreate
      ? fuzzyFilter(rest, templatesIn(o.notes, o.templatesFolder)).map((note) => ({
          kind: 'template',
          note,
        }))
      : [];
    return { titleOptions: [...actions, ...templates], hitOptions: [] };
  }
  const q = o.query.trim();
  const merged = mergeResults(o.mode, o.query, o.notes, o.hits);
  // An empty query lists every note by path; the recently opened ones go first.
  const titles =
    o.mode === 'title' && !q
      ? withRecentFirst(fuzzyFilter('', o.notes), o.recent).slice(0, merged.titles.length)
      : merged.titles;
  const titleOptions: Option[] = titles.map((note) => ({ kind: 'note', note }));
  const exact = o.notes.some((n) => n.title.toLowerCase() === q.toLowerCase());
  if (o.mode === 'title' && q && !exact && o.canCreate) {
    titleOptions.push({ kind: 'create', title: q });
  }
  const hitOptions: Option[] = merged.hits.map((hit) => ({ kind: 'hit', hit }));
  return { titleOptions, hitOptions };
}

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
  mode: requestedMode = 'title',
  offline = false,
  mayLag,
  recent = [],
  templatesFolder = 'Templates',
  onOpen,
  onCreate,
  onTemplate,
  commands,
  onClose,
}: Props) {
  const { t, tx } = useT();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const sectionId = useId();
  const mode: PaletteMode = offline ? 'title' : requestedMode;
  const command = mode === 'title' && isCommandQuery(query);
  const server = useFullTextSearch(vaultId, command || offline ? '' : query);
  const q = command ? '' : query.trim();

  const { titleOptions, hitOptions } = useMemo(
    () =>
      paletteOptions({
        mode,
        query,
        notes,
        hits: server.hits,
        recent,
        templatesFolder,
        canCreate: canCreate && !!onTemplate,
        commands,
      }),
    [mode, query, notes, server.hits, recent, templatesFolder, canCreate, onTemplate, commands],
  );
  const options = useMemo(() => [...titleOptions, ...hitOptions], [titleOptions, hitOptions]);
  const current = Math.min(active, Math.max(0, options.length - 1));

  const pick = (o: Option | undefined) => {
    if (!o) return;
    onClose();
    if (o.kind === 'note') onOpen(o.note.id);
    else if (o.kind === 'hit') onOpen(o.hit.note.id);
    else if (o.kind === 'template') onTemplate?.(o.note);
    else if (o.kind === 'command') o.command.run();
    else onCreate(o.title);
  };
  const optId = (i: number) => `${listId}-${i}`;

  const renderOption = (o: Option, i: number) => (
    <div
      key={
        o.kind === 'note'
          ? o.note.id
          : o.kind === 'hit'
            ? `hit-${o.hit.note.id}`
            : o.kind === 'template'
              ? `tpl-${o.note.id}`
              : o.kind === 'command'
                ? `cmd-${o.command.id}`
                : 'create'
      }
      id={optId(i)}
      role="option"
      tabIndex={-1}
      aria-selected={i === current}
      aria-keyshortcuts={o.kind === 'command' ? o.command.ariaKeys : undefined}
      className={[
        o.kind === 'hit' ? 'palette-hit' : '',
        o.kind === 'command' ? 'palette-command' : '',
        i === current ? 'active' : '',
      ]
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
      ) : o.kind === 'command' ? (
        <>
          <span>{o.command.label}</span>
          {o.command.shortcutLabel && <kbd>{o.command.shortcutLabel}</kbd>}
        </>
      ) : o.kind === 'template' ? (
        <span className="palette-create">
          {t('sidebar.palette.fromTemplate', { title: o.note.title })}
        </span>
      ) : o.kind === 'hit' ? (
        <>
          <span className="palette-hit-head">
            <span>{o.hit.note.title}</span>
            {folderOf(o.hit.note.path) && <small>{folderOf(o.hit.note.path)}</small>}
          </span>
          {o.hit.snippet && <Snippet text={o.hit.snippet} highlights={o.hit.highlights} />}
        </>
      ) : (
        <span className="palette-create">{t('sidebar.palette.create', { title: o.title })}</span>
      )}
    </div>
  );

  const fulltext = mode === 'fulltext';
  const serverNote =
    server.status === 'error'
      ? t('sidebar.palette.unavailable')
      : hitOptions.length === 0 && server.status === 'loading'
        ? t('sidebar.palette.searching')
        : hitOptions.length === 0 && server.status === 'done'
          ? fulltext || titleOptions.length === 0
            ? t('sidebar.palette.noHits')
            : t('sidebar.palette.noOtherHits')
          : undefined;

  return (
    <Modal
      title={fulltext ? t('sidebar.searchInNotes') : t('sidebar.palette.goToNote')}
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
        aria-label={
          fulltext
            ? t('sidebar.palette.fulltextLabel')
            : commands
              ? t('sidebar.palette.labelActions')
              : t('sidebar.palette.label')
        }
        placeholder={
          fulltext
            ? t('sidebar.palette.fulltextPlaceholder')
            : commands
              ? t('sidebar.palette.placeholderActions')
              : t('sidebar.palette.placeholder')
        }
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
      <div
        className="palette-list"
        id={listId}
        role="listbox"
        aria-label={command ? t('sidebar.palette.actions') : t('sidebar.palette.matching')}
      >
        {titleOptions.map((o, i) => renderOption(o, i))}
        {!fulltext && !command && !q && titleOptions.length === 0 && (
          <p className="palette-empty">{t('sidebar.noNotesYet')}</p>
        )}
        {command && titleOptions.length === 0 && (
          <p className="palette-empty" role="status">
            {commands
              ? t('sidebar.palette.noActions')
              : canCreate && onTemplate
                ? t('sidebar.palette.noTemplates', {
                    folder: templatesFolder || t('sidebar.palette.libraryRoot'),
                  })
                : t('sidebar.palette.templatesNeedEdit')}
          </p>
        )}
        {fulltext && !q && <p className="palette-empty">{t('sidebar.palette.typeToSearch')}</p>}
        {offline && (
          <p className="palette-empty" role="status">
            {t('sidebar.palette.offline')}
          </p>
        )}
        {q && !offline && (
          // biome-ignore lint/a11y/useSemanticElements: an option group inside a listbox, not a form
          <div role="group" aria-labelledby={sectionId}>
            <div className="palette-section" id={sectionId} role="presentation">
              {t('sidebar.palette.inNotes')}
              {server.status === 'loading' && hitOptions.length > 0 && (
                <span className="palette-section-busy" aria-hidden="true">
                  {' '}
                  {t('sidebar.palette.searchingInline')}
                </span>
              )}
            </div>
            {hitOptions.map((o, i) => renderOption(o, titleOptions.length + i))}
            {serverNote && (
              <p className="palette-empty" role="status">
                {serverNote}
              </p>
            )}
            {mayLag && <p className="palette-lag">{t('sidebar.palette.mayLag')}</p>}
          </div>
        )}
      </div>
      <p className="palette-help" aria-hidden="true">
        {tx(command ? 'sidebar.palette.helpRun' : 'sidebar.palette.helpOpen', {
          up: <kbd>↑</kbd>,
          down: <kbd>↓</kbd>,
          enter: <kbd>Enter</kbd>,
          esc: <kbd>Esc</kbd>,
        })}
        {!fulltext && (
          <>
            {!offline && !command && (
              <>
                {' '}
                {tx('sidebar.palette.helpFulltext', {
                  keys: <kbd>{isMac ? '⌘⇧F' : 'Ctrl Shift F'}</kbd>,
                })}
              </>
            )}
            {commands ? (
              <> {tx('sidebar.palette.helpActions', { keys: <kbd>&gt;</kbd> })}</>
            ) : (
              canCreate &&
              onTemplate && <> {tx('sidebar.palette.helpTemplates', { keys: <kbd>&gt;</kbd> })}</>
            )}
          </>
        )}
      </p>
    </Modal>
  );
}
