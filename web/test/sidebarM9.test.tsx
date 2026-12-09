import type { NoteMeta } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Sidebar } from '../src/workspace/Sidebar';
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
  it('shows Pinned and Recent sections above the tree', () => {
    const html = render();
    const pinned = html.indexOf('Pinned');
    const recent = html.indexOf('Recent');
    const tree = html.indexOf('aria-label="Notes and folders"');
    expect(pinned).toBeGreaterThan(-1);
    expect(recent).toBeGreaterThan(pinned);
    expect(tree).toBeGreaterThan(recent);
    const recentPart = html.slice(recent, tree);
    expect(recentPart.indexOf('Gamma')).toBeLessThan(recentPart.indexOf('Alpha'));
  });

  it('hides empty Pinned and Recent sections', () => {
    const html = render({ pinned: [], recent: [] });
    expect(html).not.toContain('Pinned');
    expect(html).not.toContain('>Recent<');
  });

  it('has entries for today’s note, tasks and the trash, marking the open view', () => {
    const html = render({ view: 'trash' });
    expect(html).toContain('Today’s note');
    expect(html).toContain('Tasks');
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Trash/);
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
