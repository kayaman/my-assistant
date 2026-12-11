// @vitest-environment jsdom
/** M12: the folder picker, the move menus and drag-and-drop in the sidebar. */
import type { NoteMeta, TreeFile } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_HINT, syncLabel } from '../src/offline/ui';
import { MoveToFolderForm } from '../src/workspace/MoveToFolderDialog';
import { folderMenuItems, Sidebar } from '../src/workspace/Sidebar';
import { vs } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const n = (id: string, path: string): NoteMeta => ({
  id,
  path,
  title: path.replace(/\.md$/, '').split('/').pop() ?? '',
  tags: [],
  version: 2,
  updatedAt: '',
  updatedBy: '',
});

describe('Move to folder picker', () => {
  const folders = ['Work', 'Work/Q1', 'Work/Q1/Deep', 'Archive', 'Workshop'];
  const options = (html: string) => [...html.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);

  it('for a folder, hides the folder itself and its subtree', () => {
    const html = renderToStaticMarkup(
      <MoveToFolderForm
        item={{ kind: 'folder', path: 'Work/Q1' }}
        folders={folders}
        onMove={async () => undefined}
        onClose={noop}
      />,
    );
    expect(options(html)).toEqual(['', 'Archive', 'Work', 'Workshop']);
    // Its current parent is preselected.
    expect(html).toMatch(/<option value="Work" selected="">/);
    expect(html).toContain('Its notes, subfolders and attachments move with it.');
  });

  it('for a note, lists every folder, those only implied by notes too', () => {
    const html = renderToStaticMarkup(
      <MoveToFolderForm
        item={{ kind: 'note', id: 'n1', path: 'Inbox/Plan.md', title: 'Plan' }}
        folders={['Work']}
        notePaths={['Inbox/Plan.md']}
        onMove={async () => undefined}
        onClose={noop}
      />,
    );
    expect(options(html)).toEqual(['', 'Inbox', 'Work']);
    expect(html).toMatch(/<option value="Inbox" selected="">/);
  });
});

describe('folder menu (M12)', () => {
  it('editors get Rename folder… and Move to folder…, disabled offline', () => {
    const onMove = vi.fn();
    const onRename = vi.fn();
    const on = folderMenuItems('Work', false, noop, undefined, { onMove, onRename });
    const labels = on.flatMap((i) => ('label' in i ? [i.label] : []));
    expect(labels).toEqual(['Rename folder…', 'Move to folder…', 'Download folder (.zip)']);
    const off = folderMenuItems('Work', true, noop, undefined, { onMove, onRename });
    for (const label of ['Rename folder…', 'Move to folder…']) {
      expect(off.find((i) => 'label' in i && i.label === label)).toMatchObject({
        disabled: true,
        hint: OFFLINE_HINT,
      });
    }
  });

  it('while a folder move runs, folder moves wait', () => {
    const items = folderMenuItems('Work', false, noop, undefined, {
      onMove: noop,
      onRename: noop,
      busy: true,
    });
    expect(items.find((i) => 'label' in i && i.label === 'Move to folder…')).toMatchObject({
      disabled: true,
      hint: 'Another folder is being moved',
    });
  });

  it('the sync chip says Moving folder… while the job runs', () => {
    expect(
      syncLabel(
        { online: true, syncing: false, pending: 0, lastSyncedAt: 1 },
        { movingFolder: true },
      ),
    ).toEqual({ text: 'Moving folder…', tone: 'busy' });
    expect(
      syncLabel({ online: false, syncing: false, pending: 0 }, { movingFolder: true }).text,
    ).toBe('Offline');
  });
});

// ---------------------------------------------------------------- live sidebar

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
});

const notes = [n('a', 'Top.md'), n('b', 'Work/Plan.md'), n('c', 'Work/Q1/Deep.md')];
const files: TreeFile[] = [
  { id: 'f1', name: 'pic.png', folder: 'Work', size: 10, contentType: 'image/png' },
];

async function mount(extra: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const vault = vs('v', 'Personal', 'owner');
  const props = {
    onDropItem: vi.fn(),
    onMoveItem: vi.fn(),
    onRenameFolder: vi.fn(),
    ...extra,
  };
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <Sidebar
          vaults={[vault]}
          vault={vault}
          tree={{ folders: ['Work', 'Work/Q1', 'Archive'], notes, files }}
          treeError={null}
          tags={[]}
          tagFilter={undefined}
          currentNoteId={undefined}
          currentPath="Work/Q1/Deep.md"
          canEdit
          onSwitchVault={noop}
          onNewVault={noop}
          onRenameVault={noop}
          onNewNote={noop}
          onNewFolder={noop}
          onDeleteFolder={noop}
          onOpenNote={noop}
          onTag={noop}
          onClose={noop}
          onDownloadFolder={noop}
          onOpenFile={noop}
          {...props}
        />
      </QueryClientProvider>,
    ),
  );
  return props;
}

const folderRow = (name: string) =>
  document
    .querySelector(`button[aria-label="Folder ${name}"]`)
    ?.closest<HTMLElement>('.tree-row') ?? undefined;
const noteRow = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('.tree a.tree-row.note')].find(
    (a) => a.textContent === title,
  );
const fileRow = (name: string) =>
  document.querySelector<HTMLElement>(`button[aria-label="Attachment ${name}"]`)?.closest('li') ??
  undefined;

/** Fires a drag event the way the browser does; returns whether the default was prevented. */
async function fire(el: Element | undefined | null, type: string): Promise<boolean> {
  if (!el) throw new Error(`no element for ${type}`);
  const e = new Event(type, { bubbles: true, cancelable: true });
  await act(async () => {
    el.dispatchEvent(e);
  });
  return e.defaultPrevented;
}

describe('sidebar drag and drop', () => {
  it('a note dropped on a folder row is moved there; the row is highlighted', async () => {
    const p = await mount();
    await fire(noteRow('Top'), 'dragstart');
    const target = folderRow('Archive');
    expect(await fire(target, 'dragover')).toBe(true);
    expect(target?.className).toContain('drop-target');
    await fire(target, 'drop');
    expect(p.onDropItem).toHaveBeenCalledWith(
      { kind: 'note', id: 'a', path: 'Top.md', title: 'Top' },
      'Archive',
    );
    expect(folderRow('Archive')?.className).not.toContain('drop-target');
  });

  it('dropping on the current folder is refused (a no-op)', async () => {
    const p = await mount();
    await fire(noteRow('Plan'), 'dragstart');
    expect(await fire(folderRow('Work'), 'dragover')).toBe(false);
    await fire(folderRow('Work'), 'drop');
    expect(p.onDropItem).not.toHaveBeenCalled();
  });

  it('a folder can’t be dropped on itself or inside its subtree; elsewhere it can', async () => {
    const p = await mount();
    await fire(folderRow('Work'), 'dragstart');
    expect(await fire(folderRow('Work'), 'dragover')).toBe(false);
    expect(await fire(folderRow('Q1'), 'dragover')).toBe(false);
    expect(await fire(folderRow('Archive'), 'dragover')).toBe(true);
    await fire(folderRow('Archive'), 'drop');
    expect(p.onDropItem).toHaveBeenCalledWith({ kind: 'folder', path: 'Work' }, 'Archive');
  });

  it('the root drop zone appears while dragging and takes items to the vault root', async () => {
    const p = await mount();
    expect(document.querySelector('.tree-root-drop')).toBeNull();
    await fire(noteRow('Plan'), 'dragstart');
    const zone = document.querySelector('.tree-root-drop');
    expect(zone?.textContent).toBe('Move to the library root');
    expect(await fire(zone, 'dragover')).toBe(true);
    await fire(zone, 'drop');
    expect(p.onDropItem).toHaveBeenCalledWith(
      { kind: 'note', id: 'b', path: 'Work/Plan.md', title: 'Plan' },
      '',
    );
    expect(document.querySelector('.tree-root-drop')).toBeNull();
  });

  it('an attachment can’t go to the vault root: no root drop zone, folders still take it', async () => {
    const p = await mount();
    await fire(fileRow('pic.png'), 'dragstart');
    expect(document.querySelector('.tree-root-drop')).toBeNull();
    expect(await fire(folderRow('Archive'), 'dragover')).toBe(true);
    await fire(folderRow('Archive'), 'drop');
    expect(p.onDropItem).toHaveBeenCalledWith(
      { kind: 'file', id: 'f1', name: 'pic.png', folder: 'Work' },
      'Archive',
    );
  });

  it('offline only notes can be dragged (folders and attachments need the server)', async () => {
    await mount({ offline: true });
    expect(noteRow('Top')?.getAttribute('draggable')).toBe('true');
    expect(folderRow('Work')?.getAttribute('draggable')).toBe('false');
    expect(fileRow('pic.png')?.getAttribute('draggable')).toBe('false');
  });

  it('viewers can’t drag anything', async () => {
    await mount({ canEdit: false });
    expect(noteRow('Top')?.getAttribute('draggable')).toBe('false');
    expect(folderRow('Work')?.getAttribute('draggable')).toBe('false');
  });
});

describe('sidebar menus (M12)', () => {
  it('note rows have a small menu with Move to folder…', async () => {
    const p = await mount();
    const menu = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for note Top"]',
    );
    await act(async () => menu?.click());
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (b) => b.textContent === 'Move to folder…',
    );
    expect(item?.disabled).toBe(false);
    await act(async () => item?.click());
    expect(p.onMoveItem).toHaveBeenCalledWith({
      kind: 'note',
      id: 'a',
      path: 'Top.md',
      title: 'Top',
    });
  });

  it('the folder menu opens Rename folder… and Move to folder…', async () => {
    const p = await mount();
    const open = async () =>
      act(async () =>
        document
          .querySelector<HTMLButtonElement>('button[aria-label="Actions for folder Work"]')
          ?.click(),
      );
    const pick = async (label: string) => {
      const b = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (x) => x.textContent === label,
      );
      await act(async () => b?.click());
    };
    await open();
    await pick('Rename folder…');
    expect(p.onRenameFolder).toHaveBeenCalledWith('Work');
    await open();
    await pick('Move to folder…');
    expect(p.onMoveItem).toHaveBeenCalledWith({ kind: 'folder', path: 'Work' });
  });

  it('viewers get no note menu', async () => {
    await mount({ canEdit: false });
    expect(document.querySelector('button[aria-label="Actions for note Top"]')).toBeNull();
  });
});

// ------------------------------------------------- uploads straight into a folder

/** A drag from the computer: the browser sets types ['Files'] (the list itself only on drop). */
async function fireFiles(
  el: Element | undefined | null,
  type: string,
  files: File[] = [],
): Promise<{ prevented: boolean; dropEffect: string }> {
  if (!el) throw new Error(`no element for ${type}`);
  const dataTransfer = { types: ['Files'], files, dropEffect: 'none' };
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: dataTransfer });
  await act(async () => {
    el.dispatchEvent(e);
  });
  return { prevented: e.defaultPrevented, dropEffect: dataTransfer.dropEffect };
}

describe('uploading into a folder from the tree', () => {
  const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });

  it('files dragged from the computer onto a folder row upload there', async () => {
    const p = await mount({ onDropFiles: vi.fn() });
    const target = folderRow('Archive');
    const over = await fireFiles(target, 'dragover');
    expect(over).toEqual({ prevented: true, dropEffect: 'copy' });
    expect(target?.className).toContain('drop-target');
    await fireFiles(target, 'drop', [pdf]);
    expect(p.onDropFiles).toHaveBeenCalledWith([pdf], 'Archive');
    expect(folderRow('Archive')?.className).not.toContain('drop-target');
  });

  it('a drop on a subfolder row uploads into the subfolder, not its parent', async () => {
    const p = await mount({ onDropFiles: vi.fn() });
    await fireFiles(folderRow('Q1'), 'dragover');
    await fireFiles(folderRow('Q1'), 'drop', [pdf]);
    expect(p.onDropFiles).toHaveBeenCalledTimes(1);
    expect(p.onDropFiles).toHaveBeenCalledWith([pdf], 'Work/Q1');
  });

  it('offline, or for viewers, a file drag is not taken', async () => {
    for (const extra of [{ offline: true }, { canEdit: false }]) {
      const p = await mount({ onDropFiles: vi.fn(), ...extra });
      // The sidebar still swallows the drag (so the browser doesn't open the file), as "no drop".
      expect((await fireFiles(folderRow('Archive'), 'dragover')).dropEffect).toBe('none');
      expect(folderRow('Archive')?.className).not.toContain('drop-target');
      await fireFiles(folderRow('Archive'), 'drop', [pdf]);
      expect(p.onDropFiles).not.toHaveBeenCalled();
      await act(async () => root?.unmount());
      root = undefined;
    }
  });

  it('a file dropped on the sidebar off every folder row is ignored, not opened by the browser', async () => {
    const p = await mount({ onDropFiles: vi.fn() });
    const nav = document.querySelector('nav.sidebar');
    expect(await fireFiles(nav, 'dragover')).toEqual({ prevented: true, dropEffect: 'none' });
    expect((await fireFiles(nav, 'drop', [pdf])).prevented).toBe(true);
    expect(p.onDropFiles).not.toHaveBeenCalled();
  });

  it('a folder row has an upload button beside New note (editors)', async () => {
    const p = await mount({ onUploadTo: vi.fn() });
    const button = folderRow('Archive')?.querySelector<HTMLButtonElement>(
      'button[aria-label="Upload files to Archive"]',
    );
    expect(button?.disabled).toBe(false);
    await act(async () => button?.click());
    expect(p.onUploadTo).toHaveBeenCalledWith('Archive');
  });

  it('offline the upload button is disabled with the offline hint', async () => {
    await mount({ onUploadTo: vi.fn(), offline: true });
    const button = folderRow('Archive')?.querySelector<HTMLButtonElement>(
      'button[aria-label="Upload files to Archive"]',
    );
    expect(button?.disabled).toBe(true);
    expect(button?.title).toBe(OFFLINE_HINT);
  });

  it('viewers get no upload button', async () => {
    await mount({ onUploadTo: vi.fn(), canEdit: false });
    expect(document.querySelector('button[aria-label^="Upload files to"]')).toBeNull();
  });

  it('an open empty folder offers Upload files beside New note here', async () => {
    const p = await mount({ onUploadTo: vi.fn() });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Folder Archive"]')?.click(),
    );
    const empty = document.querySelector('.tree-empty');
    const link = [...(empty?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Upload files',
    );
    expect(link).toBeDefined();
    await act(async () => link?.click());
    expect(p.onUploadTo).toHaveBeenCalledWith('Archive');
  });
});
