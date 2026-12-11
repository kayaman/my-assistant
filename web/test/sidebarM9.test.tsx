import type { NoteMeta, TreeFile } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OFFLINE_HINT } from '../src/offline/ui';
import { Menu } from '../src/ui/Menu';
import { folderMenuItems, pinItem, Sidebar } from '../src/workspace/Sidebar';
import { vs } from './fixtures';

const n = (id: string, path: string): NoteMeta => ({
  id,
  path,
  title: path.replace(/\.md$/, '').split('/').pop() ?? '',
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: '',
});
const noop = () => {};
const notes = [n('a', 'Alpha.md'), n('b', 'Projects/Beta.md'), n('c', 'Gamma.md')];

function render(extra: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const vault = vs('v', 'Personal', 'owner');
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Sidebar
        vaults={[vault]}
        vault={vault}
        tree={{ folders: ['Projects'], notes }}
        treeError={null}
        tags={[]}
        tagFilter={undefined}
        currentNoteId={undefined}
        currentPath={undefined}
        canEdit
        pinned={[notes[1]!]}
        recent={[notes[2]!, notes[0]!]}
        onDaily={noop}
        onView={noop}
        onSwitchVault={noop}
        onNewVault={noop}
        onRenameVault={noop}
        onNewNote={noop}
        onNewFolder={noop}
        onDeleteFolder={noop}
        onOpenNote={noop}
        onTag={noop}
        onClose={noop}
        {...extra}
      />
    </QueryClientProvider>,
  );
}

describe('sidebar: pinned, recent and views', () => {
  it('shows Pinned and Recent sections above the tree; Recent starts closed', () => {
    const html = render();
    const pinned = html.indexOf('Pinned');
    const recent = html.indexOf('Recent');
    const tree = html.indexOf('aria-label="Notes and folders"');
    expect(pinned).toBeGreaterThan(-1);
    expect(recent).toBeGreaterThan(pinned);
    expect(tree).toBeGreaterThan(recent);
    // Closed: its toggle says so and none of its notes are listed above the tree.
    const recentPart = html.slice(html.lastIndexOf('<button', recent), tree);
    expect(recentPart).toContain('aria-expanded="false"');
    expect(recentPart).not.toContain('Gamma');
  });

  it('hides empty Pinned and Recent sections', () => {
    const html = render({ pinned: [], recent: [] });
    expect(html).not.toContain('Pinned');
    expect(html).not.toContain('>Recent<');
  });

  it('has entries for home, tasks and the trash, marking the open view', () => {
    const html = render({ view: 'trash', onHome: noop });
    expect(html).toContain('Home');
    expect(html).toContain('Tasks');
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Trash/);
    expect(render({ atHome: true, onHome: noop })).toMatch(/aria-current="page"[^>]*>[\s\S]*?Home/);
  });

  it('hides the Prompts and Skills folders when asked, but not from a tag filter', () => {
    const tree = {
      folders: ['Prompts', 'Skills', 'Skills/x', 'Jobs'],
      notes: [n('p', 'Prompts/Apply.md'), n('s', 'Skills/x/SKILL.md'), n('j', 'Jobs/A.md')],
    };
    const hidden = render({ tree, hideFeatureFolders: true });
    expect(hidden).not.toContain('Folder Prompts');
    expect(hidden).not.toContain('Folder Skills');
    expect(hidden).toContain('Folder Jobs');
    expect(hidden).toContain('>Notes</h2>');
    expect(render({ tree })).toContain('Folder Prompts');
  });
});

describe('sidebar: folder menu', () => {
  it('each folder row has an actions menu (viewers too) when downloads are wired', () => {
    const html = render({ canEdit: false, onDownloadFolder: noop });
    expect(html).toContain('aria-label="Actions for folder Projects"');
  });

  it('no folder menu without a download handler', () => {
    expect(render({ canEdit: false })).not.toContain('Actions for folder');
  });
});

describe('sidebar: attachments in the tree (M11b)', () => {
  const tf = (id: string, name: string, folder: string): TreeFile => ({
    id,
    name,
    folder,
    size: 2048,
    contentType: 'image/png',
  });
  const files = [tf('f1', 'root.png', ''), tf('f2', 'deep.png', 'Projects')];

  it('shows a file row with its own icon, inside its folder', () => {
    const html = render({
      tree: { folders: ['Projects'], notes, files },
      currentPath: 'Projects/Beta.md',
      onOpenFile: noop,
    });
    expect(html).toContain('aria-label="Attachment root.png"');
    expect(html).toContain('aria-label="Attachment deep.png"');
    expect(html).toMatch(/class="tree-row file"[^>]*>[\s\S]*?icon-paperclip/);
  });

  it('each file row has its own actions menu when one is given', () => {
    const html = render({
      tree: { folders: ['Projects'], notes, files },
      onOpenFile: noop,
      fileMenu: () => [{ label: 'Open', onSelect: noop }],
    });
    expect(html).toContain('aria-label="Actions for attachment root.png"');
    expect(render({ tree: { folders: [], notes: [], files }, onOpenFile: noop })).not.toContain(
      'Actions for attachment',
    );
  });

  it('offline, a file not kept on the device is disabled with the hint', () => {
    const html = render({
      tree: { folders: ['Projects'], notes, files },
      offline: true,
      heldFiles: new Set(['f1']),
      onOpenFile: noop,
    });
    const row = (name: string) =>
      html.match(new RegExp(`<button[^>]*aria-label="Attachment ${name}"[^>]*>`))?.[0] ?? '';
    expect(row('root.png')).not.toContain('disabled');
    expect(row('deep.png')).toBe('');
    const all = render({
      tree: { folders: [], notes: [], files: [tf('f3', 'gone.png', '')] },
      offline: true,
      heldFiles: new Set(),
      onOpenFile: noop,
    });
    const gone = all.match(/<button[^>]*aria-label="Attachment gone.png"[^>]*>/)?.[0] ?? '';
    expect(gone).toContain('disabled');
    expect(gone).toContain(OFFLINE_HINT);
  });
});

describe('sidebar: keep attachments offline (M11b)', () => {
  it('the folder menu toggles it and shows the size of what it keeps', () => {
    const toggle = () => {};
    const items = folderMenuItems('Trip', false, noop, {
      state: { pinned: false },
      size: 2048,
      onToggle: toggle,
    });
    expect(items.at(-1)).toEqual({
      label: 'Keep attachments offline',
      checked: false,
      hint: '2.0 KB',
      onSelect: toggle,
    });
    const html = renderToStaticMarkup(
      <Menu label="Actions" button="…" items={items} defaultOpen />,
    );
    expect(html).toContain('role="menuitemcheckbox"');
    expect(html).toContain('aria-checked="false"');
  });

  it('a folder kept through its parent (or the vault) says so and can’t be toggled', () => {
    expect(
      pinItem({ state: { pinned: true, via: 'Trip' }, size: 5, onToggle: noop }),
    ).toMatchObject({ checked: true, disabled: true, hint: 'Kept with “Trip”' });
    expect(pinItem({ state: { pinned: true, via: '' }, size: 5, onToggle: noop })).toMatchObject({
      disabled: true,
      hint: 'Kept with the whole library',
    });
    expect(pinItem({ state: { pinned: true }, size: 0, onToggle: noop }, 'vault')).toMatchObject({
      label: 'Keep all attachments offline',
      checked: true,
      hint: 'No attachments yet',
    });
  });
});
