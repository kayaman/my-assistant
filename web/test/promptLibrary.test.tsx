// @vitest-environment jsdom
/** The prompt library: a vault's home. Rows, filter, empty states, the >100 note. */
import { MAX_PROMPTS, type NoteMeta, type PromptRow, promptRow } from '@notes/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptLibrary, type PromptLibraryProps } from '../src/workspace/PromptLibrary';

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
const ROWS: PromptRow[] = [
  promptRow(
    meta('Prompts/Jobs/Cover letter.md', 'c'),
    'Write a cover letter for {{company}} as {{role}}.\n![[cv.pdf]] ![[style.md]]',
  ),
  promptRow(meta('Prompts/Summarise.md', 's'), 'Summarise {{topic}} in five bullets.'),
  promptRow(meta('Prompts/Offline.md', 'o')),
];

async function show(over: Partial<PromptLibraryProps> = {}) {
  const props: PromptLibraryProps = {
    vaultName: 'Personal',
    rows: ROWS,
    noteCount: 7,
    canEdit: true,
    offline: false,
    onOpen: vi.fn(),
    onNewPrompt: vi.fn(),
    onGoToNote: vi.fn(),
    ...over,
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<PromptLibrary {...props} />));
  return props;
}

const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.prompt-row')];
const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();

describe('PromptLibrary', () => {
  it('lists each prompt with its description, fields and file count', async () => {
    const p = await show();
    expect(host.querySelector('h1')?.textContent).toBe('Prompts');
    expect(rows()).toHaveLength(3);
    const first = rows()[0];
    expect(text(first?.querySelector('.prompt-row-title'))).toBe('Cover letter Jobs');
    expect(text(first?.querySelector('.prompt-row-desc'))).toBe(
      'Write a cover letter for {{company}} as {{role}}.',
    );
    expect([...(first?.querySelectorAll('.prompt-chip') ?? [])].map((c) => c.textContent)).toEqual([
      'company',
      'role',
    ]);
    expect(text(first?.querySelector('.prompt-row-files'))).toBe('2 files');
    expect(rows()[1]?.querySelector('.prompt-row-files')).toBeNull();
    await act(async () => first?.click());
    expect(p.onOpen).toHaveBeenCalledWith('c');
  });

  it('says when a prompt is not on this device yet', async () => {
    await show({ offline: true });
    expect(text(rows()[2]?.querySelector('.prompt-row-desc'))).toBe('Not on this device yet.');
  });

  it('filters as you type and says when nothing matches', async () => {
    await show();
    const box = host.querySelector<HTMLInputElement>('input[type="search"]');
    expect(box?.getAttribute('aria-label')).toBe('Filter prompts');
    const type = async (v: string) =>
      act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        set?.call(box, v);
        box?.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('topic');
    expect(rows().map((r) => text(r.querySelector('.prompt-row-title')))).toEqual(['Summarise']);
    await type('nothing like this');
    expect(rows()).toHaveLength(0);
    expect(text(host.querySelector('.view-empty'))).toBe('No prompt matches “nothing like this”.');
  });

  it('makes New prompt the main action for editors only', async () => {
    const p = await show();
    const btn = host.querySelector<HTMLButtonElement>('.view-head .btn-primary');
    expect(btn?.textContent).toBe('New prompt');
    await act(async () => btn?.click());
    expect(p.onNewPrompt).toHaveBeenCalled();
    await act(async () => root?.unmount());
    host.remove();
    await show({ canEdit: false });
    expect(host.querySelector('.view-head .btn-primary')).toBeNull();
  });

  it('on phones the floating button is the one New prompt: none in the header', async () => {
    await show({ newButton: false });
    expect(host.querySelector('.view-head .btn-primary')).toBeNull();
    await act(async () => root?.unmount());
    host.remove();
    await show({ newButton: false, rows: [] }); // the empty page still says what to do
    expect(host.querySelector('.prompt-empty .btn-primary')?.textContent).toBe('New prompt');
  });

  it('invites an editor to write the first prompt, and points to the notes', async () => {
    const p = await show({ rows: [] });
    expect(text(host.querySelector('.prompt-empty h2'))).toBe('Write your first prompt');
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.prompt-empty button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['New prompt', 'Go to a note']);
    expect(text(host.querySelector('.prompt-empty .prompt-notes'))).toContain(
      '7 notes in this library',
    );
    await act(async () => buttons[1]?.click());
    expect(p.onGoToNote).toHaveBeenCalled();
  });

  it('tells a viewer there are none yet, with no create button', async () => {
    await show({ rows: [], canEdit: false, noteCount: 0 });
    expect(text(host.querySelector('.prompt-empty h2'))).toBe('No prompts here yet');
    expect(host.querySelectorAll('.prompt-empty button')).toHaveLength(0);
  });

  it('notes that Claude lists only the first 100', async () => {
    const many = Array.from({ length: MAX_PROMPTS + 1 }, (_, i) =>
      promptRow(meta(`Prompts/P${i}.md`, `p${i}`), 'x'),
    );
    await show({ rows: many });
    expect(text(host.querySelector('.view-intro'))).toContain(
      `Claude sees the first ${MAX_PROMPTS}.`,
    );
  });

  it('shows loading and errors', async () => {
    await show({ rows: undefined });
    expect(text(host.querySelector('.panel-note'))).toBe('Loading…');
    await act(async () => root?.unmount());
    host.remove();
    await show({ rows: undefined, error: new Error('boom') });
    expect(text(host.querySelector('[role="alert"]'))).toBe(
      'Couldn’t load the prompts. Error: boom',
    );
  });
});
