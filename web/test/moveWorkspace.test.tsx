// @vitest-environment jsdom
/** M12: Move to folder…, Rename folder… and drag-and-drop, wired through the workspace. */
import type { Job, Me, Note, NoteMeta, Tree } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NotFoundError, PathTakenError } from '../src/api';
import type { NoteEvent, SyncStatus } from '../src/offline/sync';
import { OFFLINE_HINT } from '../src/offline/ui';
import { vs } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fake = vi.hoisted(() => ({
  engine: undefined as unknown,
  status: undefined as unknown,
  me: undefined as unknown,
  moveFolder: undefined as unknown,
  job: undefined as unknown,
}));

vi.mock('../src/offline/useSync', () => ({
  useSyncEngine: () => fake.engine,
  useSyncStatus: () => fake.status,
}));
vi.mock('../src/editor/Editor', () => ({
  Editor: ({ initialDoc }: { initialDoc: string }) => <pre>{initialDoc}</pre>,
}));
vi.mock('../src/api', async (orig) => {
  const real = await orig<typeof import('../src/api')>();
  const api = new Proxy(
    {},
    {
      get: (_t, name) => {
        if (name === 'tags') return async () => ({ tags: [] });
        if (name === 'backlinks') return async () => ({ notes: [] });
        if (name === 'listFiles') return async () => ({ files: [] });
        if (name === 'me') return async () => fake.me;
        if (name === 'moveFolder') return fake.moveFolder;
        if (name === 'job') return fake.job;
        return async () => {
          throw new Error(`api.${String(name)} isn't expected here`);
        };
      },
    },
  );
  return { ...real, api };
});

const { Workspace } = await import('../src/workspace/Workspace');

const meta = (id: string, path: string, version = 3): NoteMeta => ({
  id,
  path,
  title: path.replace(/\.md$/, '').split('/').pop() ?? '',
  tags: [],
  version,
  updatedAt: '2026-12-10T10:00:00Z',
  updatedBy: 'u',
});
const note = (m: NoteMeta, body = 'hello'): Note => ({ ...m, body });

const me: Me = {
  user: { id: 'u', email: 'a@b.c', name: 'A B' },
  vaults: [vs('v', 'Personal', 'owner')],
} as Me;

type Listener = (e: NoteEvent) => void;

function fakeEngine(online = true) {
  const tree: Tree = {
    folders: ['Archive', 'Empty', 'Work'],
    notes: [meta('n1', 'Plan.md'), meta('n2', 'Work/Other.md')],
  };
  const listeners = new Set<Listener>();
  const status: SyncStatus = { online, syncing: false, pending: 0, lastSyncedAt: 1 };
  const find = (id: string) => tree.notes.find((n) => n.id === id) ?? meta(id, 'X.md');
  const engine = {
    online,
    status,
    tree,
    subscribe: () => () => {},
    sync: vi.fn(async () => {}),
    readTree: vi.fn(async () => tree),
    onTree: () => () => {},
    onNote: (l: Listener) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit: (e: NoteEvent) => {
      for (const l of listeners) l(e);
    },
    resolve: (_v: string, id: string) => id,
    loadNote: vi.fn(async (_v: string, id: string) => ({ note: note(find(id)), pending: false })),
    readNote: vi.fn(async (_v: string, id: string) => ({ note: note(find(id)), pending: false })),
    failedFor: vi.fn(async () => []),
    failedFolders: vi.fn(async () => []),
    save: vi.fn(async () => ({ kind: 'queued' })),
    move: vi.fn(async (_v: string, id: string, version: number, path: string) => ({
      kind: 'moved',
      meta: { ...meta(id, path), version: version + 1 },
    })),
    trash: vi.fn(),
    hasUnsentText: vi.fn(async () => false),
    blocked: vi.fn(async () => false),
    heldFiles: vi.fn(async () => new Set<string>()),
    pinnedFolders: vi.fn(async (): Promise<string[]> => []),
    onFiles: () => () => {},
    localFile: vi.fn(async () => undefined),
    applyFiles: vi.fn(async () => {}),
    setPinned: vi.fn(async () => {}),
    // M12
    flush: vi.fn(async () => true),
    folderMoved: vi.fn(async (_v: string, from: string, to: string) => {
      tree.folders = tree.folders.map((f) => (f === from ? to : f));
      tree.notes = tree.notes.map((n) =>
        n.path.startsWith(`${from}/`)
          ? { ...n, path: to + n.path.slice(from.length), version: n.version + 1 }
          : n,
      );
    }),
  };
  return engine;
}
type Engine = ReturnType<typeof fakeEngine>;

const job = (status: Job['status'], extra: Partial<Job> = {}): Job => ({
  id: 'j1',
  kind: 'move',
  status,
  createdAt: '',
  from: 'Work',
  to: 'Archive/Work',
  ...extra,
});

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  localStorage.clear();
  sessionStorage.clear();
  // M13: a desktop-wide window, where the folder panel sits beside the columns.
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
  host = document.createElement('div');
  document.body.append(host);
  fake.moveFolder = vi.fn(async () => ({ job: job('queued') }));
  fake.job = vi.fn(async () => ({
    job: job('done', { stats: { notes: 1, files: 0, skipped: 0, renamed: 0 } }),
  }));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};

async function render(engine: Engine, path = '/v/v') {
  fake.engine = engine;
  fake.status = engine.status;
  fake.me = me;
  history.replaceState(null, '', path);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={qc}>
        <Workspace me={me} onSignOut={() => {}} />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')];
const byText = (text: string) => buttons().find((b) => b.textContent?.trim().startsWith(text));
const byLabel = (label: string) => buttons().find((b) => b.getAttribute('aria-label') === label);
const toast = () => document.querySelector('.toast')?.textContent ?? '';
const chip = () => document.querySelector('.sync-chip')?.textContent ?? '';
const dialog = () => document.querySelector('dialog');

async function click(b: HTMLElement | undefined | null) {
  if (!b) throw new Error('no such button');
  await act(async () => b.click());
  await settle();
}

async function choose(folder: string) {
  const select = dialog()?.querySelector('select');
  if (!select) throw new Error('no folder picker');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
      select,
      folder,
    );
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function type(value: string) {
  const input = dialog()?.querySelector('input');
  if (!input) throw new Error('no field');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submit() {
  await act(async () => dialog()?.querySelector('form')?.requestSubmit());
  await settle();
}

async function folderAction(folder: string, label: string) {
  await click(byLabel(`Actions for folder ${folder}`));
  return byText(label);
}

async function fire(el: Element | null | undefined, type: string) {
  if (!el) throw new Error(`nothing to ${type}`);
  await act(async () => {
    el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  });
}

describe('notes: Move to folder…', () => {
  it('sits next to Move or rename… in the note menu, and moves the open note', async () => {
    const engine = fakeEngine();
    await render(engine, '/v/v/n/n1');
    await click(byLabel('Note actions'));
    const labels = [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    const i = labels.indexOf('Move or rename…');
    expect(labels[i + 1]).toBe('Move to folder…');
    await click(byText('Move to folder…'));
    expect(dialog()?.textContent).toContain('Move “Plan”');
    await choose('Work');
    await submit();
    expect(engine.move).toHaveBeenCalledWith('v', 'n1', 3, 'Work/Plan.md');
    expect(dialog()).toBeNull();
    expect(toast()).toContain('Moved “Plan” to Work.');
  });

  it('works offline (note moves are queued)', async () => {
    const engine = fakeEngine(false);
    engine.move.mockResolvedValue({ kind: 'queued' } as never);
    await render(engine, '/v/v/n/n1');
    await click(byLabel('Note actions'));
    expect(byText('Move to folder…')?.disabled).toBe(false);
  });

  it('a tree row’s menu moves that note', async () => {
    const engine = fakeEngine();
    await render(engine);
    await click(byLabel('Folder Work'));
    await click(byLabel('Actions for note Other'));
    await click(byText('Move to folder…'));
    await choose('');
    await submit();
    expect(engine.move).toHaveBeenCalledWith('v', 'n2', 3, 'Other.md');
    expect(toast()).toContain('Moved “Other” to Library root.');
  });

  it('dragging a note onto a folder moves it through sync.move', async () => {
    const engine = fakeEngine(false);
    engine.move.mockResolvedValue({ kind: 'queued' } as never);
    await render(engine);
    const row = [...document.querySelectorAll('.tree a.tree-row.note')].find(
      (a) => a.textContent === 'Plan',
    );
    await fire(row, 'dragstart');
    const target = byLabel('Folder Archive')?.closest('.tree-row');
    await fire(target, 'dragover');
    await fire(target, 'drop');
    await settle();
    expect(engine.move).toHaveBeenCalledWith('v', 'n1', 3, 'Archive/Plan.md');
  });

  it('a name taken in the target folder is explained', async () => {
    const engine = fakeEngine();
    engine.move.mockRejectedValue(new PathTakenError(409, 'path_taken'));
    await render(engine);
    await click(byLabel('Folder Work'));
    await click(byLabel('Actions for note Other'));
    await click(byText('Move to folder…'));
    await choose('Archive');
    await submit();
    expect(dialog()?.textContent).toContain('There’s already a note at “Archive/Other”.');
  });
});

describe('folders: Move to folder… and Rename folder…', () => {
  it('are disabled offline with the offline hint', async () => {
    await render(fakeEngine(false));
    await click(byLabel('Actions for folder Work'));
    for (const label of ['Rename folder…', 'Move to folder…']) {
      const item = byText(label);
      expect(item?.disabled).toBe(true);
      expect(item?.title).toBe(OFFLINE_HINT);
    }
  });

  it('moves a folder: flush, start the job, poll, then refresh and remap pins', async () => {
    const engine = fakeEngine();
    let finish: (j: Job) => void = () => {};
    fake.job = vi.fn(() => new Promise<{ job: Job }>((r) => (finish = (j) => r({ job: j }))));
    await render(engine, '/v/v/n/n2');
    await click(await folderAction('Work', 'Move to folder…'));
    expect(dialog()?.textContent).toContain('Move “Work”');
    const options = [...(dialog()?.querySelectorAll('option') ?? [])].map((o) => o.value);
    expect(options).toEqual(['', 'Archive', 'Empty']);
    await choose('Archive');
    await submit();
    expect(engine.flush).toHaveBeenCalledWith('v');
    expect(engine.flush.mock.invocationCallOrder[0]).toBeLessThan(
      (fake.moveFolder as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] ?? 0,
    );
    expect(fake.moveFolder).toHaveBeenCalledWith('v', 'Work', 'Archive/Work');
    expect(dialog()).toBeNull();
    expect(chip()).toBe('Moving folder…');
    // Folder moves wait while one runs.
    expect((await folderAction('Archive', 'Move to folder…'))?.disabled).toBe(true);

    await act(async () => finish(job('done')));
    await settle();
    expect(engine.folderMoved).toHaveBeenCalledWith('v', 'Work', 'Archive/Work');
    expect(chip()).toBe('Synced');
    expect(toast()).toContain('Moved “Work” to Archive.');
    // The open note was inside: a pull brings its new version, and the title follows.
    await act(async () =>
      engine.emit({
        kind: 'remote',
        vaultId: 'v',
        note: note(meta('n2', 'Archive/Work/Other.md', 4)),
      }),
    );
    await settle();
    expect(document.querySelector('.column.active .column-path')?.textContent).toContain('Archive');
  });

  it('renames a folder in place', async () => {
    const engine = fakeEngine();
    fake.job = vi.fn(async () => ({ job: job('done', { to: 'Jobs' }) }));
    await render(engine);
    await click(await folderAction('Work', 'Rename folder…'));
    expect(dialog()?.querySelector('input')?.value).toBe('Work');
    await type('Jobs');
    await submit();
    expect(fake.moveFolder).toHaveBeenCalledWith('v', 'Work', 'Jobs');
    expect(engine.folderMoved).toHaveBeenCalledWith('v', 'Work', 'Jobs');
    expect(toast()).toContain('Renamed “Work” to “Jobs”.');
  });

  it('dragging a folder onto another starts the move', async () => {
    const engine = fakeEngine();
    await render(engine);
    await fire(byLabel('Folder Work')?.closest('.tree-row'), 'dragstart');
    const target = byLabel('Folder Empty')?.closest('.tree-row');
    await fire(target, 'dragover');
    await fire(target, 'drop');
    await settle();
    expect(fake.moveFolder).toHaveBeenCalledWith('v', 'Work', 'Empty/Work');
    expect(toast()).toContain('Moved “Work” to Empty.');
  });

  it.each([
    [new PathTakenError(409, 'path_taken'), 'There’s already a folder or note at “Archive/Work”.'],
    [new NotFoundError(404, 'folder_not_found'), 'This folder no longer exists.'],
    [
      new ApiError(409, 'job_running'),
      'Another folder is being moved in this library. Try again when it’s done.',
    ],
    [new ApiError(400, 'invalid_path'), 'A folder can’t be moved into itself'],
  ])('a refused start stays in the dialog: %s', async (error, text) => {
    const engine = fakeEngine();
    fake.moveFolder = vi.fn(async () => {
      throw error;
    });
    await render(engine);
    await click(await folderAction('Work', 'Move to folder…'));
    await choose('Archive');
    await submit();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(text);
    expect(engine.folderMoved).not.toHaveBeenCalled();
  });

  it('does not start while offline changes are still waiting', async () => {
    const engine = fakeEngine();
    engine.flush.mockResolvedValue(false);
    await render(engine);
    await click(await folderAction('Work', 'Move to folder…'));
    await choose('Archive');
    await submit();
    expect(fake.moveFolder).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain('Some changes haven’t synced yet.');
  });

  it('a failed job is told, and the tree is refreshed', async () => {
    const engine = fakeEngine();
    fake.job = vi.fn(async () => ({ job: job('failed', { error: 'timeout' }) }));
    await render(engine);
    await click(await folderAction('Work', 'Move to folder…'));
    await choose('Archive');
    await submit();
    expect(engine.folderMoved).not.toHaveBeenCalled();
    expect(engine.sync).toHaveBeenCalled();
    expect(toast()).toContain('The folder couldn’t be moved (timeout). Try again later.');
    expect(chip()).toBe('Synced');
  });

  it('Try again on a failed move sends the same move again (the server resumes it)', async () => {
    const engine = fakeEngine();
    fake.job = vi
      .fn()
      .mockResolvedValueOnce({ job: job('failed', { error: 'timeout' }) })
      .mockResolvedValue({ job: job('done') });
    await render(engine);
    await click(await folderAction('Work', 'Move to folder…'));
    await choose('Archive');
    await submit();
    await click(byText('Try again'));
    expect(fake.moveFolder).toHaveBeenCalledTimes(2);
    expect(fake.moveFolder).toHaveBeenLastCalledWith('v', 'Work', 'Archive/Work');
    expect(engine.folderMoved).toHaveBeenCalledWith('v', 'Work', 'Archive/Work');
    expect(toast()).toContain('Moved “Work” to Archive.');
  });

  it('items left behind because their name was taken are told', async () => {
    const engine = fakeEngine();
    fake.job = vi.fn(async () => ({
      job: job('done', { stats: { notes: 3, files: 0, skipped: 2, renamed: 0 } }),
    }));
    await render(engine);
    await click(await folderAction('Work', 'Move to folder…'));
    await choose('Archive');
    await submit();
    expect(toast()).toContain(
      'Moved “Work” to Archive. 2 items stayed in “Work” because the name was taken.',
    );
  });
});
