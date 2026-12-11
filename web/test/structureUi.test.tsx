// @vitest-environment jsdom
/** M11a: rename, move, delete and folders from the workspace, through the sync engine. */
import type { Me, Note, NoteMeta, Tree } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteEvent, SyncStatus } from '../src/offline/sync';
import { vs } from './fixtures';

// React's act() environment flag.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fake = vi.hoisted(() => ({
  engine: undefined as unknown,
  status: undefined as unknown,
  me: undefined as unknown,
  restore: undefined as unknown,
}));

vi.mock('../src/offline/useSync', () => ({
  useSyncEngine: () => fake.engine,
  useSyncStatus: () => fake.status,
}));
// CodeMirror needs layout jsdom doesn't have; the editor's text isn't under test here.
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
        if (name === 'members') return async () => ({ members: [] });
        if (name === 'me') return async () => fake.me;
        if (name === 'restoreTrashedNote') return fake.restore;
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
  updatedAt: '2026-12-09T10:00:00Z',
  updatedBy: 'u',
});
const note = (id: string, path: string, body = 'hello'): Note => ({ ...meta(id, path), body });

const me: Me = {
  user: { id: 'u', email: 'a@b.c', name: 'A B' },
  vaults: [vs('v', 'Personal', 'owner')],
} as Me;

type Listener = (e: NoteEvent) => void;

function fakeEngine(opts: { online?: boolean; tree?: Tree } = {}) {
  const tree: Tree = opts.tree ?? { folders: ['Empty'], notes: [meta('n1', 'Plan.md')] };
  const listeners = new Set<Listener>();
  const status: SyncStatus = { online: opts.online ?? false, syncing: false, pending: 0 };
  const engine = {
    online: status.online,
    status,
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
    loadNote: vi.fn(async (_v: string, id: string) => ({
      note: note(id, tree.notes.find((n) => n.id === id)?.path ?? 'X.md'),
      pending: false,
    })),
    readNote: vi.fn(
      async (_v: string, id: string): Promise<{ note: Note; pending: boolean } | undefined> => ({
        note: note(id, tree.notes.find((n) => n.id === id)?.path ?? 'X.md'),
        pending: false,
      }),
    ),
    failedFor: vi.fn(async () => []),
    failedFolders: vi.fn(
      async (): Promise<
        { vaultId: string; seq: number; kind: 'mkdir' | 'rmdir'; path: string }[]
      > => [],
    ),
    discardFailed: vi.fn(async (): Promise<Note | undefined> => undefined),
    save: vi.fn(async () => ({ kind: 'queued' })),
    create: vi.fn(),
    move: vi.fn(async () => ({ kind: 'queued' })),
    trash: vi.fn(async () => ({ kind: 'queued' })),
    undoTrash: vi.fn(async () => true),
    createFolder: vi.fn(async () => 'queued'),
    deleteFolder: vi.fn(async () => 'queued'),
    hasUnsentText: vi.fn(async () => false),
    blocked: vi.fn(async () => false),
    // M11b attachments kept offline: none here.
    heldFiles: vi.fn(async () => new Set<string>()),
    pinnedFolders: vi.fn(async (): Promise<string[]> => []),
    onFiles: () => () => {},
    localFile: vi.fn(async (): Promise<Blob | undefined> => undefined),
    applyFiles: vi.fn(async () => {}),
    setPinned: vi.fn(async () => {}),
  };
  return engine;
}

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
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};

async function render(engine: ReturnType<typeof fakeEngine>, path = '/v/v/n/n1', who = me) {
  fake.engine = engine;
  fake.status = engine.status;
  fake.me = who;
  history.replaceState(null, '', path);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={qc}>
        <Workspace me={who} onSignOut={() => {}} />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const button = (pred: (b: HTMLButtonElement) => boolean) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(pred);
const byText = (text: string) => button((b) => !!b.textContent?.trim().startsWith(text));
const byLabel = (label: string) => button((b) => b.getAttribute('aria-label') === label);

async function click(b: HTMLElement | undefined) {
  if (!b) throw new Error('no such button');
  await act(async () => b.click());
  await settle();
}

async function openNoteMenu() {
  await click(byLabel('Note actions'));
}

const toast = () => document.querySelector('.toast')?.textContent ?? '';

describe('structure changes offline', () => {
  it('offline Move or rename is enabled and calls engine.move', async () => {
    const engine = fakeEngine();
    await render(engine);
    await openNoteMenu();
    const item = byText('Move or rename…');
    expect(item?.disabled).toBe(false);
    await click(item);
    const input = document.querySelector<HTMLInputElement>('dialog input');
    if (!input) throw new Error('no path field');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(input, 'Archive/Plan');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.form?.requestSubmit();
    });
    await settle();
    expect(engine.move).toHaveBeenCalledWith('v', 'n1', 3, 'Archive/Plan.md');
    // The title field isn't locked offline either.
    expect(document.querySelector<HTMLInputElement>('input.note-title')?.readOnly).toBe(false);
  });

  it('notes created offline can be renamed and trashed; publish stays online-only', async () => {
    const engine = fakeEngine({ tree: { folders: [], notes: [meta('tmp-1', 'New.md', 0)] } });
    engine.status.online = true;
    engine.online = true;
    await render(engine, '/v/v/n/tmp-1');
    await openNoteMenu();
    expect(byText('Move or rename…')?.disabled).toBe(false);
    expect(byText('Move to trash')?.disabled).toBe(false);
    expect(button((b) => !!b.textContent?.startsWith('Publish to web'))?.disabled).toBe(true);
  });

  it('trash with unsent text asks first', async () => {
    const engine = fakeEngine();
    engine.hasUnsentText.mockResolvedValue(true);
    await render(engine);
    await openNoteMenu();
    await click(byText('Move to trash'));
    expect(engine.trash).not.toHaveBeenCalled();
    const dialog = document.querySelector('dialog');
    expect(dialog?.textContent).toContain('Delete this note?');
    expect(dialog?.textContent).toContain(
      'This note has changes that haven’t synced yet. Deleting it discards them.',
    );
    await click(byText('Move to trash'));
    expect(engine.trash).toHaveBeenCalledWith('v', 'n1', 3);
    expect(toast()).toContain('Moved “Plan” to the trash.');
    // Undo of a queued delete takes it back locally.
    await click(byText('Undo'));
    expect(engine.undoTrash).toHaveBeenCalledWith('v', 'n1');
  });

  it('trash without unsent text does not ask', async () => {
    const engine = fakeEngine();
    await render(engine);
    await openNoteMenu();
    await click(byText('Move to trash'));
    expect(document.querySelector('dialog')).toBeNull();
    expect(engine.trash).toHaveBeenCalledWith('v', 'n1', 3);
    expect(toast()).toContain('Moved “Plan” to the trash.');
  });

  it('own trash never flashes the note-missing message', async () => {
    const engine = fakeEngine();
    engine.status.online = true;
    engine.online = true;
    engine.trash.mockImplementation(async () => {
      engine.emit({ kind: 'gone', vaultId: 'v', noteId: 'n1' });
      await new Promise((r) => setTimeout(r, 0));
      return { kind: 'deleted' };
    });
    await render(engine);
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(toast()));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    await openNoteMenu();
    await click(byText('Move to trash'));
    watch.disconnect();
    expect(engine.trash).toHaveBeenCalled();
    expect(seen.some((t) => t.includes('no longer exists'))).toBe(false);
    expect(toast()).toContain('Moved “Plan” to the trash.');
  });

  it('a gone note from elsewhere still closes the open note', async () => {
    const engine = fakeEngine();
    await render(engine);
    await act(async () => engine.emit({ kind: 'gone', vaultId: 'v', noteId: 'n1' }));
    await settle();
    expect(toast()).toContain('That note no longer exists.');
    expect(location.pathname).toBe('/v/v');
  });

  it('undo of a note made offline that is already gone says so', async () => {
    const engine = fakeEngine({ tree: { folders: [], notes: [meta('tmp-1', 'New.md', 0)] } });
    engine.undoTrash.mockResolvedValue(false);
    await render(engine, '/v/v/n/tmp-1');
    await openNoteMenu();
    await click(byText('Move to trash'));
    await click(byText('Undo'));
    expect(engine.undoTrash).toHaveBeenCalledWith('v', 'tmp-1');
    expect(toast()).toContain('Couldn’t undo; the note was already removed.');
  });

  it('the open note follows a replayed move', async () => {
    const engine = fakeEngine();
    await render(engine);
    const loads = engine.loadNote.mock.calls.length;
    await act(async () =>
      engine.emit({ kind: 'moved', vaultId: 'v', noteId: 'n1', path: 'B.md', requested: 'B.md' }),
    );
    await settle();
    expect(document.querySelector<HTMLInputElement>('input.note-title')?.value).toBe('B');
    expect(engine.loadNote.mock.calls.length).toBeGreaterThan(loads);
  });

  it('blocked note shows the hint', async () => {
    const engine = fakeEngine();
    engine.blocked.mockResolvedValue(true);
    engine.failedFor.mockResolvedValue([
      { seq: 1, failed: { status: 400, code: 'invalid_path', message: '' }, body: 'hello' },
    ] as never);
    await render(engine);
    await openNoteMenu();
    const hint = 'Resolve this note’s unsent change first';
    for (const label of ['Move or rename…', 'Move to trash']) {
      const b = button((x) => !!x.textContent?.startsWith(label));
      expect(b?.disabled).toBe(true);
      expect(b?.title).toBe(hint);
    }
    const title = document.querySelector<HTMLInputElement>('input.note-title');
    expect(title?.readOnly).toBe(true);
    expect(title?.title).toBe(hint);
  });

  it('viewers get none of the structure actions', async () => {
    const engine = fakeEngine();
    await render(engine, '/v/v/n/n1', { ...me, vaults: [vs('v', 'Personal', 'viewer')] });
    await openNoteMenu();
    expect(byText('Move or rename…')).toBeUndefined();
    expect(byText('Move to trash')).toBeUndefined();
    expect(byLabel('New folder')).toBeUndefined();
  });

  it('kept event shows its toast copy', async () => {
    const engine = fakeEngine();
    await render(engine, '/v/v');
    await act(async () => engine.emit({ kind: 'kept', vaultId: 'v', note: note('n1', 'Plan.md') }));
    expect(toast()).toContain('“Plan” was changed on another device, so it was kept.');
  });

  it('a move saved under another name, a recreated note and a folder refusal are told', async () => {
    const engine = fakeEngine();
    await render(engine, '/v/v');
    await act(async () =>
      engine.emit({
        kind: 'moved',
        vaultId: 'v',
        noteId: 'n1',
        path: 'A/Plan 2.md',
        requested: 'A/Plan.md',
      }),
    );
    expect(toast()).toContain('“Plan” was saved as “Plan 2”, because that name was taken.');
    await act(async () =>
      engine.emit({ kind: 'moved', vaultId: 'v', noteId: 'n1', path: 'B.md', requested: 'B.md' }),
    );
    expect(toast()).not.toContain('B');
    await act(async () =>
      engine.emit({
        kind: 'recreated',
        vaultId: 'v',
        tempId: 'n9',
        note: note('n10', 'Gone.md'),
      }),
    );
    expect(toast()).toContain(
      '“Gone” was deleted on another device; your changes were saved as a new note.',
    );
    await act(async () =>
      engine.emit({
        kind: 'failed',
        vaultId: 'v',
        noteId: '',
        seq: 1,
        status: 400,
        message: 'bad',
      }),
    );
    expect(toast()).toContain('A folder change couldn’t sync.');
  });

  it('folders are created and deleted through the engine offline', async () => {
    const engine = fakeEngine();
    await render(engine, '/v/v');
    await click(byLabel('New'));
    const add = button((b) => b.textContent?.trim() === 'Folder…');
    expect(add?.disabled).toBe(false);
    await click(byLabel('Actions for folder Empty'));
    const del = byText('Delete folder…');
    expect(del?.disabled).toBe(false);
    await click(del);
    await click(byText('Delete folder'));
    expect(engine.deleteFolder).toHaveBeenCalledWith('v', 'Empty');
  });
});

describe('M11a final fixes', () => {
  it('undo of a note made offline whose create went restores it from the server trash', async () => {
    const engine = fakeEngine({ tree: { folders: [], notes: [meta('tmp-1', 'New.md', 0)] } });
    engine.undoTrash.mockResolvedValue(false);
    const restore = vi.fn(async () => meta('n7', 'New.md'));
    fake.restore = restore;
    await render(engine, '/v/v/n/tmp-1');
    await openNoteMenu();
    await click(byText('Move to trash'));
    // The create reached the server meanwhile, then the delete did: it is in the trash.
    engine.resolve = (_v: string, id: string) => (id === 'tmp-1' ? 'n7' : id);
    await click(byText('Undo'));
    expect(restore).toHaveBeenCalledWith('v', 'n7');
    expect(toast()).not.toContain('Couldn’t undo');
  });

  it('a pull of the open note keeps showing its pending move', async () => {
    const engine = fakeEngine();
    // Renamed offline while open: the editor holds no unsent text, the overlay the new path.
    const pendingMove = async (_v: string, id: string) => ({
      note: note(id, 'Moved.md'),
      pending: false,
    });
    engine.loadNote.mockImplementation(pendingMove);
    engine.readNote.mockImplementation(async (_v: string, id: string) => ({
      note: note(id, 'Moved.md'),
      pending: true,
    }));
    await render(engine);
    const title = () => document.querySelector<HTMLInputElement>('input.note-title')?.value;
    expect(title()).toBe('Moved');
    const seen: (string | undefined)[] = [];
    const watch = new MutationObserver(() => seen.push(title()));
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });
    await act(async () =>
      engine.emit({ kind: 'remote', vaultId: 'v', note: { ...note('n1', 'Plan.md'), version: 4 } }),
    );
    await settle();
    watch.disconnect();
    expect(title()).toBe('Moved');
    expect(seen).not.toContain('Plan');
  });

  it('a refused folder change is listed from the sync chip and can be discarded', async () => {
    const engine = fakeEngine({ online: true });
    engine.status.failed = 1;
    let failed = [{ vaultId: 'v', seq: 7, kind: 'mkdir' as const, path: 'Proj' }];
    engine.failedFolders.mockImplementation(async () => failed);
    engine.discardFailed.mockImplementation(async () => {
      failed = [];
      fake.status = { ...engine.status, failed: 0, lastSyncedAt: 1 };
      return undefined;
    });
    await render(engine, '/v/v');
    const chip = () => document.querySelector<HTMLElement>('.sync-chip');
    expect(chip()?.tagName).toBe('BUTTON');
    expect(chip()?.title).toContain('folder');
    await click(chip() ?? undefined);
    const dialog = document.querySelector('dialog');
    expect(dialog?.textContent).toContain('Folder changes that couldn’t sync');
    expect(dialog?.textContent).toContain('Proj');
    expect(dialog?.textContent).toContain('New folder');
    await click(byText('Discard'));
    expect(engine.discardFailed).toHaveBeenCalledWith('v', 7);
    expect(document.querySelector('dialog')).toBeNull();
    expect(chip()?.tagName).toBe('SPAN');
    expect(chip()?.textContent).toBe('Synced');
  });
});
