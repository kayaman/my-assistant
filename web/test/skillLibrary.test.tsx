// @vitest-environment jsdom
/** The Skills view: rows, warning chip, download, filter, empty states. */
import { type NoteMeta, type SkillRow, skillRow } from '@notes/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SkillLibrary, type SkillLibraryProps } from '../src/workspace/SkillLibrary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

const meta = (path: string, id: string): NoteMeta => ({
  id,
  path,
  title: '',
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: 'u1',
});
const file = (path: string) => ({ path, kind: 'note' as const, id: path });
const ROWS: SkillRow[] = [
  skillRow(
    meta('Skills/pdf/SKILL.md', 'p'),
    '---\nname: pdf-forms\ndescription: Fills in PDF forms.\n---\nSteps.',
    [file('ref.md'), file('forms/fields.md')],
  ),
  skillRow(meta('Skills/broken/SKILL.md', 'b'), 'No frontmatter.', []),
  skillRow(meta('Skills/offline/SKILL.md', 'o'), undefined, []),
];

async function show(over: Partial<SkillLibraryProps> = {}) {
  const props: SkillLibraryProps = {
    vaultName: 'Personal',
    rows: ROWS,
    canEdit: true,
    offline: false,
    onOpen: vi.fn(),
    onNewSkill: vi.fn(),
    onDownload: vi.fn(),
    ...over,
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<SkillLibrary {...props} />));
  return props;
}

const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.prompt-row')];
const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();

describe('SkillLibrary', () => {
  it('lists each skill with its name, folder, description and file count', async () => {
    const p = await show();
    expect(host.querySelector('h1')?.textContent).toBe('Skills');
    expect(rows()).toHaveLength(3);
    const first = rows()[0];
    expect(text(first?.querySelector('.prompt-row-title'))).toBe('pdf-forms pdf');
    expect(text(first?.querySelector('.prompt-row-desc'))).toBe('Fills in PDF forms.');
    expect(text(first?.querySelector('.prompt-row-files'))).toBe('2 files');
    expect(first?.querySelector('.skill-warning')).toBeNull();
    await act(async () => first?.click());
    expect(p.onOpen).toHaveBeenCalledWith('p');
    expect(text(host.querySelector('.view-intro'))).toContain('3 skills in Personal.');
  });

  it('marks a skill Claude would refuse, saying why', async () => {
    await show();
    const chip = rows()[1]?.querySelector('.skill-warning');
    expect(chip?.textContent).toContain('Needs fixing');
    expect(chip?.getAttribute('title')).toBe(
      'No name in the frontmatter. No description in the frontmatter.',
    );
    expect(text(rows()[1]?.querySelector('.prompt-row-title'))).toBe('broken');
  });

  it('downloads a skill for Claude; not offline', async () => {
    const p = await show();
    const btn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Download pdf-forms for Claude (.zip)"]',
    );
    expect(btn?.title).toBe('Download for Claude (.zip)');
    await act(async () => btn?.click());
    expect(p.onDownload).toHaveBeenCalledWith(ROWS[0]);
    await act(async () => root?.unmount());
    host.remove();
    await show({ offline: true });
    expect(host.querySelector<HTMLButtonElement>('.skill-download')?.disabled).toBe(true);
    expect(text(rows()[2]?.querySelector('.prompt-row-desc'))).toBe('Not on this device yet.');
  });

  it('filters as you type', async () => {
    await show();
    const box = host.querySelector<HTMLInputElement>('input[type="search"]');
    expect(box?.getAttribute('aria-label')).toBe('Filter skills');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, 'pdf');
      box?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rows()).toHaveLength(1);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, 'zzz');
      box?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(text(host.querySelector('.view-empty'))).toBe('No skill matches “zzz”.');
  });

  it('New skill for editors: in the header, and on the empty page', async () => {
    const p = await show();
    const btn = host.querySelector<HTMLButtonElement>('.view-head .btn-primary');
    expect(btn?.textContent).toBe('New skill');
    await act(async () => btn?.click());
    expect(p.onNewSkill).toHaveBeenCalled();
    await act(async () => root?.unmount());
    host.remove();
    await show({ rows: [] });
    expect(text(host.querySelector('.prompt-empty h2'))).toBe('Make your first skill');
    expect(host.querySelector('.prompt-empty .btn-primary')?.textContent).toBe('New skill');
    await act(async () => root?.unmount());
    host.remove();
    await show({ rows: [], canEdit: false });
    expect(text(host.querySelector('.prompt-empty h2'))).toBe('No skills here yet');
    expect(host.querySelectorAll('.prompt-empty button')).toHaveLength(0);
  });

  it('shows loading and errors', async () => {
    await show({ rows: undefined });
    expect(text(host.querySelector('.panel-note'))).toBe('Loading…');
    await act(async () => root?.unmount());
    host.remove();
    await show({ rows: undefined, error: new Error('boom') });
    expect(text(host.querySelector('[role="alert"]'))).toBe(
      'Couldn’t load the skills. Error: boom',
    );
  });
});
