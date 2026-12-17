import {
  filterPrompts,
  isPromptPath,
  MAX_PROMPTS,
  type NoteMeta,
  type PromptRow,
  sortPrompts,
} from '@notes/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import type { SyncEngine } from '../offline/sync';
import { Icon } from '../ui/Icon';
import { loadPromptRows } from './promptRows';

export type PromptLibraryProps = {
  vaultName: string;
  /** Undefined while loading. */
  rows: PromptRow[] | undefined;
  error?: unknown;
  /** Notes in the vault that are not prompts. */
  noteCount: number;
  canEdit: boolean;
  offline: boolean;
  onOpen: (noteId: string) => void;
  onNewPrompt: () => void;
  onGoToNote: () => void;
  /** False on phones, where the floating button is New prompt: no second one in the header. */
  newButton?: boolean;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The vault's prompts: its home screen. Pure: the rows come from PromptLibraryView. */
export function PromptLibrary(p: PromptLibraryProps) {
  const [query, setQuery] = useState('');
  const shown = p.rows ? filterPrompts(p.rows, query) : [];
  const total = p.rows?.length ?? 0;
  return (
    <section className="view-page prompt-library" aria-labelledby="prompts-h">
      <header className="view-head">
        <h1 id="prompts-h">Prompts</h1>
        {total > 0 && (
          <input
            type="search"
            className="prompt-filter"
            aria-label="Filter prompts"
            placeholder="Filter prompts…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        {p.canEdit && total > 0 && p.newButton !== false && (
          <button type="button" className="btn btn-primary" onClick={p.onNewPrompt}>
            New prompt
          </button>
        )}
      </header>
      {total > 0 && (
        <p className="view-intro">
          {plural(total, 'prompt')} in {p.vaultName}. Open one to fill it in and send it to Claude,
          or ask Claude to run it by name.
          {total > MAX_PROMPTS && ` Claude sees the first ${MAX_PROMPTS}.`}
        </p>
      )}
      {p.error ? (
        <p className="panel-note" role="alert">
          Couldn’t load the prompts. {String(p.error)}
        </p>
      ) : !p.rows ? (
        <p className="panel-note">Loading…</p>
      ) : total === 0 ? (
        <div className="prompt-empty">
          <h2>{p.canEdit ? 'Write your first prompt' : 'No prompts here yet'}</h2>
          <p>
            A prompt is something you ask Claude again and again. Words in double braces, like{' '}
            <code>{'{{topic}}'}</code>, become fields you fill in each time; files you drop in
            travel with it.
          </p>
          <div className="empty-actions">
            {p.canEdit && (
              <button type="button" className="btn btn-primary" onClick={p.onNewPrompt}>
                New prompt
              </button>
            )}
            {p.noteCount > 0 && (
              <button type="button" className="btn" onClick={p.onGoToNote}>
                Go to a note
              </button>
            )}
          </div>
          <figure className="prompt-example">
            <figcaption>For example</figcaption>
            <span className="prompt-row-title">Explain simply</span>
            <p>
              Explain <span className="prompt-example-blank">{'{{topic}}'}</span> to me as if I’m
              new to it, in under 200 words, with one everyday example.
            </p>
          </figure>
          {p.noteCount > 0 && (
            <p className="prompt-notes">{plural(p.noteCount, 'note')} in this library.</p>
          )}
        </div>
      ) : shown.length === 0 ? (
        <p className="view-empty">No prompt matches “{query}”.</p>
      ) : (
        <ul className="prompt-rows">
          {shown.map((r) => (
            <li key={r.id}>
              <button type="button" className="prompt-row" onClick={() => p.onOpen(r.id)}>
                <Icon name="prompt" />
                <span className="prompt-row-main">
                  <span className="prompt-row-title">
                    {r.title}
                    {r.folder && <small> {r.folder}</small>}
                  </span>
                  <span className="prompt-row-desc">
                    {r.loaded ? r.description : p.offline ? 'Not on this device yet.' : '…'}
                  </span>
                  {r.args.length > 0 && (
                    <span className="prompt-chips">
                      {r.args.map((a) => (
                        <span key={a} className="prompt-chip">
                          {a}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
                {r.files.length > 0 && (
                  <span className="prompt-row-files">
                    <Icon name="paperclip" size={14} />
                    {plural(r.files.length, 'file')}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The library of one vault (its home, and /v/<id>/prompts), with its rows loaded. */
export function PromptLibraryView({
  vaultId,
  notes,
  engine,
  pins,
  recent,
  ...rest
}: Omit<PromptLibraryProps, 'rows' | 'error' | 'noteCount'> & {
  vaultId: string;
  notes: NoteMeta[];
  engine: SyncEngine | null;
  pins: readonly string[];
  recent: readonly string[];
}) {
  const prompts = notes.filter((n) => isPromptPath(n.path));
  const q = useQuery({
    // A prompt saved or synced bumps its version, and so the key.
    queryKey: ['prompt-rows', vaultId, prompts.map((n) => `${n.id}:${n.version}`).join(',')],
    queryFn: () =>
      loadPromptRows(prompts, {
        local: async (id) => (await engine?.readNote(vaultId, id))?.note.body,
        fetch: rest.offline ? undefined : (ids) => api.notesBatch(vaultId, ids),
      }),
    networkMode: 'always',
    // Keep the list while a changed prompt reloads; never show another vault's.
    placeholderData: (prev, prevQ) => (prevQ?.queryKey[1] === vaultId ? prev : undefined),
  });
  const rows = q.data && sortPrompts(q.data, { pinned: pins, recent });
  return (
    <PromptLibrary
      {...rest}
      rows={rows}
      error={q.error}
      noteCount={notes.length - prompts.length}
    />
  );
}
