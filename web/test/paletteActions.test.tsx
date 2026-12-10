// @vitest-environment jsdom
/** M13: the palette's `>` actions and the keyboard shortcuts dialog. */
import type { NoteMeta } from '@notes/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCommands, type CommandContext } from '../src/commands';
import { paletteOptions, QuickSwitcher } from '../src/workspace/QuickSwitcher';
import { ShortcutsDialog } from '../src/workspace/ShortcutsDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const n = (id: string, path: string): NoteMeta => ({
  id,
  path,
  title: path.replace(/\.md$/, '').split('/').pop() ?? '',
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: '',
});
const notes = [n('a', 'Alpha.md'), n('b', 'Beta.md'), n('t1', 'Templates/Daily.md')];

const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({
  platform: 'other',
  role: 'editor',
  offline: false,
  noteId: 'a',
  newNote: vi.fn(),
  toggleFocus: vi.fn(),
  trash: vi.fn(),
  showShortcuts: vi.fn(),
  ...over,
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
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
});

async function render(el: React.ReactElement) {
  root = createRoot(host);
  await act(async () => root?.render(el));
}
const input = () => host.querySelector<HTMLInputElement>('input.palette-input') as HTMLInputElement;
async function type(value: string) {
  const el = input();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(k: string) {
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
}
const options = () => [...host.querySelectorAll('[role="option"]')];

describe('palette options with commands', () => {
  const base = {
    mode: 'title' as const,
    notes,
    hits: [],
    recent: [] as string[],
    templatesFolder: 'Templates',
    canCreate: true,
  };

  it('">" lists actions first, then templates', () => {
    const commands = buildCommands(ctx());
    const { titleOptions } = paletteOptions({ ...base, query: '>', commands });
    const kinds = titleOptions.map((o) => o.kind);
    expect(kinds.slice(0, commands.length)).toEqual(commands.map(() => 'command'));
    expect(kinds.at(-1)).toBe('template');
  });

  it('">" filters the actions; viewers still get theirs, without templates', () => {
    const commands = buildCommands(ctx({ role: 'viewer' }));
    const { titleOptions } = paletteOptions({
      ...base,
      canCreate: false,
      query: '> focus',
      commands,
    });
    expect(titleOptions.map((o) => (o.kind === 'command' ? o.command.id : o.kind))).toEqual([
      'focus',
    ]);
  });

  it('without ">" lists notes, not actions', () => {
    const { titleOptions } = paletteOptions({
      ...base,
      query: '',
      commands: buildCommands(ctx()),
    });
    expect(titleOptions.every((o) => o.kind === 'note')).toBe(true);
  });
});

describe('palette actions', () => {
  it('shows each action with its shortcut and runs it on Enter', async () => {
    const c = ctx();
    const onClose = vi.fn();
    await render(
      <QuickSwitcher
        vaultId="v"
        notes={notes}
        canCreate
        commands={buildCommands(c)}
        onOpen={vi.fn()}
        onCreate={vi.fn()}
        onClose={onClose}
      />,
    );
    await type('>');
    const focus = options().find((o) => o.textContent?.includes('Focus mode'));
    expect(focus?.querySelector('kbd')?.textContent).toBe('Ctrl .');
    expect(focus?.getAttribute('aria-keyshortcuts')).toBe('Control+.');
    expect(host.querySelector('[role="listbox"]')?.getAttribute('aria-label')).toBe('Actions');

    await type('>focus');
    expect(input().getAttribute('aria-activedescendant')).toBe(options()[0]?.id);
    await key('Enter');
    expect(onClose).toHaveBeenCalled();
    expect(c.toggleFocus).toHaveBeenCalledOnce();
  });

  it('arrow keys move through the actions', async () => {
    const c = ctx();
    await render(
      <QuickSwitcher
        vaultId="v"
        notes={notes}
        canCreate
        commands={buildCommands(c)}
        onOpen={vi.fn()}
        onCreate={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await type('>');
    await key('ArrowDown');
    expect(options()[1]?.getAttribute('aria-selected')).toBe('true');
    await key('Enter');
    // The second action in registry order for this context.
    expect(c.trash).toHaveBeenCalledOnce();
  });

  it('says so when no action matches', async () => {
    await render(
      <QuickSwitcher
        vaultId="v"
        notes={notes}
        canCreate={false}
        commands={buildCommands(ctx({ role: 'viewer' }))}
        onOpen={vi.fn()}
        onCreate={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await type('>qqqq');
    expect(host.textContent).toContain('No actions match.');
  });
});

describe('keyboard shortcuts dialog', () => {
  it('lists the registry shortcuts for the platform', async () => {
    await render(<ShortcutsDialog platform="mac" onClose={vi.fn()} />);
    const text = host.textContent ?? '';
    expect(text).toContain('Keyboard shortcuts');
    expect(text).toContain('Focus mode');
    expect(text).toContain('⌘.');
    expect(text).toContain('Daily note');
    expect(text).toContain('⌘⌥D');
    expect(text).toContain('Go to or do anything');
    expect(text).toContain('⌘K');
  });
});
