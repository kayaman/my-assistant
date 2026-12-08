import type { Note, VaultTask } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WriteResult } from '../src/api';
import { groupTasks, toggleVaultTask } from '../src/tasks';
import { TaskList } from '../src/workspace/TasksView';

const t = (noteId: string, line: number, text: string, done = false): VaultTask => ({
  noteId,
  path: `${noteId.toUpperCase()}.md`,
  title: noteId.toUpperCase(),
  line,
  text,
  done,
});
const note = (body: string, version = 3): Note => ({
  id: 'a',
  path: 'A.md',
  title: 'A',
  tags: [],
  version,
  updatedAt: '',
  updatedBy: '',
  body,
});

function fakeApi(body: string, save: (b: string, v: number) => WriteResult) {
  const saves: { body: string; version: number }[] = [];
  return {
    saves,
    client: {
      getNote: async () => note(body),
      saveNote: async (_v: string, _n: string, version: number, req: { body: string }) => {
        saves.push({ body: req.body, version });
        return save(req.body, version);
      },
    },
  };
}
const saved = (version: number): WriteResult => ({
  kind: 'saved',
  meta: { ...note(''), version },
});

describe('toggling a task from the tasks view', () => {
  it('flips the line and saves with the version it read', async () => {
    const f = fakeApi('x\n- [ ] buy milk\n', () => saved(4));
    const r = await toggleVaultTask(f.client, 'v', t('a', 2, 'buy milk'));
    expect(r).toMatchObject({ kind: 'saved', done: true });
    expect(f.saves).toEqual([{ body: 'x\n- [x] buy milk\n', version: 3 }]);
  });

  it('does not untick a task someone else already ticked', async () => {
    // The list still shows it open, but the note already has it done.
    const f = fakeApi('x\n- [x] buy milk\n', () => saved(4));
    const r = await toggleVaultTask(f.client, 'v', t('a', 2, 'buy milk', false));
    expect(r).toEqual({ kind: 'unchanged', done: true });
    expect(f.saves).toEqual([]);
  });

  it('does not re-open a task someone else already unticked', async () => {
    const f = fakeApi('x\n- [ ] buy milk\n', () => saved(4));
    const r = await toggleVaultTask(f.client, 'v', t('a', 2, 'buy milk', true));
    expect(r).toEqual({ kind: 'unchanged', done: false });
    expect(f.saves).toEqual([]);
  });

  it('unticks a done task', async () => {
    const f = fakeApi('x\n- [x] buy milk\n', () => saved(4));
    const r = await toggleVaultTask(f.client, 'v', t('a', 2, 'buy milk', true));
    expect(r).toMatchObject({ kind: 'saved', done: false });
    expect(f.saves).toEqual([{ body: 'x\n- [ ] buy milk\n', version: 3 }]);
  });

  it('is stale when the line no longer holds that task', async () => {
    const f = fakeApi('x\n- [ ] something else\n', () => saved(4));
    expect(await toggleVaultTask(f.client, 'v', t('a', 2, 'buy milk'))).toEqual({
      kind: 'stale',
    });
    expect(f.saves).toEqual([]);
  });

  it('is stale when the save hits a version conflict', async () => {
    const f = fakeApi('- [ ] a', () => ({
      kind: 'conflict',
      conflict: { error: 'version_conflict', current: note('- [x] a', 4) },
    }));
    expect(await toggleVaultTask(f.client, 'v', t('a', 1, 'a'))).toEqual({ kind: 'stale' });
  });
});

describe('tasks list', () => {
  const tasks = [t('a', 1, 'one'), t('b', 4, 'two', true), t('a', 3, 'three')];

  it('groups tasks by note, keeping their order', () => {
    expect(groupTasks(tasks).map((g) => [g.noteId, g.tasks.map((x) => x.text)])).toEqual([
      ['a', ['one', 'three']],
      ['b', ['two']],
    ]);
  });

  const render = (canEdit: boolean) =>
    renderToStaticMarkup(
      <TaskList
        tasks={tasks}
        error={null}
        filter="all"
        canEdit={canEdit}
        stale={false}
        busy={new Set()}
        onFilter={() => {}}
        onToggle={() => {}}
        onOpen={() => {}}
      />,
    );

  it('shows Open/Done/All filters and a checkbox per task', () => {
    const html = render(true);
    for (const f of ['Open', 'Done', 'All']) expect(html).toContain(`>${f}<`);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).not.toMatch(/type="checkbox"[^>]*disabled/);
  });

  it('viewers cannot tick', () => {
    expect(render(false).match(/type="checkbox"[^>]*disabled=""/g)).toHaveLength(3);
  });

  it('explains a stale list', () => {
    const html = renderToStaticMarkup(
      <TaskList
        tasks={[]}
        error={null}
        filter="open"
        canEdit
        stale
        busy={new Set()}
        onFilter={() => {}}
        onToggle={() => {}}
        onOpen={() => {}}
      />,
    );
    expect(html).toContain('This list was out of date');
  });
});
