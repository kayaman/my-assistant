import { filterSkills, isSkillPath, MAX_SKILLS, type SkillRow, type Tree } from '@notes/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { useT } from '../i18n';
import type { SyncEngine } from '../offline/sync';
import { offlineHint } from '../offline/ui';
import { Icon } from '../ui/Icon';
import { loadSkillRows } from './skillRows';

export type SkillLibraryProps = {
  vaultName: string;
  /** Undefined while loading. */
  rows: SkillRow[] | undefined;
  error?: unknown;
  canEdit: boolean;
  offline: boolean;
  onOpen: (noteId: string) => void;
  onNewSkill: () => void;
  /** "Download for Claude (.zip)": the skill folder, to upload to Claude. */
  onDownload: (row: SkillRow) => void;
};

/**
 * The vault's skills (Skills/<dir>/SKILL.md), like the prompt library: a filter, one row per
 * skill with its description and file count, a warning chip when Claude would refuse its
 * frontmatter, and a download for Claude. Pure: the rows come from SkillLibraryView.
 */
export function SkillLibrary(p: SkillLibraryProps) {
  const { t, tn, tx } = useT();
  const [query, setQuery] = useState('');
  const shown = p.rows ? filterSkills(p.rows, query) : [];
  const total = p.rows?.length ?? 0;
  return (
    <section className="view-page prompt-library skill-library" aria-labelledby="skills-h">
      <header className="view-head">
        <h1 id="skills-h">{t('dialogs.skills.heading')}</h1>
        {total > 0 && (
          <input
            type="search"
            className="prompt-filter"
            aria-label={t('dialogs.skills.filter')}
            placeholder={t('dialogs.skills.filterPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        {p.canEdit && total > 0 && (
          <button type="button" className="btn btn-primary" onClick={p.onNewSkill}>
            {t('dialogs.skills.new')}
          </button>
        )}
      </header>
      {total > 0 && (
        <p className="view-intro">
          {t('dialogs.skills.intro', {
            count: tn('dialogs.skills.count', total),
            library: p.vaultName,
          })}
          {total > MAX_SKILLS && t('dialogs.prompts.first', { n: MAX_SKILLS })}
        </p>
      )}
      {p.error ? (
        <p className="panel-note" role="alert">
          {t('dialogs.skills.loadFailed', { error: String(p.error) })}
        </p>
      ) : !p.rows ? (
        <p className="panel-note">{t('common.loading')}</p>
      ) : total === 0 ? (
        <div className="prompt-empty">
          <h2>{p.canEdit ? t('dialogs.skills.emptyEditor') : t('dialogs.skills.emptyViewer')}</h2>
          <p>{tx('dialogs.skills.emptyText', { file: <code>SKILL.md</code> })}</p>
          {p.canEdit && (
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={p.onNewSkill}>
                {t('dialogs.skills.new')}
              </button>
            </div>
          )}
        </div>
      ) : shown.length === 0 ? (
        <p className="view-empty">{t('dialogs.skills.noMatch', { query })}</p>
      ) : (
        <ul className="prompt-rows">
          {shown.map((r) => (
            <li key={r.id} className="skill-row-li">
              <button type="button" className="prompt-row" onClick={() => p.onOpen(r.id)}>
                <Icon name="skill" />
                <span className="prompt-row-main">
                  <span className="prompt-row-title">
                    {r.name}
                    {r.dir !== r.name && <small> {r.dir}</small>}
                  </span>
                  <span className="prompt-row-desc">
                    {r.loaded ? r.description : p.offline ? t('dialogs.prompts.notOnDevice') : '…'}
                  </span>
                  {r.problems.length > 0 && (
                    <span className="prompt-chips">
                      <span className="skill-warning" title={r.problems.join(' ')}>
                        {t('dialogs.skills.needsFixing')}
                        <span className="sr-only">: {r.problems.join(' ')}</span>
                      </span>
                    </span>
                  )}
                </span>
                {r.files > 0 && (
                  <span className="prompt-row-files">
                    <Icon name="paperclip" size={14} />
                    {tn('dialogs.prompts.files', r.files)}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="icon-btn skill-download"
                aria-label={t('dialogs.skills.downloadAria', { name: r.name })}
                title={p.offline ? offlineHint() : t('dialogs.skills.download')}
                disabled={p.offline}
                onClick={() => p.onDownload(r)}
              >
                <Icon name="download" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Skills view of one vault (/v/<id>/skills), with its rows loaded. */
export function SkillLibraryView({
  vaultId,
  tree,
  engine,
  ...rest
}: Omit<SkillLibraryProps, 'rows' | 'error'> & {
  vaultId: string;
  tree: Pick<Tree, 'notes' | 'files'>;
  engine: SyncEngine | null;
}) {
  // Everything under Skills/: a SKILL.md saved or synced bumps its version, and a file added
  // or moved changes a skill's file list; either changes the key.
  const inSkills = [
    ...tree.notes.filter((n) => isSkillPath(n.path)).map((n) => `${n.id}:${n.version}:${n.path}`),
    ...(tree.files ?? [])
      .filter((f) => isSkillPath(`${f.folder}/${f.name}`))
      .map((f) => `${f.id}:${f.folder}/${f.name}`),
  ].join(',');
  const q = useQuery({
    queryKey: ['skill-rows', vaultId, inSkills],
    queryFn: () =>
      loadSkillRows(tree, {
        local: async (id) => (await engine?.readNote(vaultId, id))?.note.body,
        fetch: rest.offline ? undefined : (ids) => api.notesBatch(vaultId, ids),
      }),
    networkMode: 'always',
    // Keep the list while a changed skill reloads; never show another vault's.
    placeholderData: (prev, prevQ) => (prevQ?.queryKey[1] === vaultId ? prev : undefined),
  });
  return <SkillLibrary {...rest} rows={q.data} error={q.error} />;
}
