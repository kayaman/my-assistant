// @vitest-environment jsdom
/** M13: the trail shell in the workspace: columns, spines, the strip, focus and read mode. */
import type { Me, Note, NoteMeta, Tree } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkContext } from '../src/editor/livePreview';
import type { NoteEvent, SyncStatus } from '../src/offline/sync';
import { vs } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fake = vi.hoisted(() => ({
  engine: undefined as unknown,
  status: undefined as unknown,
  me: undefined as unknown,
  backlinks: {} as Record<string, unknown[]>,
}));

vi.mock('../src/offline/useSync', () => ({
  useSyncEngine: () => fake.engine,
  useSyncStatus: () => fake.status,
}));
// The editor as plain text, with each [[link]] as a button that calls the link context the
// way the live preview does (shift-click passes shift).
vi.mock('../src/editor/Editor', () => ({
  Editor: ({ initialDoc, links }: { initialDoc: string; links: LinkContext }) => (
    <div className="fake-editor">
      <pre>{initialDoc}</pre>
      {[...initialDoc.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => (
        <button
          key={m[1]}
          type="button"
          className="cm-wikilink"
          onClick={(e) =>
            (links.open as (raw: string, o?: { shift?: boolean }) => void)(m[1] ?? '', {
              shift: e.shiftKey,
            })
          }
        >
          {m[1]}
        </button>
      ))}
    </div>
  ),
}));
// The palette is another agent's; a stand-in reads the trail commands from inside the workspace.
// The palette's last props, so a test can run its commands and pick a note.
const palette = vi.hoisted(() => ({
  props: undefined as
    | { onOpen: (id: string) => void; commands?: { id: string; run: () => void }[] }
    | undefined,
}));
vi.mock('../src/workspace/QuickSwitcher', () => ({
  QuickSwitcher: (props: NonNullable<typeof palette.props>) => {
    palette.props = props;
    return (
      <div className="fake-palette">
        <Spy />
      </div>
    );
  },
}));
vi.mock('../src/api', async (orig) => {
  const real = await orig<typeof import('../src/api')>();
  const api = new Proxy(
    {},
    {
      get: (_t, name) => {
        if (name === 'tags') return async () => ({ tags: [] });
        if (name === 'backlinks')
          return async (_v: string, id: string) => ({ notes: fake.backlinks[id] ?? [] });
        if (name === 'listFiles') return async () => ({ files: [] });
        if (name === 'me') return async () => fake.me;
        return async () => {
          throw new Error(`api.${String(name)} isn't expected here`);
        };
      },
    },
  );
  return { ...real, api };
});

const { Workspace } = await import('../src/workspace/Workspace');
const { useTrailCommands } = await import('../src/workspace/trail/TrailCommands');
const { startPwa } = await import('../src/pwa');
const pwa = startPwa(window);

function Spy() {
  commands = useTrailCommands();
  return null;
}

const meta = (id: string, path: string, version = 3): NoteMeta => ({
  id,
  path,
  title: path.replace(/\.md$/, '').split('/').pop() ?? '',
  tags: [],
  version,
  updatedAt: '2026-12-10T10:00:00Z',
  updatedBy: 'u',
});

const me: Me = {
  user: { id: 'u', email: 'a@b.c', name: 'A B' },
  vaults: [vs('v', 'Personal', 'owner')],
} as Me;

const BODIES: Record<string, string> = {
  n1: 'Start. See [[Architecture]].',
  n2: '# Heading one\nGo on to [[Buildings]].',
  n3: 'The end.',
  n4: 'Elsewhere.',
  p1: 'Summarise {{topic}} for a busy reader.',
};

type Listener = (e: NoteEvent) => void;

function fakeEngine() {
  const tree: Tree = {
    folders: ['Work'],
    notes: [
      meta('n1', 'Reading list.md'),
      meta('n2', 'Work/Architecture.md'),
      meta('n3', 'Work/Buildings.md'),
      meta('n4', 'Other.md'),
    ],
  };
  const listeners = new Set<Listener>();
  const status: SyncStatus = { online: true, syncing: false, pending: 0, lastSyncedAt: 1 };
  const find = (id: string) => tree.notes.find((n) => n.id === id) ?? meta(id, 'X.md');
  const load = async (_v: string, id: string) => ({
    note: { ...find(id), body: BODIES[id] ?? '' } as Note,
    pending: false,
  });
  return {
    online: true,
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
    loadNote: vi.fn(load),
    readNote: vi.fn(load),
    failedFor: vi.fn(async () => []),
    failedFolders: vi.fn(async () => []),
    save: vi.fn(async () => ({ kind: 'queued' })),
    move: vi.fn(async (_v: string, id: string, version: number, path: string) => ({
      kind: 'moved',
      meta: { ...meta(id, path), version: version + 1 },
    })),
    trash: vi.fn(async (_v: string, id: string) => {
      tree.notes = tree.notes.filter((n) => n.id !== id);
      return { kind: 'trashed' };
    }),
    create: vi.fn(async (_v: string, path: string, body: string) => {
      const m = meta('tmp-9', path, 0);
      tree.notes = [...tree.notes, m];
      return { ...m, body } as Note;
    }),
    hasUnsentText: vi.fn(async () => false),
    blocked: vi.fn(async () => false),
    heldFiles: vi.fn(async () => new Set<string>()),
    pinnedFolders: vi.fn(async (): Promise<string[]> => []),
    onFiles: () => () => {},
    localFile: vi.fn(async () => undefined),
    applyFiles: vi.fn(async () => {}),
    setPinned: vi.fn(async () => {}),
    flush: vi.fn(async () => true),
  };
}
type Engine = ReturnType<typeof fakeEngine>;

let root: Root | undefined;
let host: HTMLDivElement;
let commands: ReturnType<typeof useTrailCommands> = null;

function setWidth(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  localStorage.clear();
  sessionStorage.clear();
  fake.backlinks = {};
  setWidth(1440);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};

async function render(engine: Engine, path = '/v/v/n/n1') {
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
const columns = () => [...document.querySelectorAll<HTMLElement>('section.column')];
const spines = () => [...document.querySelectorAll<HTMLElement>('.spine')];
const active = () => document.querySelector<HTMLElement>('section.column.active');
const stored = () => JSON.parse(sessionStorage.getItem('notes.trail.v') ?? 'null');

async function click(b: Element | undefined | null, init: MouseEventInit = {}) {
  if (!b) throw new Error('no such element');
  await act(async () => {
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  });
  await settle();
}

async function key(k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));
  });
  await settle();
}

const link = (col: Element | null | undefined, text: string) =>
  [...(col?.querySelectorAll<HTMLButtonElement>('.cm-wikilink') ?? [])].find(
    (b) => b.textContent === text,
  );

describe('the prompt library', () => {
  const withPrompt = () => {
    const e = fakeEngine();
    e.tree.notes.push(meta('p1', 'Prompts/Summarise.md'));
    return e;
  };

  it('is its own view: prompts from this device, and a row opens the prompt', async () => {
    const e = withPrompt();
    await render(e, '/v/v/prompts');
    expect(document.querySelector('.prompt-library h1')?.textContent).toBe('Prompts');
    // In a pane that shrinks to the screen and scrolls.
    expect(document.querySelector('.stage > .solo > .prompt-library')).not.toBeNull();
    const row = document.querySelector<HTMLButtonElement>('.prompt-row');
    expect(row?.querySelector('.prompt-row-desc')?.textContent).toBe(
      'Summarise {{topic}} for a busy reader.',
    );
    expect(row?.querySelector('.prompt-chip')?.textContent).toBe('topic');
    expect(e.readNote).toHaveBeenCalledWith('v', 'p1');
    expect(byLabel('Prompts')?.getAttribute('aria-current')).toBe('page');
    await click(row);
    expect(location.pathname).toBe('/v/v/n/p1');
    expect(document.querySelector('.prompt-panel')).not.toBeNull();
  });

  it('the vault home is its dashboard; a prompt there opens it, the logo comes back', async () => {
    await render(withPrompt(), '/v/v');
    expect(document.querySelector('.stage > .solo > .home')).not.toBeNull();
    expect(document.querySelector('.prompt-library')).toBeNull();
    const prompt = [...document.querySelectorAll<HTMLButtonElement>('.home-card .home-row')].find(
      (b) => b.textContent?.includes('Summarise'),
    );
    await click(prompt);
    expect(location.pathname).toBe('/v/v/n/p1');
    await click(document.querySelector<HTMLButtonElement>('.rail-brand'));
    expect(location.pathname).toBe('/v/v');
    expect(document.querySelector('.home')).not.toBeNull();
    expect(stored()?.ids ?? []).toEqual([]);
  });

  it('the rail opens it over the open notes, which stay in the trail', async () => {
    await render(withPrompt(), '/v/v/n/n1');
    await click(link(active(), 'Architecture'));
    await click(byLabel('Prompts'));
    expect(location.pathname).toBe('/v/v/prompts');
    expect(document.querySelector('.prompt-library')).not.toBeNull();
    expect(stored()).toMatchObject({ ids: ['n1', 'n2'] });
    expect(byLabel('Prompts')?.getAttribute('aria-current')).toBe('page');
  });
});

describe('the trail on a desktop', () => {
  it('opens a deep link as a trail of one, with the URL naming the active note', async () => {
    await render(fakeEngine());
    expect(columns()).toHaveLength(1);
    expect(active()?.getAttribute('aria-label')).toBe('Column 1: Reading list');
    expect(document.querySelector<HTMLInputElement>('input.note-title')?.value).toBe(
      'Reading list',
    );
    expect(stored()).toEqual({ ids: ['n1'], active: 0, win: 0 });
    // No top bar and no right panel any more; the rail and the folder panel instead.
    expect(document.querySelector('.topbar')).toBeNull();
    expect(document.querySelector('.rightpanel')).toBeNull();
    expect(document.querySelector('nav.rail')).not.toBeNull();
    expect(document.querySelector('nav.sidebar')).not.toBeNull();
  });

  it('a link follows into a new column; only the active column has the editor', async () => {
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    expect(location.pathname).toBe('/v/v/n/n2');
    expect(columns().map((c) => c.getAttribute('aria-label'))).toEqual([
      'Column 1: Reading list',
      'Column 2: Architecture',
    ]);
    expect(active()?.getAttribute('aria-label')).toBe('Column 2: Architecture');
    // One editor (title field), the other column read-only.
    expect(document.querySelectorAll('input.note-title')).toHaveLength(1);
    expect(columns()[0]?.querySelector('h1.note-title-static')?.textContent).toBe('Reading list');
    expect(columns()[1]?.querySelector('.column-path')?.textContent).toBe('Work');
    expect(stored()).toEqual({ ids: ['n1', 'n2'], active: 1, win: 0 });

    // Following on from column 2 folds column 1 into a spine.
    await click(link(active(), 'Buildings'));
    expect(spines().map((s) => s.getAttribute('aria-label'))).toEqual(['Column 1: Reading list']);
    expect(columns()).toHaveLength(2);
    expect(active()?.getAttribute('aria-label')).toBe('Column 3: Buildings');

    // A link in a read-only column follows from that column, dropping the ones after it.
    await click(spines()[0]);
    expect(location.pathname).toBe('/v/v/n/n1');
    expect(stored()).toEqual({ ids: ['n1', 'n2', 'n3'], active: 0, win: 0 });
    const second = columns()[1];
    expect(second?.classList.contains('active')).toBe(false);
    await click(link(second, 'Buildings'));
    expect(stored()).toEqual({ ids: ['n1', 'n2', 'n3'], active: 2, win: 1 });
  });

  it('shift-click replaces the column the link is in', async () => {
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    await click(link(active(), 'Buildings'), { shiftKey: true });
    expect(stored()).toEqual({ ids: ['n1', 'n3'], active: 1, win: 0 });
    expect(location.pathname).toBe('/v/v/n/n3');
  });

  it('clicking a read-only column activates it; the back button walks the trail', async () => {
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    await click(columns()[0]?.querySelector('pre'));
    expect(location.pathname).toBe('/v/v/n/n1');
    expect(active()?.getAttribute('aria-label')).toBe('Column 1: Reading list');
    // Clicking between the two open columns never reshuffles them.
    expect(columns()).toHaveLength(2);
    // A route change from outside (back/forward) activates a column it already has.
    await act(async () => {
      history.pushState(null, '', '/v/v/n/n2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(active()?.getAttribute('aria-label')).toBe('Column 2: Architecture');
  });

  it('opening from the tree starts a fresh trail', async () => {
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    const row = [...document.querySelectorAll<HTMLAnchorElement>('a.tree-row')].find(
      (a) => a.textContent === 'Other',
    );
    await click(row);
    expect(stored()).toEqual({ ids: ['n4'], active: 0, win: 0 });
    expect(columns()).toHaveLength(1);
  });

  it('closes a column with its x and with Ctrl-W; the last one closed leaves no trail', async () => {
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    await click(byLabel('Close column 1'));
    expect(stored()).toEqual({ ids: ['n2'], active: 0, win: 0 });
    expect(location.pathname).toBe('/v/v/n/n2');
    await key('w', { ctrlKey: true });
    expect(stored()).toEqual({ ids: [], active: -1, win: 0 });
    expect(location.pathname).toBe('/v/v');
    expect(columns()).toHaveLength(0);
    // With no note open, the vault's home is its dashboard.
    expect(document.querySelector('.home')).not.toBeNull();
  });

  it('a reload keeps the trail of the session (sessionStorage), with the URL’s note active', async () => {
    sessionStorage.setItem('notes.trail.v', JSON.stringify({ ids: ['n1', 'n2'], active: 1 }));
    await render(fakeEngine(), '/v/v/n/n1');
    expect(columns()).toHaveLength(2);
    expect(active()?.getAttribute('aria-label')).toBe('Column 1: Reading list');
  });

  it('a trashed note leaves the trail', async () => {
    const engine = fakeEngine();
    await render(engine);
    await click(link(active(), 'Architecture'));
    await click(byLabel('Note actions'));
    await click(byText('Move to trash'));
    expect(engine.trash).toHaveBeenCalledWith('v', 'n2', 3);
    expect(stored()).toEqual({ ids: ['n1'], active: 0, win: 0 });
    expect(location.pathname).toBe('/v/v/n/n1');
    expect(document.querySelector('.toast')?.textContent).toContain('Moved “Architecture”');
  });

  it('a note created offline keeps its column when it gets its real id', async () => {
    const engine = fakeEngine();
    sessionStorage.setItem('notes.trail.v', JSON.stringify({ ids: ['n1', 'tmp-9'], active: 0 }));
    engine.tree.notes.push(meta('tmp-9', 'Draft.md', 0));
    await render(engine, '/v/v/n/n1');
    await act(async () =>
      engine.emit({
        kind: 'created',
        vaultId: 'v',
        tempId: 'tmp-9',
        note: { ...meta('n9', 'Draft.md', 1), body: '' } as Note,
      }),
    );
    await settle();
    expect(stored()).toEqual({ ids: ['n1', 'n9'], active: 0, win: 0 });
  });

  it('shows “Linked from N notes” at the bottom of each column', async () => {
    fake.backlinks = { n1: [meta('n4', 'Other.md')] };
    await render(fakeEngine());
    expect(active()?.querySelector('.column-foot h2')?.textContent).toBe('Linked from 1 note');
    await click(active()?.querySelector('.column-foot a'));
    expect(stored()).toEqual({ ids: ['n1', 'n4'], active: 1, win: 0 });
  });
});

describe('focus and read mode', () => {
  it('Ctrl-. shows only the active column and hides the rail; Esc leaves', async () => {
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    await key('.', { ctrlKey: true });
    expect(document.querySelector('.workspace')?.classList.contains('focus')).toBe(true);
    expect(columns()).toHaveLength(1);
    expect(document.querySelector('nav.rail')).toBeNull();
    expect(document.querySelector('nav.sidebar')).toBeNull();
    await key('Escape');
    expect(document.querySelector('.workspace')?.classList.contains('focus')).toBe(false);
    expect(columns()).toHaveLength(2);
    // The header button does the same.
    await click(active()?.querySelector('button[title^="Focus"]'));
    expect(columns()).toHaveLength(1);
  });

  it('Ctrl-E renders the active note read-only, remembered per note for the session', async () => {
    await render(fakeEngine());
    expect(document.querySelector('input.note-title')).not.toBeNull();
    await key('e', { ctrlKey: true });
    expect(document.querySelector('input.note-title')).toBeNull();
    expect(active()?.querySelector('h1.note-title-static')?.textContent).toBe('Reading list');
    expect(JSON.parse(sessionStorage.getItem('notes.read') ?? '[]')).toEqual(['n1']);
    // Links are still followable in read mode.
    await click(link(active(), 'Architecture'));
    expect(location.pathname).toBe('/v/v/n/n2');
    expect(document.querySelector('input.note-title')).not.toBeNull();
    await click(columns()[0]?.querySelector('pre'));
    expect(active()?.querySelector('input.note-title')).toBeNull();
    const read = active()?.querySelector<HTMLButtonElement>('button[title^="Read"]');
    expect(read?.getAttribute('aria-pressed')).toBe('true');
    await click(read);
    expect(document.querySelector('input.note-title')).not.toBeNull();
  });

  it('exposes toggleFocus, toggleRead, openBeside, closeColumn and headings to the palette', async () => {
    await render(fakeEngine(), '/v/v/n/n2');
    await key('k', { ctrlKey: true });
    expect(document.querySelector('.fake-palette')).not.toBeNull();
    const c = commands;
    if (!c) throw new Error('no trail commands in the palette');
    expect(c.headings).toEqual([{ level: 1, text: 'Heading one', line: 1 }]);
    await act(async () => c.openBeside('n4'));
    await settle();
    expect(stored()).toEqual({ ids: ['n2', 'n4'], active: 1, win: 0 });
    await act(async () => commands?.toggleFocus());
    await settle();
    expect(commands?.focus).toBe(true);
    expect(columns()).toHaveLength(1);
    await act(async () => commands?.toggleFocus());
    await act(async () => commands?.toggleRead());
    await settle();
    expect(commands?.reading).toBe(true);
    await act(async () => commands?.closeColumn());
    await settle();
    expect(stored()).toEqual({ ids: ['n2'], active: 0, win: 0 });
  });

  it('"Open link beside…" asks for a note and opens it as a new last column', async () => {
    await render(fakeEngine(), '/v/v/n/n2');
    await key('k', { ctrlKey: true });
    const beside = palette.props?.commands?.find((c) => c.id === 'openBeside');
    if (!beside) throw new Error('no "Open link beside…" command');
    await act(async () => beside.run());
    await settle();
    expect(document.querySelector('.fake-palette')).not.toBeNull();
    expect(stored()).toEqual({ ids: ['n2'], active: 0, win: 0 });
    await act(async () => palette.props?.onOpen('n4'));
    await settle();
    expect(stored()).toEqual({ ids: ['n2', 'n4'], active: 1, win: 0 });
  });
});

describe('tablet and phone', () => {
  it('a tablet shows one open column and the others as spines', async () => {
    setWidth(1000);
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    expect(columns()).toHaveLength(1);
    expect(spines().map((s) => s.getAttribute('aria-label'))).toEqual(['Column 1: Reading list']);
    await click(spines()[0]);
    expect(location.pathname).toBe('/v/v/n/n1');
    expect(spines().map((s) => s.getAttribute('aria-label'))).toEqual(['Column 2: Architecture']);
  });

  it('a phone has the trail strip (menu, pills, search), one column and no rail', async () => {
    setWidth(390);
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    expect(document.querySelector('nav.rail')).toBeNull();
    const pills = [...document.querySelectorAll<HTMLButtonElement>('.strip .pill')];
    expect(pills.map((p) => p.textContent)).toEqual(['1Reading list', '2Architecture']);
    expect(pills[1]?.getAttribute('aria-current')).toBe('true');
    expect(columns()).toHaveLength(1);
    expect(spines()).toHaveLength(0);
    await click(pills[0]);
    expect(location.pathname).toBe('/v/v/n/n1');
    // The menu button opens the folder drawer, with a New prompt button floating over it.
    expect(document.querySelector('nav.sidebar')).toBeNull();
    await click(byLabel('Folders'));
    expect(document.querySelector('.folders-overlay nav.sidebar')).not.toBeNull();
    expect(document.querySelector('.folders-overlay nav.rail')).not.toBeNull();
    // The drawer has the New menu: no floating button over it.
    expect(document.querySelector('.fab')).toBeNull();
    expect(document.querySelector('.folders-overlay [aria-label="New"]')).not.toBeNull();
    // Picking a note closes the drawer and starts a fresh trail.
    const row = [...document.querySelectorAll<HTMLAnchorElement>('a.tree-row')].find(
      (a) => a.textContent === 'Other',
    );
    await click(row);
    expect(document.querySelector('nav.sidebar')).toBeNull();
    expect(stored()).toEqual({ ids: ['n4'], active: 0, win: 0 });
  });

  it('a phone has Back: the previous column, then the library’s home', async () => {
    setWidth(390);
    await render(fakeEngine());
    await click(link(active(), 'Architecture'));
    expect(stored()).toMatchObject({ ids: ['n1', 'n2'], active: 1 });
    await click(byLabel('Back'));
    expect(stored()).toMatchObject({ ids: ['n1', 'n2'], active: 0 });
    expect(location.pathname).toBe('/v/v/n/n1');
    await click(byLabel('Back'));
    expect(stored()?.ids ?? []).toEqual([]);
    expect(document.querySelector('.folders-overlay nav.sidebar')).toBeNull();
    expect(document.querySelector('.home')).not.toBeNull();
    expect(document.querySelector('.strip-empty')?.textContent).toBe('Home');
    expect(document.querySelector('.strip [aria-label="Back"]')).toBeNull();
    // The dashboard has its own New buttons: no floating one on it.
    expect(document.querySelector('.fab')).toBeNull();
  });
});

describe('note row menus', () => {
  it('rename, pin and delete a note that isn’t open, from its row', async () => {
    const engine = fakeEngine();
    await render(engine);
    await click(byLabel('Actions for note Other'));
    const labels = [...document.querySelectorAll('.menu-list [role="menuitem"]')].map(
      (b) => b.textContent,
    );
    expect(labels).toEqual([
      'Rename…',
      'Move to folder…',
      'Pin to sidebar',
      'Open beside',
      'Download (.md)',
      'Move to trash',
    ]);
    await click(byText('Rename…'));
    const input = document.querySelector<HTMLInputElement>('dialog input');
    expect(input?.value).toBe('Other');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'Elsewhere',
      );
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input?.form?.requestSubmit());
    await settle();
    expect(engine.move).toHaveBeenCalledWith('v', 'n4', 3, 'Elsewhere.md');

    await click(byLabel('Folder Work'));
    await click(byLabel('Actions for note Buildings'));
    await click(byText('Move to trash'));
    expect(engine.trash).toHaveBeenCalledWith('v', 'n3', 3);
    // The open note stays open.
    expect(location.pathname).toBe('/v/v/n/n1');
  });

  it('Open beside appends a column', async () => {
    await render(fakeEngine());
    await click(byLabel('Actions for note Other'));
    await click(byText('Open beside'));
    expect(stored()).toEqual({ ids: ['n1', 'n4'], active: 1, win: 0 });
  });
});

describe('the installed app (PWA)', () => {
  it('says when a new version is ready and reloads into it, after saving', async () => {
    await render(fakeEngine(), '/v/v/n/n2');
    const apply = vi.fn(async () => {});
    await act(async () => pwa.updateFound(apply));
    await settle();
    const toast = [...document.querySelectorAll('.toast')].find((t) =>
      t.textContent?.includes('A new version of My Assistant is ready.'),
    );
    expect(toast).toBeDefined();
    await click(byText('Reload'));
    await settle();
    expect(apply).toHaveBeenCalledOnce();
  });

  it('offers Install app in the account menu once the browser can install', async () => {
    await render(fakeEngine(), '/v/v/n/n2');
    const accountMenu = () =>
      buttons().find((b) => b.getAttribute('aria-label')?.startsWith('Account:'));
    await click(accountMenu());
    expect(byText('Install app')).toBeUndefined();
    await click(accountMenu());
    const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
    };
    e.prompt = vi.fn(async () => {});
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    await act(async () => window.dispatchEvent(e));
    await click(accountMenu());
    await click(byText('Install app'));
    await settle();
    expect(e.prompt).toHaveBeenCalledOnce();
  });
});
