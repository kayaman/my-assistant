import type { NoteMeta, TasksRes, VaultTask } from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, NotFoundError, type TaskFilter } from '../api';
import { type MessageKey, t, useT } from '../i18n';
import { groupTasks, toggleVaultTask } from '../tasks';

const FILTERS: { id: TaskFilter; label: MessageKey }[] = [
  { id: 'open', label: 'sidebar.tasks.open' },
  { id: 'done', label: 'sidebar.tasks.done' },
  { id: 'all', label: 'sidebar.tasks.all' },
];

export const taskKey = (t: Pick<VaultTask, 'noteId' | 'line'>) => `${t.noteId}:${t.line}`;

export function TaskList({
  tasks,
  error,
  filter,
  canEdit,
  stale,
  busy,
  onFilter,
  onToggle,
  onOpen,
}: {
  tasks: VaultTask[] | undefined;
  error: unknown;
  filter: TaskFilter;
  canEdit: boolean;
  /** The last tick found the note changed; the list has been refetched. */
  stale: boolean;
  busy: ReadonlySet<string>;
  onFilter: (f: TaskFilter) => void;
  onToggle: (t: VaultTask) => void;
  onOpen: (t: VaultTask) => void;
}) {
  const { tx } = useT();
  const groups = tasks ? groupTasks(tasks) : [];
  return (
    <section className="view-page" aria-labelledby="tasks-h">
      <header className="view-head">
        <h1 id="tasks-h">{t('sidebar.tasks')}</h1>
        <fieldset className="seg">
          <legend className="sr-only">{t('sidebar.tasks.show')}</legend>
          {FILTERS.map((f) => (
            <label key={f.id} className="seg-opt">
              <input
                type="radio"
                name="task-filter"
                value={f.id}
                checked={filter === f.id}
                onChange={() => onFilter(f.id)}
              />
              <span>{t(f.label)}</span>
            </label>
          ))}
        </fieldset>
      </header>
      <p className="view-intro">
        {tx('sidebar.tasks.intro', { code: <code>- [ ]</code> })}
        {!canEdit && ` ${t('sidebar.tasks.readOnly')}`}
      </p>
      {stale && (
        <p className="view-warning" role="status">
          {t('sidebar.tasks.stale')}
        </p>
      )}
      {error ? (
        <p className="panel-note" role="alert">
          {t('sidebar.tasks.loadError', { error: String(error) })}
        </p>
      ) : !tasks ? (
        <p className="panel-note">{t('common.loading')}</p>
      ) : groups.length === 0 ? (
        <p className="view-empty">
          {filter === 'open'
            ? t('sidebar.tasks.noOpen')
            : filter === 'done'
              ? t('sidebar.tasks.noDone')
              : t('sidebar.tasks.none')}
        </p>
      ) : (
        <ul className="task-groups">
          {groups.map((g) => (
            <li key={g.noteId} className="task-group">
              <h2>
                {g.title}
                {g.path.includes('/') && <small> {g.path.slice(0, g.path.lastIndexOf('/'))}</small>}
              </h2>
              <ul className="task-list">
                {g.tasks.map((task) => (
                  <li key={taskKey(task)} className={task.done ? 'task done' : 'task'}>
                    <input
                      type="checkbox"
                      checked={task.done}
                      disabled={!canEdit || busy.has(taskKey(task))}
                      aria-label={
                        task.done
                          ? t('sidebar.tasks.markUndone', { text: task.text })
                          : t('sidebar.tasks.markDone', { text: task.text })
                      }
                      onChange={() => onToggle(task)}
                    />
                    <button type="button" className="task-text" onClick={() => onOpen(task)}>
                      {task.text || <em>{t('sidebar.tasks.empty')}</em>}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The vault's tasks (route /v/<id>/tasks). Ticking edits the note; viewers only look. */
export function TasksView({
  vaultId,
  canEdit,
  onMeta,
  onOpen,
  notify,
}: {
  vaultId: string;
  canEdit: boolean;
  onMeta: (meta: NoteMeta) => void;
  /** Open the note with the cursor on that line. */
  onOpen: (noteId: string, line: number) => void;
  notify: (text: string) => void;
}) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<TaskFilter>('open');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const key = ['tasks', vaultId, filter] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.tasks(vaultId, filter) });

  const toggle = async (task: VaultTask) => {
    if (!canEdit) return;
    const k = taskKey(task);
    setBusy((b) => new Set(b).add(k));
    setStale(false);
    try {
      const r = await toggleVaultTask(api, vaultId, task);
      if (r.kind === 'stale') {
        setStale(true);
        await qc.invalidateQueries({ queryKey: ['tasks', vaultId] });
      } else if (r.kind === 'unchanged') {
        // Someone else already did it: show the note's state and catch the list up.
        qc.setQueryData<TasksRes>(key, (res) =>
          res
            ? {
                tasks: res.tasks.map((x) => (taskKey(x) === k ? { ...x, done: r.done } : x)),
              }
            : res,
        );
        void qc.invalidateQueries({ queryKey: ['note', vaultId, task.noteId] });
        await qc.invalidateQueries({ queryKey: ['tasks', vaultId] });
      } else {
        onMeta(r.meta);
        void qc.invalidateQueries({ queryKey: ['note', vaultId, task.noteId] });
        // The server's list catches up a few seconds later; show the tick now.
        qc.setQueryData<TasksRes>(key, (res) =>
          res
            ? {
                tasks: res.tasks.map((x) => (taskKey(x) === k ? { ...x, done: r.done } : x)),
              }
            : res,
        );
      }
    } catch (e) {
      if (e instanceof NotFoundError) {
        setStale(true);
        await qc.invalidateQueries({ queryKey: ['tasks', vaultId] });
      } else
        notify(
          t('sidebar.tasks.updateError', {
            error: e instanceof Error ? e.message : String(e),
          }),
        );
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(k);
        return n;
      });
    }
  };

  return (
    <TaskList
      tasks={q.data?.tasks}
      error={q.error}
      filter={filter}
      canEdit={canEdit}
      stale={stale}
      busy={busy}
      onFilter={(f) => {
        setFilter(f);
        setStale(false);
      }}
      onToggle={(task) => void toggle(task)}
      onOpen={(task) => onOpen(task.noteId, task.line)}
    />
  );
}
