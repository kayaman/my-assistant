/**
 * M13 command registry: one list of actions feeds the palette (`>`), the global shortcuts and
 * the keyboard shortcuts dialog. Each command says when it applies (role, offline, an open
 * note) and which callback runs it; a command whose callback the shell does not supply is
 * hidden, so parts of the shell can land one at a time.
 *
 * The availability rules mirror the note menu in Workspace: server-only actions follow
 * `needsServerFor` (offline, or a note not on the server yet); rename, move and trash work
 * offline but not on a note with a refused change; editing actions need the editor role.
 */
import type { Role } from '@notes/core';
import { roleAtLeast } from '@notes/core';
import { fuzzyScore } from './fuzzy';
import { type MessageKey, t } from './i18n';
import { needsServerFor } from './offline/ui';
import type { ThemeMode } from './theme';

export type Platform = 'mac' | 'other';

export type CommandGroup = 'Create' | 'Note' | 'View' | 'Library' | 'App';

/** Callbacks the shell supplies. Each is optional: a command without its callback is hidden. */
export type CommandCallbacks = {
  newNote?: () => void;
  /** A note in Prompts/ from the starter text. */
  newPrompt?: () => void;
  /** A skill: asks for its name, then Skills/<name>/SKILL.md from the starter text. */
  newSkill?: () => void;
  /** The Skills view. */
  skills?: () => void;
  newFolder?: () => void;
  daily?: () => void;
  /** "Rename note…" (today's "Move or rename…" dialog). */
  rename?: () => void;
  moveTo?: () => void;
  togglePin?: () => void;
  trash?: () => void;
  toggleRead?: () => void;
  toggleFocus?: () => void;
  /** "Open link beside…": pick a link of the note and open it as a new column. */
  openBeside?: () => void;
  goToHeading?: () => void;
  closeColumn?: () => void;
  /** M11b "Keep attachments offline" for the folder of the active note. */
  toggleKeptOffline?: () => void;
  /** Publish dialog (publish, unpublish, copy the link). */
  publish?: () => void;
  /** The system share sheet (Web Share API), else copy. */
  shareNote?: () => void;
  history?: () => void;
  /** Full-text search (Ctrl/⌘-Shift-F). */
  searchText?: () => void;
  shareVault?: () => void;
  exportVault?: () => void;
  importVault?: () => void;
  switchVault?: () => void;
  setTheme?: (mode: ThemeMode) => void;
  settings?: () => void;
  /** The browser can install the app (or, on iPhone, the app explains how). */
  installApp?: () => void;
  showShortcuts?: () => void;
};

export type CommandContext = CommandCallbacks & {
  platform: Platform;
  /** The user's role in the open vault; undefined without a vault. */
  role?: Role;
  offline: boolean;
  /** The active note (column), if any. */
  noteId?: string;
  title?: string;
  pinned?: boolean;
  published?: boolean;
  /** M11a: the active note has a change the server refused; rename, move and trash wait. */
  blocked?: boolean;
  /** M11b pin state of the active note's folder; `via` = kept through a parent folder. */
  keptOffline?: { pinned: boolean; via?: string };
  theme?: ThemeMode;
  vaultCount?: number;
};

export type Command = {
  id: string;
  /** A catalog key, or a function of the context; resolved when the commands are built. */
  label: MessageKey | ((ctx: CommandContext) => string);
  group: CommandGroup;
  /** CodeMirror-style key spec: `Mod-E`, `Mod-Alt-D`, `Mod-.`, `?`. */
  shortcut?: string;
  /** Extra words the palette matches (not shown). */
  keywords?: string[];
  /** The callback this command needs; hidden when the context lacks it. */
  needs: keyof CommandCallbacks;
  when?: (ctx: CommandContext) => boolean;
  run: (ctx: CommandContext) => void;
};

/** A command ready for the palette: available, labelled and bound to its context. */
export type ReadyCommand = {
  id: string;
  label: string;
  group: CommandGroup;
  shortcut?: string;
  shortcutLabel?: string;
  /** For `aria-keyshortcuts`. */
  ariaKeys?: string;
  keywords: string[];
  run: () => void;
};

const canEdit = (c: CommandContext) => !!c.role && roleAtLeast(c.role, 'editor');
const inVault = (c: CommandContext) => !!c.role;
const hasNote = (c: CommandContext) => !!c.noteId;
/** Server-only note actions (publish, pins, history): like the note menu's `onlineOnly`. */
const noteOnline = (c: CommandContext) => hasNote(c) && !needsServerFor(c.offline, c.noteId);
/** Rename, move and trash: editors, offline too, but not on a note with a refused change. */
const noteEdit = (c: CommandContext) => hasNote(c) && canEdit(c) && !c.blocked;

const theme = (mode: ThemeMode): Command => ({
  id: `theme:${mode}`,
  label: `sidebar.cmd.theme.${mode}`,
  group: 'App',
  keywords: ['appearance', 'colour', 'color', mode === 'system' ? 'auto' : 'mode'],
  needs: 'setTheme',
  when: (c) => (c.theme ?? 'system') !== mode,
  run: (c) => c.setTheme?.(mode),
});

export const COMMANDS: readonly Command[] = [
  {
    id: 'newNote',
    label: 'sidebar.newNote',
    group: 'Create',
    keywords: ['create', 'add'],
    needs: 'newNote',
    when: canEdit,
    run: (c) => c.newNote?.(),
  },
  {
    id: 'newPrompt',
    label: 'sidebar.newPrompt',
    group: 'Create',
    keywords: ['create', 'add', 'template', 'saved prompt'],
    needs: 'newPrompt',
    when: canEdit,
    run: (c) => c.newPrompt?.(),
  },
  {
    id: 'newSkill',
    label: 'sidebar.newSkill',
    group: 'Create',
    keywords: ['create', 'add', 'claude', 'agent skill', 'SKILL.md'],
    needs: 'newSkill',
    when: canEdit,
    run: (c) => c.newSkill?.(),
  },
  {
    id: 'newFolder',
    label: 'sidebar.cmd.newFolder',
    group: 'Create',
    keywords: ['create', 'directory'],
    needs: 'newFolder',
    when: canEdit,
    run: (c) => c.newFolder?.(),
  },
  {
    id: 'daily',
    label: 'sidebar.cmd.daily',
    group: 'Create',
    shortcut: 'Mod-Alt-D',
    keywords: ['today', 'journal'],
    needs: 'daily',
    when: inVault,
    run: (c) => c.daily?.(),
  },
  {
    id: 'rename',
    label: 'sidebar.cmd.rename',
    group: 'Note',
    keywords: ['title', 'move'],
    needs: 'rename',
    when: noteEdit,
    run: (c) => c.rename?.(),
  },
  {
    id: 'moveTo',
    label: 'sidebar.moveToFolder',
    group: 'Note',
    needs: 'moveTo',
    when: noteEdit,
    run: (c) => c.moveTo?.(),
  },
  {
    id: 'pin',
    label: (c) => (c.pinned ? t('sidebar.cmd.unpin') : t('sidebar.cmd.pin')),
    group: 'Note',
    keywords: ['favourite', 'favorite', 'sidebar'],
    needs: 'togglePin',
    when: noteOnline,
    run: (c) => c.togglePin?.(),
  },
  {
    id: 'trash',
    label: 'sidebar.cmd.trash',
    group: 'Note',
    keywords: ['delete', 'remove'],
    needs: 'trash',
    when: noteEdit,
    run: (c) => c.trash?.(),
  },
  {
    id: 'read',
    label: 'sidebar.cmd.read',
    group: 'View',
    shortcut: 'Mod-E',
    keywords: ['preview', 'reading', 'edit'],
    needs: 'toggleRead',
    when: hasNote,
    run: (c) => c.toggleRead?.(),
  },
  {
    id: 'focus',
    label: 'sidebar.cmd.focus',
    group: 'View',
    shortcut: 'Mod-.',
    keywords: ['zen', 'distraction'],
    needs: 'toggleFocus',
    when: hasNote,
    run: (c) => c.toggleFocus?.(),
  },
  {
    id: 'openBeside',
    label: 'sidebar.cmd.openBeside',
    group: 'View',
    keywords: ['column', 'split', 'wikilink'],
    needs: 'openBeside',
    when: hasNote,
    run: (c) => c.openBeside?.(),
  },
  {
    id: 'goToHeading',
    label: 'sidebar.cmd.goToHeading',
    group: 'View',
    keywords: ['outline', 'section', 'jump'],
    needs: 'goToHeading',
    when: hasNote,
    run: (c) => c.goToHeading?.(),
  },
  {
    id: 'closeColumn',
    label: 'sidebar.cmd.closeColumn',
    group: 'View',
    shortcut: 'Mod-W',
    needs: 'closeColumn',
    when: hasNote,
    run: (c) => c.closeColumn?.(),
  },
  {
    id: 'keepOffline',
    label: (c) =>
      c.keptOffline?.pinned ? t('sidebar.cmd.stopKeepOffline') : t('sidebar.pin.keep'),
    group: 'Note',
    keywords: ['download', 'files', 'folder'],
    needs: 'toggleKeptOffline',
    // Kept through a parent folder: that folder's menu changes it.
    when: (c) => hasNote(c) && !!c.keptOffline && c.keptOffline.via === undefined,
    run: (c) => c.toggleKeptOffline?.(),
  },
  {
    id: 'publish',
    label: (c) =>
      !c.published
        ? t('sidebar.cmd.publish')
        : canEdit(c)
          ? t('sidebar.cmd.unpublish')
          : t('sidebar.cmd.published'),
    group: 'Note',
    keywords: ['public', 'link', 'share'],
    needs: 'publish',
    when: (c) => noteOnline(c) && (canEdit(c) || !!c.published),
    run: (c) => c.publish?.(),
  },
  {
    id: 'shareNote',
    label: 'sidebar.cmd.shareNote',
    group: 'Note',
    keywords: ['send', 'copy', 'markdown'],
    needs: 'shareNote',
    when: noteOnline,
    run: (c) => c.shareNote?.(),
  },
  {
    id: 'history',
    label: 'sidebar.cmd.history',
    group: 'Note',
    keywords: ['versions', 'restore', 'undo'],
    needs: 'history',
    when: noteOnline,
    run: (c) => c.history?.(),
  },
  {
    id: 'searchText',
    label: 'sidebar.searchInNotes',
    group: 'Library',
    shortcut: 'Mod-Shift-F',
    keywords: ['find', 'full text'],
    needs: 'searchText',
    when: (c) => inVault(c) && !c.offline,
    run: (c) => c.searchText?.(),
  },
  {
    id: 'skills',
    label: 'sidebar.skills',
    group: 'Library',
    keywords: ['claude', 'agent skills', 'SKILL.md', 'download for claude'],
    needs: 'skills',
    when: inVault,
    run: (c) => c.skills?.(),
  },
  {
    id: 'shareVault',
    label: 'sidebar.cmd.shareLibrary',
    group: 'Library',
    keywords: ['members', 'invite'],
    needs: 'shareVault',
    when: (c) => inVault(c) && !c.offline,
    run: (c) => c.shareVault?.(),
  },
  {
    id: 'exportVault',
    label: 'sidebar.cmd.exportLibrary',
    group: 'Library',
    keywords: ['download', 'backup'],
    needs: 'exportVault',
    when: (c) => inVault(c) && !c.offline,
    run: (c) => c.exportVault?.(),
  },
  {
    id: 'importVault',
    label: 'sidebar.importZip',
    group: 'Library',
    keywords: ['upload', 'obsidian'],
    needs: 'importVault',
    when: (c) => canEdit(c) && !c.offline,
    run: (c) => c.importVault?.(),
  },
  {
    id: 'switchVault',
    label: 'sidebar.cmd.switchLibrary',
    group: 'Library',
    needs: 'switchVault',
    when: (c) => (c.vaultCount ?? 0) > 1,
    run: (c) => c.switchVault?.(),
  },
  theme('light'),
  theme('dark'),
  theme('system'),
  {
    id: 'settings',
    label: 'sidebar.cmd.settings',
    group: 'App',
    keywords: ['preferences', 'options', 'accent'],
    needs: 'settings',
    run: (c) => c.settings?.(),
  },
  {
    id: 'installApp',
    label: 'sidebar.cmd.installApp',
    group: 'App',
    keywords: ['pwa', 'home screen', 'desktop', 'offline'],
    needs: 'installApp',
    run: (c) => c.installApp?.(),
  },
  {
    id: 'shortcuts',
    label: 'sidebar.cmd.shortcuts',
    group: 'App',
    shortcut: '?',
    keywords: ['keys', 'help', 'hotkeys'],
    needs: 'showShortcuts',
    run: (c) => c.showShortcuts?.(),
  },
];

/** The commands available in `ctx`, in registry order, bound to it. */
export function buildCommands(ctx: CommandContext): ReadyCommand[] {
  const out: ReadyCommand[] = [];
  for (const c of COMMANDS) {
    if (!ctx[c.needs]) continue;
    if (c.when && !c.when(ctx)) continue;
    out.push({
      id: c.id,
      label: typeof c.label === 'function' ? c.label(ctx) : t(c.label),
      group: c.group,
      shortcut: c.shortcut,
      shortcutLabel: c.shortcut ? shortcutLabel(c.shortcut, ctx.platform) : undefined,
      ariaKeys: c.shortcut ? ariaKeyShortcuts(c.shortcut, ctx.platform) : undefined,
      keywords: c.keywords ?? [],
      run: () => c.run(ctx),
    });
  }
  return out;
}

/** Commands whose label (or keywords, weighed less) fuzzy-match `query`, best first. */
export function filterCommands(query: string, commands: readonly ReadyCommand[]): ReadyCommand[] {
  const q = query.trim();
  if (!q) return [...commands];
  const scored: { c: ReadyCommand; s: number; i: number }[] = [];
  commands.forEach((c, i) => {
    const label = fuzzyScore(q, c.label);
    const kw = Math.max(-1, ...c.keywords.map((k) => fuzzyScore(q, k)));
    const s = Math.max(label >= 0 ? label + 1 : -1, kw);
    if (s >= 0) scored.push({ c, s, i });
  });
  return scored.sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.c);
}

export function currentPlatform(): Platform {
  return typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform)
    ? 'mac'
    : 'other';
}

const MAC: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧', Ctrl: '⌃' };

function parse(spec: string): { mods: string[]; key: string } {
  // The key itself may be '-' or '.', so split off the modifiers only.
  const parts = spec.split('-');
  const mods: string[] = [];
  while (parts.length > 1 && ['Mod', 'Alt', 'Shift', 'Ctrl'].includes(parts[0] ?? '')) {
    mods.push(parts.shift() ?? '');
  }
  return { mods, key: parts.join('-') };
}

/** `Mod-Alt-D` → "Ctrl Alt D" (Windows, Linux) or "⌘⌥D" (Mac). */
export function shortcutLabel(spec: string, platform: Platform): string {
  const { mods, key } = parse(spec);
  if (platform === 'mac') return `${mods.map((m) => MAC[m] ?? m).join('')}${key}`;
  return [...mods.map((m) => (m === 'Mod' ? 'Ctrl' : m)), key].join(' ');
}

/** The `aria-keyshortcuts` value for `spec`: `Mod-E` → "Control+E" (Meta on a Mac). */
export function ariaKeyShortcuts(spec: string, platform: Platform): string {
  const { mods, key } = parse(spec);
  const names: Record<string, string> = {
    Mod: platform === 'mac' ? 'Meta' : 'Control',
    Ctrl: 'Control',
    Alt: 'Alt',
    Shift: 'Shift',
  };
  return [...mods.map((m) => names[m] ?? m), key].join('+');
}

/** Whether a key event is `spec`. Letters match by physical key, since Alt changes the key. */
export function matchesShortcut(e: KeyboardEvent, spec: string, platform: Platform): boolean {
  const { mods, key } = parse(spec);
  const mod = platform === 'mac' ? e.metaKey : e.ctrlKey;
  const other = platform === 'mac' ? e.ctrlKey : e.metaKey;
  const want = (m: string) => mods.includes(m);
  if (mod !== want('Mod') || other !== want('Ctrl') || e.altKey !== want('Alt')) return false;
  if (/^[A-Z]$/.test(key)) {
    if (e.shiftKey !== want('Shift')) return false;
    return e.code === `Key${key}` || e.key.toUpperCase() === key;
  }
  // Punctuation: the produced character decides ('?' is Shift-/ on most layouts).
  if (want('Shift') && !e.shiftKey) return false;
  return e.key === key;
}

/** Shortcuts that are not palette commands, for the shortcuts dialog (labels are catalog keys). */
export const OTHER_SHORTCUTS: readonly { label: MessageKey; shortcut: string }[] = [
  { label: 'sidebar.shortcuts.goAnywhere', shortcut: 'Mod-K' },
  { label: 'sidebar.shortcuts.saveNow', shortcut: 'Mod-S' },
  { label: 'sidebar.shortcuts.followLink', shortcut: 'Mod-Enter' },
];
