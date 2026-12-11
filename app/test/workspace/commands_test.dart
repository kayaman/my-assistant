// M13 command registry: the when-rules mirror the note menu, the vault menu and the app bar
// (see workspace_offline_test.dart for the same rules on the menus).
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/commands.dart';

void _noop() {}

/// Every callback set, so only the when-rules decide.
CommandCtx ctx({
  Role? role = Role.editor,
  bool offline = false,
  String? noteId = 'n1',
  bool pinned = false,
  bool published = false,
  bool blocked = false,
  bool? keptOffline = false,
  String? keptVia,
  ThemeMode themeMode = ThemeMode.system,
  bool apple = false,
  bool shell = true,
  List<String>? ran,
}) {
  VoidCallback cb(String id) => ran == null ? _noop : () => ran.add(id);
  return CommandCtx(
    role: role,
    offline: offline,
    noteId: noteId,
    pinned: pinned,
    published: published,
    blocked: blocked,
    keptOffline: keptOffline,
    keptVia: keptVia,
    themeMode: themeMode,
    apple: apple,
    newNote: cb('newNote'),
    newPrompt: cb('newPrompt'),
    newSkill: cb('newSkill'),
    newFromTemplate: cb('newFromTemplate'),
    newFolder: cb('newFolder'),
    daily: cb('daily'),
    rename: cb('rename'),
    moveTo: cb('moveTo'),
    togglePin: cb('togglePin'),
    trash: cb('trash'),
    share: cb('share'),
    download: cb('download'),
    copyLink: cb('copyLink'),
    togglePublish: cb('togglePublish'),
    history: cb('history'),
    toggleKeptOffline: cb('toggleKeptOffline'),
    searchText: cb('searchText'),
    files: cb('files'),
    skills: cb('skills'),
    tasks: cb('tasks'),
    openTrash: cb('openTrash'),
    shareVault: cb('shareVault'),
    exportVault: cb('exportVault'),
    importVault: cb('importVault'),
    switchVault: cb('switchVault'),
    setTheme: (m) => ran?.add('theme:${m.name}'),
    settings: cb('settings'),
    showShortcuts: cb('showShortcuts'),
    toggleFocus: shell ? cb('toggleFocus') : null,
    toggleRead: shell ? cb('toggleRead') : null,
    openBeside: shell ? cb('openBeside') : null,
    closeColumn: shell ? cb('closeColumn') : null,
    goToHeading: shell ? cb('goToHeading') : null,
  );
}

Set<String> ids(CommandCtx c) => {for (final cmd in buildCommands(c)) cmd.id};

const noteServer = {'pin', 'publish', 'history'};
const noteEdit = {'rename', 'moveTo', 'trash'};
const vaultServer = {'tasks', 'openTrash', 'shareVault', 'exportVault', 'importVault'};

void main() {
  test('an editor online with a note open gets every action', () {
    expect(ids(ctx()), containsAll([
      'newNote', 'newPrompt', 'newSkill', 'newFromTemplate', 'newFolder', 'daily', ...noteEdit, ...noteServer,
      'share', 'download', 'keepOffline', 'searchText', 'files', 'skills', ...vaultServer, 'switchVault',
      'theme:light', 'theme:dark', 'settings', 'shortcuts',
      'read', 'focus', 'openBeside', 'goToHeading', 'closeColumn',
    ]));
    // The current theme is not offered again; copy link only for a published note.
    expect(ids(ctx()), isNot(contains('theme:system')));
    expect(ids(ctx()), isNot(contains('copyLink')));
    expect(ids(ctx(published: true)), contains('copyLink'));
  });

  test('a viewer gets nothing that writes to the vault', () {
    final got = ids(ctx(role: Role.viewer));
    for (final id in ['newNote', 'newPrompt', 'newSkill', 'newFromTemplate', 'newFolder', 'daily', ...noteEdit, 'publish', 'importVault']) {
      expect(got, isNot(contains(id)), reason: id);
    }
    // Pins are per user; share, download and the vault screens stay.
    expect(got, containsAll(['pin', 'share', 'download', 'history', 'tasks', 'exportVault', 'searchText', 'skills']));
    // A published note: a viewer can still copy its link.
    expect(ids(ctx(role: Role.viewer, published: true)), contains('copyLink'));
  });

  test('offline: what needs the server is gone; rename, move, trash and creating stay', () {
    final got = ids(ctx(offline: true));
    for (final id in [...noteServer, ...vaultServer]) {
      expect(got, isNot(contains(id)), reason: id);
    }
    expect(got, containsAll(['newNote', 'newSkill', 'newFolder', 'daily', ...noteEdit, 'share', 'download', 'files', 'skills', 'searchText']));
  });

  test('a note made offline has no server actions until it reaches the server', () {
    final got = ids(ctx(noteId: 'local:abc'));
    for (final id in noteServer) {
      expect(got, isNot(contains(id)), reason: id);
    }
    expect(got, containsAll(noteEdit));
  });

  test('a note with a refused change can’t be renamed, moved or trashed', () {
    final got = ids(ctx(blocked: true));
    for (final id in noteEdit) {
      expect(got, isNot(contains(id)), reason: id);
    }
    expect(got, contains('pin'));
  });

  test('no note open: no note or column actions', () {
    final got = ids(ctx(noteId: null));
    for (final id in [...noteEdit, ...noteServer, 'share', 'download', 'copyLink', 'keepOffline', 'read', 'focus',
      'openBeside', 'goToHeading', 'closeColumn']) {
      expect(got, isNot(contains(id)), reason: id);
    }
    expect(got, containsAll(['newNote', 'daily', 'searchText', 'files', 'settings']));
  });

  test('no vault: only the app commands', () {
    expect(ids(ctx(role: null, noteId: null)), {'theme:light', 'theme:dark', 'settings', 'shortcuts'});
  });

  test('a command whose callback the shell has not supplied is hidden', () {
    final got = ids(ctx(shell: false));
    for (final id in ['read', 'focus', 'openBeside', 'goToHeading', 'closeColumn']) {
      expect(got, isNot(contains(id)), reason: id);
    }
    expect(ids(const CommandCtx(role: Role.editor, noteId: 'n1')), isEmpty);
  });

  test('labels follow the note: pin/unpin, publish/stop, keep/stop keeping offline', () {
    String label(CommandCtx c, String id) => buildCommands(c).firstWhere((x) => x.id == id).label;
    expect(label(ctx(), 'pin'), 'Pin note');
    expect(label(ctx(pinned: true), 'pin'), 'Unpin note');
    expect(label(ctx(), 'publish'), 'Publish to the web');
    expect(label(ctx(published: true), 'publish'), 'Stop publishing');
    expect(label(ctx(), 'keepOffline'), 'Keep attachments offline');
    expect(label(ctx(keptOffline: true), 'keepOffline'), 'Stop keeping attachments offline');
  });

  test('keep offline: only with a sync engine, and not when kept through a parent folder', () {
    expect(ids(ctx(keptOffline: null)), isNot(contains('keepOffline')));
    expect(ids(ctx(keptOffline: true, keptVia: 'Projects')), isNot(contains('keepOffline')));
  });

  test('run calls the callback', () {
    final ran = <String>[];
    final c = ctx(ran: ran);
    for (final cmd in buildCommands(c)) {
      cmd.run(c);
    }
    expect(ran, containsAll(['newNote', 'rename', 'togglePin', 'theme:light', 'theme:dark', 'toggleRead']));
  });

  group('shortcuts', () {
    AppCommand cmd(CommandCtx c, String id) => buildCommands(c).firstWhere((x) => x.id == id);

    test('Ctrl on Linux and Windows, Cmd on Apple', () {
      final read = cmd(ctx(), 'read').shortcut as SingleActivator;
      expect((read.trigger, read.control, read.meta), (LogicalKeyboardKey.keyE, true, false));
      final mac = cmd(ctx(apple: true), 'read').shortcut as SingleActivator;
      expect((mac.trigger, mac.control, mac.meta), (LogicalKeyboardKey.keyE, false, true));
    });

    test('labels', () {
      expect(shortcutLabel(cmd(ctx(), 'daily').shortcut!, apple: false), 'Ctrl Alt D');
      expect(shortcutLabel(cmd(ctx(apple: true), 'daily').shortcut!, apple: true), '⌘⌥D');
      expect(shortcutLabel(cmd(ctx(), 'focus').shortcut!, apple: false), 'Ctrl .');
      expect(shortcutLabel(cmd(ctx(), 'searchText').shortcut!, apple: false), 'Ctrl Shift F');
      expect(shortcutLabel(cmd(ctx(), 'shortcuts').shortcut!, apple: false), '?');
      expect(shortcutLabel(paletteShortcut(apple: false), apple: false), 'Ctrl K');
    });

    test('no two commands share a shortcut', () {
      final seen = <String>{};
      for (final c in buildCommands(ctx())) {
        final s = c.shortcut;
        if (s != null) expect(seen.add(shortcutLabel(s, apple: false)), isTrue, reason: c.id);
      }
      expect(seen, isNot(contains('Ctrl K')));
    });
  });

  test('filterCommands matches labels and keywords, best first', () {
    final all = buildCommands(ctx());
    expect(filterCommands('', all).length, all.length);
    expect(filterCommands('rename', all).first.id, 'rename');
    expect(filterCommands('delete', all).map((c) => c.id), contains('trash'));
    expect(filterCommands('zzzz', all), isEmpty);
  });
}
