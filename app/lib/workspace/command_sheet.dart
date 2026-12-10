// M13 command sheet (the palette): one search field. Plain text goes to a note (fuzzy over
// titles, recent first); `>` lists the commands of the registry (commands.dart), each with
// its shortcut on desktop. A bottom sheet on phones, a centred dialog (at most 640 wide) on
// wider screens. Arrows move, Enter picks, Esc closes.
//
// Also here: [CommandShortcuts], the desktop key bindings (Ctrl/Cmd-K and every command's
// shortcut) around the workspace, and the keyboard shortcuts dialog.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/models.dart';
import '../core/fuzzy.dart';
import '../core/paths.dart' show parentFolder;
import 'commands.dart';

/// Below this width the sheet is a bottom sheet (the trail's phone tier).
const commandSheetPhoneWidth = 700.0;
const _maxWidth = 640.0;

/// Notes listed at most (the field narrows them).
const _maxNotes = 50;

const _hint = 'Go to a note, or type > for commands';

/// What was picked in the sheet: a note to open or a command to run.
sealed class _Pick {
  const _Pick();
}

class _NotePick extends _Pick {
  const _NotePick(this.id);
  final String id;
}

class _CommandPick extends _Pick {
  const _CommandPick(this.command);
  final AppCommand command;
}

/// Opens the sheet; once it is gone, opens the picked note ([onOpen]) or runs the picked
/// command with [ctx], so whatever they show lands above the workspace, not under the sheet.
/// [showShortcuts]: show each command's shortcut (desktop).
Future<void> showCommandSheet(
  BuildContext context, {
  required List<NoteMeta> notes,
  required List<String> recent,
  required List<AppCommand> commands,
  required CommandCtx ctx,
  required void Function(String noteId) onOpen,
  bool? showShortcuts,
  String initialQuery = '',
}) async {
  final sheet = CommandSheet(
    notes: notes,
    recent: recent,
    commands: commands,
    apple: ctx.apple,
    showShortcuts: showShortcuts ?? isDesktopPlatform,
    initialQuery: initialQuery,
  );
  final phone = MediaQuery.sizeOf(context).width < commandSheetPhoneWidth;
  final _Pick? pick;
  if (phone) {
    pick = await showModalBottomSheet<_Pick>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (context) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SizedBox(height: MediaQuery.sizeOf(context).height * 0.7, child: sheet),
      ),
    );
  } else {
    pick = await showDialog<_Pick>(
      context: context,
      builder: (context) => Dialog(
        alignment: Alignment.topCenter,
        insetPadding: const EdgeInsets.fromLTRB(24, 72, 24, 24),
        clipBehavior: Clip.antiAlias,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: _maxWidth, maxHeight: 480),
          child: sheet,
        ),
      ),
    );
  }
  switch (pick) {
    case _NotePick(:final id):
      onOpen(id);
    case _CommandPick(:final command):
      command.run(ctx);
    case null:
      break;
  }
}

class CommandSheet extends StatefulWidget {
  const CommandSheet({
    super.key = const Key('command-sheet'),
    required this.notes,
    required this.recent,
    required this.commands,
    this.apple = false,
    this.showShortcuts = false,
    this.initialQuery = '',
  });

  final List<NoteMeta> notes;

  /// Recently opened note ids, newest first.
  final List<String> recent;
  final List<AppCommand> commands;
  final bool apple;
  final bool showShortcuts;
  final String initialQuery;

  @override
  State<CommandSheet> createState() => _CommandSheetState();
}

class _CommandSheetState extends State<CommandSheet> {
  late final _field = TextEditingController(text: widget.initialQuery);
  final _selectedKey = GlobalKey();
  int _selected = 0;

  String get _query => _field.text;
  bool get _commandMode => _query.trimLeft().startsWith('>');

  List<_Pick> _results() {
    if (_commandMode) {
      final q = _query.trimLeft().substring(1);
      return [for (final c in filterCommands(q, widget.commands)) _CommandPick(c)];
    }
    return [
      for (final n in noteMatches(_query, widget.notes, recent: widget.recent).take(_maxNotes)) _NotePick(n.id),
    ];
  }

  @override
  void dispose() {
    _field.dispose();
    super.dispose();
  }

  void _pick(List<_Pick> results, int i) {
    if (i < 0 || i >= results.length) return;
    Navigator.of(context).pop(results[i]);
  }

  void _move(int by, int count) {
    if (count == 0) return;
    // No wrapping: the next row is always built (cache extent), so it can be scrolled to.
    setState(() => _selected = (_selected + by).clamp(0, count - 1));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final row = _selectedKey.currentContext;
      if (row == null) return;
      Scrollable.ensureVisible(row,
          alignmentPolicy: by > 0
              ? ScrollPositionAlignmentPolicy.keepVisibleAtEnd
              : ScrollPositionAlignmentPolicy.keepVisibleAtStart);
    });
  }

  KeyEventResult _onKey(FocusNode _, KeyEvent e, List<_Pick> results) {
    if (e is KeyUpEvent) return KeyEventResult.ignored;
    switch (e.logicalKey) {
      case LogicalKeyboardKey.arrowDown:
        _move(1, results.length);
        return KeyEventResult.handled;
      case LogicalKeyboardKey.arrowUp:
        _move(-1, results.length);
        return KeyEventResult.handled;
      case LogicalKeyboardKey.enter || LogicalKeyboardKey.numpadEnter:
        if (e is KeyDownEvent) _pick(results, _selected);
        return KeyEventResult.handled;
      case LogicalKeyboardKey.escape:
        if (e is KeyDownEvent) Navigator.of(context).maybePop();
        return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final results = _results();
    if (_selected >= results.length) _selected = 0;
    final byId = {for (final n in widget.notes) n.id: n};
    return Material(
      type: MaterialType.transparency,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Focus(
              canRequestFocus: false,
              skipTraversal: true,
              onKeyEvent: (node, e) => _onKey(node, e, results),
              child: TextField(
                key: const Key('command-field'),
                controller: _field,
                autofocus: true,
                textInputAction: TextInputAction.go,
                decoration: InputDecoration(
                  hintText: _hint,
                  prefixIcon: Icon(_commandMode ? Icons.chevron_right : Icons.search),
                  border: const OutlineInputBorder(),
                ),
                onChanged: (_) => setState(() => _selected = 0),
                onSubmitted: (_) => _pick(results, _selected),
              ),
            ),
          ),
          Flexible(
            child: results.isEmpty
                ? Padding(
                    padding: const EdgeInsets.all(24),
                    child: Text(
                      _commandMode ? 'No commands match.' : 'No notes match.',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
                    ),
                  )
                : ListView.builder(
                    shrinkWrap: true,
                    padding: const EdgeInsets.only(bottom: 8),
                    itemCount: results.length,
                    itemBuilder: (context, i) {
                      final selected = i == _selected;
                      final r = results[i];
                      final Widget tile = switch (r) {
                        _NotePick(:final id) => ListTile(
                            key: ValueKey('note:$id'),
                            selected: selected,
                            leading: const Icon(Icons.description_outlined),
                            title: Text(byId[id]?.title ?? id, overflow: TextOverflow.ellipsis),
                            subtitle: switch (parentFolder(byId[id]?.path ?? '')) {
                              '' => null,
                              final folder => Text(folder, overflow: TextOverflow.ellipsis),
                            },
                            onTap: () => _pick(results, i),
                          ),
                        _CommandPick(:final command) => ListTile(
                            key: ValueKey('cmd:${command.id}'),
                            selected: selected,
                            title: Text(command.label),
                            trailing: widget.showShortcuts && command.shortcut != null
                                ? Text(
                                    shortcutLabel(command.shortcut!, apple: widget.apple),
                                    style: theme.textTheme.labelMedium?.copyWith(color: scheme.onSurfaceVariant),
                                  )
                                : null,
                            onTap: () => _pick(results, i),
                          ),
                      };
                      return selected ? KeyedSubtree(key: _selectedKey, child: tile) : tile;
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

/* ── desktop shortcuts ── */

class _PaletteIntent extends Intent {
  const _PaletteIntent();
}

class _CommandIntent extends Intent {
  const _CommandIntent(this.command);
  final AppCommand command;
}

/// Whether the keyboard focus is in a text field (typing).
bool _typing() => primaryFocus?.context?.findAncestorStateOfType<EditableTextState>() != null;

class _RunCommand extends Action<_CommandIntent> {
  _RunCommand(this.ctx);
  final CommandCtx ctx;

  /// A plain character (`?`) is typed text while a text field has focus.
  @override
  bool isEnabled(_CommandIntent intent) => !(intent.command.shortcut is CharacterActivator && _typing());

  @override
  Object? invoke(_CommandIntent intent) {
    intent.command.run(ctx);
    return null;
  }
}

/// The desktop key bindings for the workspace around [child]: Ctrl/Cmd-K ([onPalette]) and
/// the shortcut of every command available in [ctx]. Off when [enabled] is false (phones).
class CommandShortcuts extends StatelessWidget {
  const CommandShortcuts({
    super.key,
    required this.ctx,
    required this.onPalette,
    required this.child,
    this.enabled = true,
  });

  final CommandCtx ctx;
  final VoidCallback onPalette;
  final Widget child;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    if (!enabled) return child;
    return Shortcuts(
      shortcuts: {
        paletteShortcut(apple: ctx.apple): const _PaletteIntent(),
        for (final c in buildCommands(ctx))
          if (c.shortcut != null) c.shortcut!: _CommandIntent(c),
      },
      child: Actions(
        actions: {
          _PaletteIntent: CallbackAction<_PaletteIntent>(onInvoke: (_) {
            onPalette();
            return null;
          }),
          _CommandIntent: _RunCommand(ctx),
        },
        // Something to hold the focus before anything is tapped, so keys reach the bindings.
        child: Focus(autofocus: true, skipTraversal: true, child: child),
      ),
    );
  }
}

/* ── keyboard shortcuts dialog ── */

Future<void> showShortcutsDialog(BuildContext context, {required List<AppCommand> commands, required bool apple}) {
  final rows = <(String, String)>[
    ('Go to a note or run a command', shortcutLabel(paletteShortcut(apple: apple), apple: apple)),
    for (final c in commands)
      if (c.shortcut != null) (c.label, shortcutLabel(c.shortcut!, apple: apple)),
  ];
  return showDialog<void>(
    context: context,
    builder: (context) {
      final theme = Theme.of(context);
      return AlertDialog(
        title: const Text('Keyboard shortcuts'),
        content: SizedBox(
          width: 400,
          child: ListView(
            shrinkWrap: true,
            children: [
              for (final (label, keys) in rows)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(label),
                  trailing: DecoratedBox(
                    decoration: BoxDecoration(
                      color: theme.colorScheme.surfaceContainerHighest,
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      child: Text(keys, style: theme.textTheme.labelLarge),
                    ),
                  ),
                ),
            ],
          ),
        ),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Close'))],
      );
    },
  );
}
