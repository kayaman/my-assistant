import type { FileMeta } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { downloadItems } from '../src/download';
import { OFFLINE_HINT } from '../src/offline/ui';
import { Menu } from '../src/ui/Menu';
import { folderMenuItems } from '../src/workspace/Sidebar';
import { ExportDialog, exportZipName } from '../src/workspace/TransferDialog';

describe('folder download dialog', () => {
  it('reuses the export dialog, titled and described for the folder', () => {
    const html = renderToStaticMarkup(
      <ExportDialog vaultId="v" vaultName="Personal" folder="Projects/Deep" onClose={() => {}} />,
    );
    expect(html).toContain('Download “Projects/Deep”');
    expect(html).toContain('notes in this folder and its subfolders');
    expect(html).toContain('Starting the export…');
  });

  it('names the zip after the folder (vault export: after the vault)', () => {
    expect(exportZipName('Personal', 'Projects/Deep')).toBe('Deep.zip');
    expect(exportZipName('Personal')).toBe('Personal.zip');
  });
});

const noop = () => {};
const f = (id: string, name: string, contentType = 'image/png'): FileMeta => ({
  id,
  name,
  folder: '',
  contentType,
  status: 'ready',
  size: 1,
  createdAt: '',
  createdBy: '',
});
const files = [f('1', 'pic.png'), f('2', 'doc.pdf', 'application/pdf')];

function render(
  body: string,
  offline: boolean,
  fileList: FileMeta[] | undefined = files,
  held?: Set<string>,
) {
  const items = downloadItems({
    body,
    files: fileList,
    offline,
    held,
    onMarkdown: noop,
    onZip: noop,
    onPdf: noop,
  });
  return renderToStaticMarkup(<Menu label="Note actions" button="…" items={items} defaultOpen />);
}
/** The menu item button whose label is `label`, as markup. */
const item = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*role="menuitem"[^>]*><span>${label}</span>.*?</button>`))?.[0];

describe('note Download menu', () => {
  it('lists Markdown, the zip (the note embeds files) and PDF under a Download heading', () => {
    const html = render('![[doc.pdf]]', false);
    expect(html).toContain('menu-heading');
    expect(html).toContain('>Download<');
    expect(item(html, 'Markdown \\(\\.md\\)')).not.toContain('disabled');
    expect(item(html, 'Markdown with attachments \\(\\.zip\\)')).not.toContain('disabled');
    expect(item(html, 'PDF…')).not.toContain('disabled');
  });

  it('hides the zip item when the note embeds no files', () => {
    const html = render('# Just text [[link]]', false);
    expect(html).not.toContain('Markdown with attachments');
    expect(item(html, 'Markdown \\(\\.md\\)')).toBeDefined();
  });

  it('offline: .md stays enabled; the zip is disabled with the offline hint', () => {
    const html = render('![[doc.pdf]]', true);
    expect(item(html, 'Markdown \\(\\.md\\)')).not.toContain('disabled');
    const zip = item(html, 'Markdown with attachments \\(\\.zip\\)');
    expect(zip).toContain('disabled');
    expect(zip).toContain(OFFLINE_HINT);
    // No images: the PDF needs nothing from the server.
    expect(item(html, 'PDF…')).not.toContain('disabled');
  });

  it('offline: PDF is disabled when the note embeds an image (or files are unknown)', () => {
    expect(item(render('![[pic.png]]', true), 'PDF…')).toContain('disabled');
    expect(item(render('![[pic.png]]', true, undefined), 'PDF…')).toContain('disabled');
    expect(item(render('no embeds', true, undefined), 'PDF…')).not.toContain('disabled');
  });

  it('offline: the zip and PDF work when every embedded file is kept offline (M11b)', () => {
    const all = render('![[pic.png]] ![[doc.pdf]]', true, files, new Set(['1', '2']));
    expect(item(all, 'Markdown with attachments \\(\\.zip\\)')).not.toContain('disabled');
    expect(item(all, 'PDF…')).not.toContain('disabled');
    const some = render('![[pic.png]] ![[doc.pdf]]', true, files, new Set(['1']));
    expect(item(some, 'Markdown with attachments \\(\\.zip\\)')).toContain('disabled');
    expect(item(some, 'PDF…')).not.toContain('disabled');
  });
});

describe('folder menu', () => {
  it('offers "Download folder (.zip)", disabled offline', () => {
    const on = folderMenuItems('Projects', false, noop);
    expect(on).toEqual([{ label: 'Download folder (.zip)', onSelect: expect.any(Function) }]);
    const off = folderMenuItems('Projects', true, noop);
    expect(off[0]).toMatchObject({ disabled: true, hint: OFFLINE_HINT });
  });
});
