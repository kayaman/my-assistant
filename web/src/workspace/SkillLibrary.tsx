import { filterSkills, isSkillPath, MAX_SKILLS, type SkillRow, type Tree } from '@notes/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import type { SyncEngine } from '../offline/sync';
import { OFFLINE_HINT } from '../offline/ui';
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The vault's skills (Skills/<dir>/SKILL.md), like the prompt library: a filter, one row per
 * skill with its description and file count, a warning chip when Claude would refuse its
 * frontmatter, and a download for Claude. Pure: the rows come from SkillLibraryView.
 */
export function SkillLibrary(p: SkillLibraryProps) {
  const [query, setQuery] = useState('');
  const shown = p.rows ? filterSkills(p.rows, query) : [];
  const total = p.rows?.length ?? 0;
  return (
    <section className="view-page prompt-library skill-library" aria-labelledby="skills-h">
      <header className="view-head">
        <h1 id="skills-h">Skills</h1>
        {total > 0 && (
          <input
            type="search"
            className="prompt-filter"
            aria-label="Filter skills"
            placeholder="Filter skills…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        {p.canEdit && total > 0 && (
          <button type="button" className="btn btn-primary" onClick={p.onNewSkill}>
            New skill
          </button>
        )}
      </header>
      {total > 0 && (
        <p className="view-intro">
          {plural(total, 'skill')} in {p.vaultName}. Claude uses one when your request matches its
          description; download one to upload it to Claude.
          {total > MAX_SKILLS && ` Claude sees the first ${MAX_SKILLS}.`}
        </p>
      )}
      {p.error ? (
        <p className="panel-note" role="alert">
          Couldn’t load the skills. {String(p.error)}
        </p>
      ) : !p.rows ? (
        <p className="panel-note">Loading…</p>
      ) : total === 0 ? (
        <div className="prompt-empty">
          <h2>{p.canEdit ? 'Make your first skill' : 'No skills here yet'}</h2>
          <p>
            A skill teaches Claude one kind of task: a <code>SKILL.md</code> with a name, a
            description of when to use it, and the steps. Notes and files in its folder come with
            it. Claude finds it through the connector, or download it and upload it to Claude.
          </p>
          {p.canEdit && (
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={p.onNewSkill}>
                New skill
              </button>
            </div>
          )}
        </div>
      ) : shown.length === 0 ? (
        <p className="view-empty">No skill matches “{query}”.</p>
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
                    {r.loaded ? r.description : p.offline ? 'Not on this device yet.' : '…'}
                  </span>
                  {r.problems.length > 0 && (
                    <span className="prompt-chips">
                      <span className="skill-warning" title={r.problems.join(' ')}>
                        Needs fixing<span className="sr-only">: {r.problems.join(' ')}</span>
                      </span>
                    </span>
                  )}
                </span>
                {r.files > 0 && (
                  <span className="prompt-row-files">
                    <Icon name="paperclip" size={14} />
                    {plural(r.files, 'file')}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="icon-btn skill-download"
                aria-label={`Download ${r.name} for Claude (.zip)`}
                title={p.offline ? OFFLINE_HINT : 'Download for Claude (.zip)'}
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
