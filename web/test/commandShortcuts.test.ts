// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCommands, type CommandContext } from '../src/commands';
import { commandForKey, isTextTarget } from '../src/useCommandShortcuts';

const ctx: CommandContext = {
  platform: 'other',
  role: 'editor',
  offline: false,
  noteId: 'n',
  toggleRead: vi.fn(),
  daily: vi.fn(),
  showShortcuts: vi.fn(),
};
const commands = buildCommands(ctx);
const key = (o: KeyboardEventInit, target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, ...o });
  Object.defineProperty(e, 'target', { value: target });
  return e;
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('command shortcuts', () => {
  it('finds the command for a key, inside the editor too', () => {
    expect(
      commandForKey(key({ key: 'e', code: 'KeyE', ctrlKey: true }), commands, 'other')?.id,
    ).toBe('read');
    const cm = document.createElement('div');
    cm.className = 'cm-editor';
    const content = document.createElement('div');
    cm.append(content);
    document.body.append(cm);
    expect(
      commandForKey(key({ key: 'e', code: 'KeyE', ctrlKey: true }, content), commands, 'other')?.id,
    ).toBe('read');
  });

  it('"?" opens the shortcuts, but not while typing', () => {
    expect(commandForKey(key({ key: '?', shiftKey: true }), commands, 'other')?.id).toBe(
      'shortcuts',
    );
    const input = document.createElement('input');
    expect(isTextTarget(input)).toBe(true);
    expect(commandForKey(key({ key: '?', shiftKey: true }, input), commands, 'other')).toBe(
      undefined,
    );
    const cm = document.createElement('div');
    cm.className = 'cm-editor';
    const line = document.createElement('div');
    cm.append(line);
    expect(commandForKey(key({ key: '?', shiftKey: true }, line), commands, 'other')).toBe(
      undefined,
    );
  });

  it('skips commands bound elsewhere, and anything behind an open dialog', () => {
    const daily = key({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: true });
    expect(commandForKey(daily, commands, 'other')?.id).toBe('daily');
    expect(commandForKey(daily, commands, 'other', ['daily'])).toBe(undefined);
    const d = document.createElement('dialog');
    d.setAttribute('open', '');
    document.body.append(d);
    expect(commandForKey(key({ key: 'e', ctrlKey: true }), commands, 'other')).toBe(undefined);
  });
});
