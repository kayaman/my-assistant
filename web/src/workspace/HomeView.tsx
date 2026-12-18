import { isPromptPath, type NoteMeta } from '@notes/core';
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../ui/Icon';
import { skillNotes } from './skillRows';

/** How many notes each list on the dashboard shows. */
export const HOME_LIST = 6;

/**
 * The prompts the dashboard offers first, at most `limit`. `recentIds` is this device's
 * recently opened notes, newest first; `pinnedIds` the user's pins.
 */
export function homePrompts(
  prompts: readonly NoteMeta[],
  recentIds: readonly string[],
  pinnedIds: ReadonlySet<string>,
  limit = HOME_LIST,
): NoteMeta[] {
  // TODO(you): rank the prompts for the home screen. Baseline: the most recently edited.
  void recentIds;
  void pinnedIds;
  return [...prompts].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

/** The user's AI client connections, as far as Home needs them. */
export type HomeConnection = {
  /** Waiting for the user's approval. */
  pending: number;
  /** When the newest pending request came in (ISO). */
  pendingSince?: string;
  approved: number;
};

/** Counts the connections list for Home: pending first, approved second. */
export function homeConnection(
  connections: readonly { status: string; createdAt: string }[],
): HomeConnection {
  const pending = connections.filter((c) => c.status === 'pending');
  return {
    pending: pending.length,
    pendingSince: pending
      .map((c) => c.createdAt)
      .sort()
      .at(-1),
    approved: connections.filter((c) => c.status === 'approved').length,
  };
}

export type HomeViewProps = {
  vaultName: string;
  notes: readonly NoteMeta[];
  pinned: readonly NoteMeta[];
  /** This device's recently opened notes, newest first. */
  recent: readonly NoteMeta[];
  canEdit: boolean;
  offline: boolean;
  /** Set when Claude can be connected (the MCP server is configured). */
  onConnect?: () => void;
  /** The user's AI connections; undefined while unknown (loading, offline, failed). */
  connection?: HomeConnection;
  /** Formats `pendingSince` ("5 minutes ago"). */
  ago?: (iso: string) => string;
  onOpen: (noteId: string) => void;
  onNewNote: () => void;
  onNewPrompt: () => void;
  onNewSkill: () => void;
  onDaily?: () => void;
  onSearch: () => void;
  onView: (view: 'prompts' | 'skills' | 'tasks') => void;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function greeting(now: Date): string {
  const h = now.getHours();
  return h < 5
    ? 'Good evening'
    : h < 12
      ? 'Good morning'
      : h < 18
        ? 'Good afternoon'
        : 'Good evening';
}

function Action(p: {
  icon: IconName;
  label: string;
  /** Its keyboard shortcut, shown on hover: "Ctrl K" (aria-keyshortcuts takes `keys`). */
  hint?: string;
  keys?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="home-action"
      onClick={p.onClick}
      title={p.hint ? `${p.label} (${p.hint})` : undefined}
      aria-keyshortcuts={p.keys}
    >
      <Icon name={p.icon} size={18} />
      <span className="home-action-label">{p.label}</span>
    </button>
  );
}

function NoteList(p: {
  id: string;
  title: string;
  icon: IconName;
  notes: readonly NoteMeta[];
  empty: string;
  more?: { label: string; onClick: () => void };
  onOpen: (id: string) => void;
}) {
  return (
    <section className={`home-card ${p.id}`} aria-labelledby={p.id}>
      <header className="home-card-head">
        <h2 id={p.id}>{p.title}</h2>
        {p.more && (
          <button type="button" className="btn-link" onClick={p.more.onClick}>
            {p.more.label}
          </button>
        )}
      </header>
      {p.notes.length === 0 ? (
        <p className="home-empty">{p.empty}</p>
      ) : (
        <ul className="home-list">
          {p.notes.map((n) => {
            const folder = n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '';
            return (
              <li key={n.id}>
                <button type="button" className="home-row" onClick={() => p.onOpen(n.id)}>
                  <span className="home-tile" aria-hidden="true">
                    <Icon name={p.icon} size={16} />
                  </span>
                  <span className="home-row-title">{n.title}</span>
                  {folder && <small>{folder}</small>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A library's home: quick actions, then pinned, recent, prompts and skills at a glance. */
export function HomeView(p: HomeViewProps & { now?: Date; children?: ReactNode }) {
  const prompts = p.notes.filter((n) => isPromptPath(n.path));
  const skills = skillNotes(p.notes);
  const noteCount = p.notes.length - prompts.length - skills.length;
  const pinnedIds = new Set(p.pinned.map((n) => n.id));
  const top = homePrompts(
    prompts,
    p.recent.map((n) => n.id),
    pinnedIds,
  );
  const waiting = p.onConnect && p.connection && p.connection.pending > 0 ? p.connection : null;
  // Once an AI client is connected, Home stops suggesting it.
  const suggestConnect = p.onConnect && !waiting && !(p.connection && p.connection.approved > 0);
  return (
    <section className="view-page home" aria-labelledby="home-h">
      <header className="view-head">
        <h1 id="home-h">{greeting(p.now ?? new Date())}</h1>
      </header>
      <p className="view-intro">
        {p.vaultName}: {plural(noteCount, 'note')}, {plural(prompts.length, 'prompt')},{' '}
        {plural(skills.length, 'skill')}.
      </p>

      {waiting && (
        <aside className="home-attention" role="status" aria-labelledby="home-waiting">
          <span className="home-tile home-tile-lg" aria-hidden="true">
            <Icon name="link" size={20} />
          </span>
          <div>
            <h2 id="home-waiting">
              {waiting.pending === 1
                ? 'An AI client is waiting for your approval'
                : `${waiting.pending} AI clients are waiting for your approval`}
            </h2>
            <p>
              {waiting.pendingSince && p.ago ? `Requested ${p.ago(waiting.pendingSince)}. ` : ''}
              Approve it if you just connected Claude or ChatGPT yourself; revoke it if you didn’t.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={p.onConnect}
            disabled={p.offline}
          >
            Review
          </button>
        </aside>
      )}

      <div className="home-actions">
        {p.canEdit && <Action icon="prompt" label="New prompt" onClick={p.onNewPrompt} />}
        {p.canEdit && <Action icon="notePlus" label="New note" onClick={p.onNewNote} />}
        {p.canEdit && <Action icon="skill" label="New skill" onClick={p.onNewSkill} />}
        {p.canEdit && p.onDaily && (
          <Action icon="calendar" label="Today’s note" onClick={p.onDaily} />
        )}
        <Action
          icon="search"
          label="Find anything"
          hint="Ctrl K"
          keys="Control+K Meta+K"
          onClick={p.onSearch}
        />
        <Action icon="check" label="Tasks" onClick={() => p.onView('tasks')} />
      </div>

      <div className="home-grid">
        {p.pinned.length > 0 && (
          <NoteList
            id="home-pinned"
            title="Pinned"
            icon="pin"
            notes={p.pinned.slice(0, HOME_LIST)}
            empty=""
            onOpen={p.onOpen}
          />
        )}
        <NoteList
          id="home-recent"
          title="Recent"
          icon="list"
          notes={p.recent.slice(0, HOME_LIST)}
          empty="Notes you open show up here."
          onOpen={p.onOpen}
        />
        <NoteList
          id="home-prompts"
          title="Prompts"
          icon="prompt"
          notes={top}
          empty={p.canEdit ? 'No prompts yet: make one with New prompt.' : 'No prompts yet.'}
          more={{ label: 'All prompts', onClick: () => p.onView('prompts') }}
          onOpen={p.onOpen}
        />
        <NoteList
          id="home-skills"
          title="Skills"
          icon="skill"
          notes={skills.slice(0, HOME_LIST).map((s) => ({
            ...s,
            // A skill is known by its folder, not by "SKILL".
            title: s.path.split('/').at(-2) ?? s.title,
            path: '',
          }))}
          empty={p.canEdit ? 'No skills yet: make one with New skill.' : 'No skills yet.'}
          more={{ label: 'All skills', onClick: () => p.onView('skills') }}
          onOpen={p.onOpen}
        />
      </div>

      {suggestConnect && (
        <aside className="home-card home-connect">
          <span className="home-tile home-tile-lg" aria-hidden="true">
            <Icon name="link" size={20} />
          </span>
          <div>
            <h2>Use your prompts in Claude and ChatGPT</h2>
            <p className="home-empty">
              Connect this library once, then ask for any prompt or skill by name.
            </p>
          </div>
          <button type="button" className="btn" onClick={p.onConnect} disabled={p.offline}>
            How to connect
          </button>
        </aside>
      )}
      {p.children}
    </section>
  );
}
