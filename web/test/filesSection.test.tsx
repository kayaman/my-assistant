/** M11b: the Attachments list shows each file's folder, filters by folder, moves files. */
import type { FileMeta } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FilesSection } from '../src/files/FilesSection';
import { OFFLINE_HINT } from '../src/offline/ui';
import { MoveToFolderForm } from '../src/workspace/MoveToFolderDialog';

const f = (id: string, name: string, folder: string): FileMeta => ({
  id,
  name,
  folder,
  size: 2048,
  contentType: 'image/png',
  status: 'ready',
  createdAt: '',
  createdBy: '',
});
const files = [f('1', 'a.png', ''), f('2', 'b.png', 'Trip'), f('3', 'c.png', 'Trip/Day 1')];
const noop = () => {};
const render = (extra: Partial<Parameters<typeof FilesSection>[0]> = {}) =>
  renderToStaticMarkup(
    <FilesSection
      files={files}
      error={null}
      canEdit
      onOpen={noop}
      onDelete={async () => {}}
      onMove={noop}
      {...extra}
    />,
  );
const button = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? '';

describe('Attachments list', () => {
  it('shows each file’s folder and offers a folder filter', () => {
    const html = render();
    expect(html).toContain('aria-label="Show attachments in"');
    expect(html).toMatch(/<option value=""[^>]*>All folders<\/option>/);
    expect(html).toContain('>Vault root</option>');
    expect(html).toContain('>Trip/Day 1</option>');
    expect(html).toMatch(/b\.png[\s\S]*?class="file-folder">Trip</);
  });

  it('filters to a folder and its subfolders', () => {
    const html = render({ initialFolder: 'Trip' });
    expect(html).not.toContain('a.png');
    expect(html).toContain('b.png');
    expect(html).toContain('c.png');
  });

  it('editors can move a file to another folder', () => {
    expect(button(render(), 'Move attachment b.png to a folder')).not.toBe('');
    expect(button(render({ canEdit: false }), 'Move attachment b.png to a folder')).toBe('');
  });

  it('offline: kept files open, others and every change are disabled with the hint', () => {
    const html = render({ offline: true, held: new Set(['2']) });
    const open = (name: string) => button(html, `Open ${name.replace('.', '\\.')}`);
    expect(open('b.png')).not.toContain('disabled');
    expect(open('a.png')).toContain('disabled');
    expect(open('a.png')).toContain(OFFLINE_HINT);
    expect(button(html, 'Move attachment b.png to a folder')).toContain('disabled');
    expect(button(html, 'Move attachment b.png to the trash')).toContain('disabled');
  });
});

describe('Move to folder', () => {
  it('lists the vault root and every folder, the current one selected', () => {
    const html = renderToStaticMarkup(
      <MoveToFolderForm
        item={{ kind: 'file', id: '2', name: 'b.png', folder: 'Trip' }}
        folders={['Trip', 'Work', 'Trip/Day 1']}
        onMove={async () => undefined}
        onClose={noop}
      />,
    );
    expect(html).toContain('<option value="">Vault root</option>');
    expect(html).toMatch(/<option value="Trip" selected="">Trip<\/option>/);
    expect(html.indexOf('Trip/Day 1')).toBeLessThan(html.indexOf('Work'));
  });
});
