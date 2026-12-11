// M13 command registry: one list of actions feeds the command sheet (`>`), the desktop
// shortcuts and the keyboard shortcuts dialog. Port of web/src/commands.ts; keep the ids,
// labels, groups and shortcuts in step.
//
// Each command says when it applies (role, offline, an open note) and which callback runs
// it. A command whose callback the shell does not supply is hidden, so parts of the shell
// can land one at a time. The rules mirror the note menu (note_actions.dart), the vault
// menu and the app bar: server-only actions are off offline and for a note made offline;
// rename, move and trash work offline but not on a note with a refused change; anything
// that writes to the vault needs the editor role.
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/models.dart';
import '../core/fuzzy.dart' show fuzzyScore;
import '../offline/outbox.dart' show isTempId;

enum CommandGroup { create, note, view, vault, app }

/// What the commands see: the vault and the active note, and the callbacks that run them.
class CommandCtx {
  const CommandCtx({
    this.role,
    this.offline = false,
    this.noteId,
    this.noteTitle,
    this.pinned = false,
    this.published = false,
    this.blocked = false,
    this.keptOffline,
    this.keptVia,
    this.themeMode = ThemeMode.system,
    this.apple = false,
    this.newNote,
    this.newPrompt,
    this.newSkill,
    this.newFromTemplate,
    this.newFolder,
    this.daily,
    this.rename,
    this.moveTo,
    this.togglePin,
    this.trash,
    this.share,
    this.download,
    this.copyLink,
    this.togglePublish,
    this.history,
    this.toggleKeptOffline,
    this.searchText,
    this.files,
    this.prompts,
    this.skills,
    this.tasks,
    this.openTrash,
    this.shareVault,
    this.exportVault,
    this.importVault,
    this.switchVault,
    this.setTheme,
    this.settings,
    this.showShortcuts,
    this.toggleFocus,
    this.toggleRead,
    this.openBeside,
    this.closeColumn,
    this.goToHeading,
  });

  /// The user's role in the open vault; null without a vault.
  final Role? role;

  /// No connection (the vault's sync status).
  final bool offline;

  /// The active note (column), if any.
  final String? noteId;
  final String? noteTitle;
  final bool pinned;
  final bool published;

  /// M11a: the active note waits on a refused or conflicting change; rename, move and trash
  /// wait until it is resolved.
  final bool blocked;

  /// M11b: whether the attachments of the active note's folder are kept on this device;
  /// null when that does not apply (no sync engine, or a server that doesn't list files).
  final bool? keptOffline;

  /// Kept through this parent folder: that folder's menu changes it, not this command.
  final String? keptVia;

  final ThemeMode themeMode;

  /// macOS or iOS: shortcuts use Cmd instead of Ctrl.
  final bool apple;

  // Create.
  final VoidCallback? newNote;

  /// A note in Prompts/ from the starter text.
  final VoidCallback? newPrompt;

  /// A skill: asks for its name, then `Skills/<name>/SKILL.md` from the starter text.
  final VoidCallback? newSkill;
  final VoidCallback? newFromTemplate;
  final VoidCallback? newFolder;
  final VoidCallback? daily;

  // The active note.
  final VoidCallback? rename;
  final VoidCallback? moveTo;
  final VoidCallback? togglePin;
  final VoidCallback? trash;
  final VoidCallback? share;
  final VoidCallback? download;
  final VoidCallback? copyLink;

  /// Publish, or stop publishing when [published].
  final VoidCallback? togglePublish;
  final VoidCallback? history;
  final VoidCallback? toggleKeptOffline;

  // The vault.
  final VoidCallback? searchText;
  final VoidCallback? files;

  /// The prompt library.
  final VoidCallback? prompts;

  /// The Skills screen.
  final VoidCallback? skills;
  final VoidCallback? tasks;

  /// The trash screen (not "move to trash").
  final VoidCallback? openTrash;

  /// Members (share the vault with people).
  final VoidCallback? shareVault;
  final VoidCallback? exportVault;
  final VoidCallback? importVault;
  final VoidCallback? switchVault;

  // The app.
  final void Function(ThemeMode mode)? setTheme;
  final VoidCallback? settings;
  final VoidCallback? showShortcuts;

  // The trail shell (M13): null until the shell supplies them.
  final VoidCallback? toggleFocus;
  final VoidCallback? toggleRead;
  final VoidCallback? openBeside;
  final VoidCallback? closeColumn;
  final VoidCallback? goToHeading;

  bool get inVault => role != null;
  bool get canEdit => role?.atLeast(Role.editor) ?? false;
  bool get hasNote => noteId != null;

  /// Server-only note actions (pins, publish, history): like the note menu's `online`.
  bool get noteOnline => hasNote && !offline && !isTempId(noteId!);

  /// Rename, move and trash: editors, offline too, not on a note with a refused change.
  bool get noteEdit => hasNote && canEdit && !blocked;
}

/// One action, bound to the context it was built for.
class AppCommand {
  const AppCommand({
    required this.id,
    required this.label,
    required this.group,
    this.shortcut,
    this.keywords = const [],
    required this.when,
    required this.run,
  });

  final String id;
  final String label;
  final CommandGroup group;

  /// A [SingleActivator], or a [CharacterActivator] for `?`.
  final ShortcutActivator? shortcut;

  /// Extra words the sheet matches (not shown).
  final List<String> keywords;
  final bool Function(CommandCtx ctx) when;
  final void Function(CommandCtx ctx) run;
}

/// Whether this platform gets Cmd shortcuts.
bool get isApplePlatform =>
    defaultTargetPlatform == TargetPlatform.macOS || defaultTargetPlatform == TargetPlatform.iOS;

/// Whether this platform is a desktop one (shortcut labels and global shortcuts).
bool get isDesktopPlatform => switch (defaultTargetPlatform) {
      TargetPlatform.macOS || TargetPlatform.linux || TargetPlatform.windows => true,
      _ => false,
    };

SingleActivator _mod(LogicalKeyboardKey key, bool apple, {bool alt = false, bool shift = false}) =>
    SingleActivator(key, control: !apple, meta: apple, alt: alt, shift: shift);

/// Ctrl/Cmd-K: open the command sheet. Not a command itself (the sheet is where they run).
SingleActivator paletteShortcut({required bool apple}) => _mod(LogicalKeyboardKey.keyK, apple);

/// `Ctrl Alt D` (Windows, Linux) or `⌘⌥D` (Apple), like web shortcutLabel.
String shortcutLabel(ShortcutActivator s, {required bool apple}) {
  if (s is CharacterActivator) return s.character;
  if (s is! SingleActivator) return '';
  final key = s.trigger.keyLabel;
  if (apple) {
    return [if (s.meta) '⌘', if (s.control) '⌃', if (s.alt) '⌥', if (s.shift) '⇧', key].join();
  }
  return [if (s.control) 'Ctrl', if (s.meta) 'Meta', if (s.alt) 'Alt', if (s.shift) 'Shift', key].join(' ');
}

typedef _Spec = ({
  String id,
  String Function(CommandCtx c) label,
  CommandGroup group,
  ShortcutActivator? Function(bool apple)? shortcut,
  List<String> keywords,
  Object? Function(CommandCtx c) needs,
  bool Function(CommandCtx c) when,
  void Function(CommandCtx c) run,
});

_Spec _cmd(
  String id,
  String label,
  CommandGroup group, {
  String Function(CommandCtx c)? labelOf,
  ShortcutActivator? Function(bool apple)? shortcut,
  List<String> keywords = const [],
  required Object? Function(CommandCtx c) needs,
  bool Function(CommandCtx c)? when,
  required void Function(CommandCtx c) run,
}) =>
    (
      id: id,
      label: labelOf ?? (_) => label,
      group: group,
      shortcut: shortcut,
      keywords: keywords,
      needs: needs,
      when: when ?? (_) => true,
      run: run,
    );

_Spec _theme(ThemeMode mode, String name) => _cmd(
      'theme:${mode.name}',
      'Theme: $name',
      CommandGroup.app,
      keywords: ['appearance', 'colour', 'color', mode == ThemeMode.system ? 'auto' : 'mode'],
      needs: (c) => c.setTheme,
      when: (c) => c.themeMode != mode,
      run: (c) => c.setTheme?.call(mode),
    );

final List<_Spec> _registry = [
  _cmd('newNote', 'New note', CommandGroup.create,
      keywords: ['create', 'add'], needs: (c) => c.newNote, when: (c) => c.canEdit, run: (c) => c.newNote?.call()),
  _cmd('newPrompt', 'New prompt', CommandGroup.create,
      keywords: ['create', 'add', 'template', 'saved prompt'],
      needs: (c) => c.newPrompt,
      when: (c) => c.canEdit,
      run: (c) => c.newPrompt?.call()),
  _cmd('newSkill', 'New skill', CommandGroup.create,
      keywords: ['create', 'add', 'claude', 'agent skill', 'SKILL.md'],
      needs: (c) => c.newSkill,
      when: (c) => c.canEdit,
      run: (c) => c.newSkill?.call()),
  _cmd('newFromTemplate', 'New note from template…', CommandGroup.create,
      keywords: ['create', 'template'],
      needs: (c) => c.newFromTemplate,
      when: (c) => c.canEdit,
      run: (c) => c.newFromTemplate?.call()),
  _cmd('newFolder', 'New folder…', CommandGroup.create,
      keywords: ['create', 'directory'],
      needs: (c) => c.newFolder,
      when: (c) => c.canEdit,
      run: (c) => c.newFolder?.call()),
  // Like the app bar's Today's note button: editors (it may create the note).
  _cmd('daily', 'Daily note', CommandGroup.create,
      shortcut: (a) => _mod(LogicalKeyboardKey.keyD, a, alt: true),
      keywords: ['today', 'journal'],
      needs: (c) => c.daily,
      when: (c) => c.canEdit,
      run: (c) => c.daily?.call()),
  _cmd('rename', 'Rename note…', CommandGroup.note,
      keywords: ['title', 'move'], needs: (c) => c.rename, when: (c) => c.noteEdit, run: (c) => c.rename?.call()),
  _cmd('moveTo', 'Move to folder…', CommandGroup.note,
      needs: (c) => c.moveTo, when: (c) => c.noteEdit, run: (c) => c.moveTo?.call()),
  _cmd('pin', 'Pin note', CommandGroup.note,
      labelOf: (c) => c.pinned ? 'Unpin note' : 'Pin note',
      keywords: ['favourite', 'favorite', 'sidebar'],
      needs: (c) => c.togglePin,
      when: (c) => c.noteOnline,
      run: (c) => c.togglePin?.call()),
  _cmd('trash', 'Move note to trash', CommandGroup.note,
      keywords: ['delete', 'remove'], needs: (c) => c.trash, when: (c) => c.noteEdit, run: (c) => c.trash?.call()),
  _cmd('share', 'Share note…', CommandGroup.note,
      keywords: ['send', 'export'], needs: (c) => c.share, when: (c) => c.hasNote, run: (c) => c.share?.call()),
  _cmd('download', 'Download note…', CommandGroup.note,
      keywords: ['save', 'markdown', 'zip'],
      needs: (c) => c.download,
      when: (c) => c.hasNote,
      run: (c) => c.download?.call()),
  _cmd('read', 'Read mode', CommandGroup.view,
      shortcut: (a) => _mod(LogicalKeyboardKey.keyE, a),
      keywords: ['preview', 'reading', 'edit'],
      needs: (c) => c.toggleRead,
      when: (c) => c.hasNote,
      run: (c) => c.toggleRead?.call()),
  _cmd('focus', 'Focus mode', CommandGroup.view,
      shortcut: (a) => _mod(LogicalKeyboardKey.period, a),
      keywords: ['zen', 'distraction'],
      needs: (c) => c.toggleFocus,
      when: (c) => c.hasNote,
      run: (c) => c.toggleFocus?.call()),
  _cmd('openBeside', 'Open link beside…', CommandGroup.view,
      keywords: ['column', 'split', 'wikilink'],
      needs: (c) => c.openBeside,
      when: (c) => c.hasNote,
      run: (c) => c.openBeside?.call()),
  _cmd('goToHeading', 'Go to heading…', CommandGroup.view,
      keywords: ['outline', 'section', 'jump'],
      needs: (c) => c.goToHeading,
      when: (c) => c.hasNote,
      run: (c) => c.goToHeading?.call()),
  _cmd('closeColumn', 'Close column', CommandGroup.view,
      shortcut: (a) => _mod(LogicalKeyboardKey.keyW, a),
      needs: (c) => c.closeColumn,
      when: (c) => c.hasNote,
      run: (c) => c.closeColumn?.call()),
  _cmd('keepOffline', 'Keep attachments offline', CommandGroup.note,
      labelOf: (c) => c.keptOffline == true ? 'Stop keeping attachments offline' : 'Keep attachments offline',
      keywords: ['download', 'files', 'folder'],
      needs: (c) => c.toggleKeptOffline,
      when: (c) => c.hasNote && c.keptOffline != null && c.keptVia == null,
      run: (c) => c.toggleKeptOffline?.call()),
  _cmd('publish', 'Publish to the web', CommandGroup.note,
      labelOf: (c) => c.published ? 'Stop publishing' : 'Publish to the web',
      keywords: ['public', 'link', 'share', 'unpublish'],
      needs: (c) => c.togglePublish,
      when: (c) => c.noteOnline && c.canEdit,
      run: (c) => c.togglePublish?.call()),
  _cmd('copyLink', 'Copy public link', CommandGroup.note,
      keywords: ['published', 'url'],
      needs: (c) => c.copyLink,
      when: (c) => c.hasNote && c.published,
      run: (c) => c.copyLink?.call()),
  _cmd('history', 'Version history', CommandGroup.note,
      keywords: ['versions', 'restore', 'undo'],
      needs: (c) => c.history,
      when: (c) => c.noteOnline,
      run: (c) => c.history?.call()),
  // Offline the search falls back to titles of the local copy, so it stays.
  _cmd('searchText', 'Search in notes', CommandGroup.vault,
      shortcut: (a) => _mod(LogicalKeyboardKey.keyF, a, shift: true),
      keywords: ['find', 'full text'],
      needs: (c) => c.searchText,
      when: (c) => c.inVault,
      run: (c) => c.searchText?.call()),
  _cmd('files', 'Files', CommandGroup.vault,
      keywords: ['attachments', 'upload'], needs: (c) => c.files, when: (c) => c.inVault, run: (c) => c.files?.call()),
  _cmd('prompts', 'Prompts', CommandGroup.vault,
      keywords: ['library', 'saved prompts'],
      needs: (c) => c.prompts,
      when: (c) => c.inVault,
      run: (c) => c.prompts?.call()),
  _cmd('skills', 'Skills', CommandGroup.vault,
      keywords: ['claude', 'agent skills', 'SKILL.md', 'download for claude'],
      needs: (c) => c.skills,
      when: (c) => c.inVault,
      run: (c) => c.skills?.call()),
  _cmd('tasks', 'Tasks', CommandGroup.vault,
      keywords: ['todo', 'checklist'],
      needs: (c) => c.tasks,
      when: (c) => c.inVault && !c.offline,
      run: (c) => c.tasks?.call()),
  _cmd('openTrash', 'Trash', CommandGroup.vault,
      keywords: ['deleted', 'restore'],
      needs: (c) => c.openTrash,
      when: (c) => c.inVault && !c.offline,
      run: (c) => c.openTrash?.call()),
  _cmd('shareVault', 'Share vault…', CommandGroup.vault,
      keywords: ['members', 'invite'],
      needs: (c) => c.shareVault,
      when: (c) => c.inVault && !c.offline,
      run: (c) => c.shareVault?.call()),
  _cmd('exportVault', 'Export vault (.zip)…', CommandGroup.vault,
      keywords: ['download', 'backup'],
      needs: (c) => c.exportVault,
      when: (c) => c.inVault && !c.offline,
      run: (c) => c.exportVault?.call()),
  _cmd('importVault', 'Import a .zip…', CommandGroup.vault,
      keywords: ['upload', 'obsidian'],
      needs: (c) => c.importVault,
      when: (c) => c.canEdit && !c.offline,
      run: (c) => c.importVault?.call()),
  _cmd('switchVault', 'Switch vault…', CommandGroup.vault,
      keywords: ['all vaults'],
      needs: (c) => c.switchVault,
      when: (c) => c.inVault,
      run: (c) => c.switchVault?.call()),
  _theme(ThemeMode.light, 'light'),
  _theme(ThemeMode.dark, 'dark'),
  _theme(ThemeMode.system, 'system'),
  _cmd('settings', 'Settings', CommandGroup.app,
      keywords: ['preferences', 'options', 'accent'], needs: (c) => c.settings, run: (c) => c.settings?.call()),
  _cmd('shortcuts', 'Show keyboard shortcuts', CommandGroup.app,
      shortcut: (_) => const CharacterActivator('?'),
      keywords: ['keys', 'help', 'hotkeys'],
      needs: (c) => c.showShortcuts,
      run: (c) => c.showShortcuts?.call()),
];

/// The commands available in [ctx], in registry order.
List<AppCommand> buildCommands(CommandCtx ctx) => [
      for (final s in _registry)
        if (s.needs(ctx) != null && s.when(ctx))
          AppCommand(
            id: s.id,
            label: s.label(ctx),
            group: s.group,
            shortcut: s.shortcut?.call(ctx.apple),
            keywords: s.keywords,
            when: s.when,
            run: s.run,
          ),
    ];

/// Commands whose label (or keywords, weighed less) fuzzy-match [query], best first.
List<AppCommand> filterCommands(String query, List<AppCommand> commands) {
  final q = query.trim();
  if (q.isEmpty) return [...commands];
  final scored = <(AppCommand, double, int)>[];
  for (var i = 0; i < commands.length; i++) {
    final c = commands[i];
    final label = fuzzyScore(q, c.label);
    var kw = -1.0;
    for (final k in c.keywords) {
      final s = fuzzyScore(q, k);
      if (s > kw) kw = s;
    }
    final s = label >= 0 && label + 1 > kw ? label + 1 : kw;
    if (s >= 0) scored.add((c, s, i));
  }
  scored.sort((a, b) {
    final d = b.$2.compareTo(a.$2);
    return d != 0 ? d : a.$3.compareTo(b.$3);
  });
  return [for (final (c, _, _) in scored) c];
}
