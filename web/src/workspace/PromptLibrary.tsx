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
import { useT } from '../i18n';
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

/** The vault's prompts: its home screen. Pure: the rows come from PromptLibraryView. */
export function PromptLibrary(p: PromptLibraryProps) {
  const { t, tn, tx } = useT();
  const [query, setQuery] = useState('');
  const shown = p.rows ? filterPrompts(p.rows, query) : [];
  const total = p.rows?.length ?? 0;
  return (
    <section className="view-page prompt-library" aria-labelledby="prompts-h">
      <header className="view-head">
        <h1 id="prompts-h">{t('dialogs.prompts.heading')}</h1>
        {total > 0 && (
          <input
            type="search"
            className="prompt-filter"
            aria-label={t('dialogs.prompts.filter')}
            placeholder={t('dialogs.prompts.filterPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        {p.canEdit && total > 0 && p.newButton !== false && (
          <button type="button" className="btn btn-primary" onClick={p.onNewPrompt}>
            {t('dialogs.prompts.new')}
          </button>
        )}
      </header>
      {total > 0 && (
        <p className="view-intro">
          {t('dialogs.prompts.intro', {
            count: tn('dialogs.prompts.count', total),
            library: p.vaultName,
          })}
          {total > MAX_PROMPTS && t('dialogs.prompts.first', { n: MAX_PROMPTS })}
        </p>
      )}
      {p.error ? (
        <p className="panel-note" role="alert">
          {t('dialogs.prompts.loadFailed', { error: String(p.error) })}
        </p>
      ) : !p.rows ? (
        <p className="panel-note">{t('common.loading')}</p>
      ) : total === 0 ? (
        <div className="prompt-empty">
          <h2>{p.canEdit ? t('dialogs.prompts.emptyEditor') : t('dialogs.prompts.emptyViewer')}</h2>
          <p>{tx('dialogs.prompts.emptyText', { code: <code>{'{{topic}}'}</code> })}</p>
          <div className="empty-actions">
            {p.canEdit && (
              <button type="button" className="btn btn-primary" onClick={p.onNewPrompt}>
                {t('dialogs.prompts.new')}
              </button>
            )}
            {p.noteCount > 0 && (
              <button type="button" className="btn" onClick={p.onGoToNote}>
                {t('dialogs.prompts.goToNote')}
              </button>
            )}
          </div>
          <figure className="prompt-example">
            <figcaption>{t('dialogs.prompts.example')}</figcaption>
            <span className="prompt-row-title">{t('dialogs.prompts.exampleTitle')}</span>
            <p>
              {tx('dialogs.prompts.exampleText', {
                topic: <span className="prompt-example-blank">{'{{topic}}'}</span>,
              })}
            </p>
          </figure>
          {p.noteCount > 0 && (
            <p className="prompt-notes">{tn('dialogs.prompts.notes', p.noteCount)}</p>
          )}
        </div>
      ) : shown.length === 0 ? (
        <p className="view-empty">{t('dialogs.prompts.noMatch', { query })}</p>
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
                    {r.loaded ? r.description : p.offline ? t('dialogs.prompts.notOnDevice') : '…'}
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
                    {tn('dialogs.prompts.files', r.files.length)}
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
