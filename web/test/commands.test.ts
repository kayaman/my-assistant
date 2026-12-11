import { describe, expect, it, vi } from 'vitest';
import {
  buildCommands,
  COMMANDS,
  type CommandContext,
  filterCommands,
  matchesShortcut,
  shortcutLabel,
} from '../src/commands';

/** Every callback present, an editor on an open note, online. */
function full(over: Partial<CommandContext> = {}): CommandContext {
  const cb = () => vi.fn();
  return {
    platform: 'other',
    role: 'editor',
    offline: false,
    noteId: 'n1',
    title: 'Plan',
    pinned: false,
    published: false,
    keptOffline: { pinned: false },
    theme: 'system',
    vaultCount: 2,
    newNote: cb(),
    newPrompt: cb(),
    newSkill: cb(),
    skills: cb(),
    newFolder: cb(),
    daily: cb(),
    rename: cb(),
    moveTo: cb(),
    togglePin: cb(),
    trash: cb(),
    toggleRead: cb(),
    toggleFocus: cb(),
    openBeside: cb(),
    goToHeading: cb(),
    closeColumn: cb(),
    toggleKeptOffline: cb(),
    publish: cb(),
    shareNote: cb(),
    history: cb(),
    searchText: cb(),
    shareVault: cb(),
    exportVault: cb(),
    importVault: cb(),
    switchVault: cb(),
    setTheme: cb(),
    settings: cb(),
    showShortcuts: cb(),
    installApp: cb(),
    ...over,
  };
}
const ids = (ctx: CommandContext) => buildCommands(ctx).map((c) => c.id);

describe('command registry', () => {
  it('lists every action of the spec, in registry order, for an editor online', () => {
    expect(ids(full())).toEqual([
      'newNote',
      'newPrompt',
      'newSkill',
      'newFolder',
      'daily',
      'rename',
      'moveTo',
      'pin',
      'trash',
      'read',
      'focus',
      'openBeside',
      'goToHeading',
      'closeColumn',
      'keepOffline',
      'publish',
      'shareNote',
      'history',
      'searchText',
      'skills',
      'shareVault',
      'exportVault',
      'importVault',
      'switchVault',
      'theme:light',
      'theme:dark',
      'settings',
      'installApp',
      'shortcuts',
    ]);
  });

  it('offers Install app only when the browser can install it', () => {
    expect(ids(full({ installApp: undefined }))).not.toContain('installApp');
    const c = buildCommands(full()).find((x) => x.id === 'installApp');
    expect(c?.label).toBe('Install app');
  });

  it('Share note… is for an open note, online', () => {
    const c = buildCommands(full()).find((x) => x.id === 'shareNote');
    expect(c?.label).toBe('Share note…');
    expect(ids(full({ offline: true }))).not.toContain('shareNote');
    expect(ids(full({ noteId: undefined }))).not.toContain('shareNote');
  });

  it('ids are unique', () => {
    const all = COMMANDS.map((c) => c.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('hides editing actions from viewers', () => {
    const v = ids(full({ role: 'viewer' }));
    for (const id of [
      'newNote',
      'newPrompt',
      'newSkill',
      'newFolder',
      'rename',
      'moveTo',
      'trash',
      'importVault',
    ]) {
      expect(v).not.toContain(id);
    }
    // Viewers can still pin, read history, export and open the daily note.
    for (const id of ['pin', 'history', 'exportVault', 'daily', 'shareVault', 'skills']) {
      expect(v).toContain(id);
    }
    // A viewer can't publish, but sees the link of a published note.
    expect(v).not.toContain('publish');
    expect(ids(full({ role: 'viewer', published: true }))).toContain('publish');
  });

  it('hides server-only actions offline, and for a note not on the server yet', () => {
    const serverOnly = ['pin', 'publish', 'history', 'searchText', 'shareVault', 'exportVault'];
    const off = ids(full({ offline: true }));
    for (const id of [...serverOnly, 'importVault']) expect(off).not.toContain(id);
    // Rename, move and trash go through the sync engine (M11a), so they stay.
    for (const id of ['rename', 'moveTo', 'trash', 'newNote', 'keepOffline']) {
      expect(off).toContain(id);
    }
    const tmp = ids(full({ noteId: 'tmp-1' }));
    for (const id of ['pin', 'publish', 'history']) expect(tmp).not.toContain(id);
    expect(tmp).toContain('exportVault'); // vault actions only care about being online
  });

  it('hides rename, move and trash while the note has a refused change', () => {
    const b = ids(full({ blocked: true }));
    for (const id of ['rename', 'moveTo', 'trash']) expect(b).not.toContain(id);
  });

  it('hides note actions when no note is open', () => {
    const none = ids(full({ noteId: undefined }));
    for (const id of ['rename', 'pin', 'read', 'focus', 'goToHeading', 'publish', 'keepOffline']) {
      expect(none).not.toContain(id);
    }
    expect(none).toContain('newNote');
  });

  it('hides a command whose callback is missing', () => {
    const c = full();
    delete c.toggleFocus;
    delete c.openBeside;
    delete c.goToHeading;
    const got = ids(c);
    expect(got).not.toContain('focus');
    expect(got).not.toContain('openBeside');
    expect(got).not.toContain('goToHeading');
    expect(got).toContain('read');
  });

  it('labels follow the state: pin, publish, keep offline, theme', () => {
    const label = (ctx: CommandContext, id: string) =>
      buildCommands(ctx).find((c) => c.id === id)?.label;
    expect(label(full(), 'pin')).toBe('Pin note');
    expect(label(full({ pinned: true }), 'pin')).toBe('Unpin note');
    expect(label(full(), 'publish')).toBe('Publish to web…');
    expect(label(full({ published: true }), 'publish')).toBe('Unpublish…');
    expect(label(full({ role: 'viewer', published: true }), 'publish')).toBe('Published link…');
    expect(label(full(), 'keepOffline')).toBe('Keep attachments offline');
    expect(label(full({ keptOffline: { pinned: true } }), 'keepOffline')).toBe(
      'Stop keeping attachments offline',
    );
    // Kept through a parent folder: changed there, not here.
    expect(ids(full({ keptOffline: { pinned: true, via: 'Work' } }))).not.toContain('keepOffline');
    // The current theme isn't offered.
    expect(ids(full({ theme: 'dark' }))).toEqual(
      expect.arrayContaining(['theme:light', 'theme:system']),
    );
    expect(ids(full({ theme: 'dark' }))).not.toContain('theme:dark');
  });

  it('switch vault needs a second vault', () => {
    expect(ids(full({ vaultCount: 1 }))).not.toContain('switchVault');
  });

  it('run calls the callback, with the theme for theme commands', () => {
    const c = full();
    buildCommands(c)
      .find((x) => x.id === 'theme:light')
      ?.run();
    expect(c.setTheme).toHaveBeenCalledWith('light');
    buildCommands(c)
      .find((x) => x.id === 'trash')
      ?.run();
    expect(c.trash).toHaveBeenCalledOnce();
  });
});

describe('shortcut labels', () => {
  it('Ctrl on Windows and Linux, ⌘ on Mac', () => {
    expect(shortcutLabel('Mod-E', 'other')).toBe('Ctrl E');
    expect(shortcutLabel('Mod-E', 'mac')).toBe('⌘E');
    expect(shortcutLabel('Mod-Alt-D', 'other')).toBe('Ctrl Alt D');
    expect(shortcutLabel('Mod-Alt-D', 'mac')).toBe('⌘⌥D');
    expect(shortcutLabel('Mod-Shift-F', 'mac')).toBe('⌘⇧F');
    expect(shortcutLabel('Mod-.', 'other')).toBe('Ctrl .');
    expect(shortcutLabel('?', 'mac')).toBe('?');
  });

  it('commands carry their label for the platform', () => {
    const read = (p: 'mac' | 'other') =>
      buildCommands(full({ platform: p })).find((c) => c.id === 'read')?.shortcutLabel;
    expect(read('other')).toBe('Ctrl E');
    expect(read('mac')).toBe('⌘E');
  });

  it('matches key events', () => {
    const ev = (o: Partial<KeyboardEvent>) =>
      ({
        key: '',
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        ...o,
      }) as KeyboardEvent;
    expect(matchesShortcut(ev({ key: 'e', ctrlKey: true }), 'Mod-E', 'other')).toBe(true);
    expect(matchesShortcut(ev({ key: 'e', metaKey: true }), 'Mod-E', 'other')).toBe(false);
    expect(matchesShortcut(ev({ key: 'e', metaKey: true }), 'Mod-E', 'mac')).toBe(true);
    expect(matchesShortcut(ev({ key: 'e', ctrlKey: true, shiftKey: true }), 'Mod-E', 'other')).toBe(
      false,
    );
    expect(matchesShortcut(ev({ key: '.', ctrlKey: true }), 'Mod-.', 'other')).toBe(true);
    // Alt changes the key on a Mac: the physical key decides.
    expect(
      matchesShortcut(
        ev({ key: '∂', code: 'KeyD', metaKey: true, altKey: true }),
        'Mod-Alt-D',
        'mac',
      ),
    ).toBe(true);
    expect(matchesShortcut(ev({ key: '?', shiftKey: true }), '?', 'other')).toBe(true);
  });
});

describe('filtering', () => {
  it('fuzzy-matches labels, best first; an empty query keeps registry order', () => {
    const all = buildCommands(full());
    expect(filterCommands('', all).map((c) => c.id)).toEqual(all.map((c) => c.id));
    expect(filterCommands('focus', all)[0]?.id).toBe('focus');
    expect(filterCommands('dark', all)[0]?.id).toBe('theme:dark');
    expect(filterCommands('zzzz', all)).toEqual([]);
  });

  it('finds commands by keywords too', () => {
    const all = buildCommands(full());
    expect(filterCommands('delete', all)[0]?.id).toBe('trash');
    expect(filterCommands('today', all)[0]?.id).toBe('daily');
  });
});
