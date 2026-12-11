// M13, tablet and desktop: the 56 px rail at the left. Brand mark, Folders, Search (the
// command palette), Today's note, Tasks, Trash and the vault menu at the top; the sync dot,
// the vault switcher and the account menu at the bottom.
import 'package:flutter/material.dart';

import '../../offline/sync_engine.dart' show SyncStatus;
import '../../theme/app_theme.dart';
import '../../theme/brand_mark.dart';

class TrailRail extends StatelessWidget {
  const TrailRail({
    super.key,
    required this.foldersOpen,
    required this.onToggleFolders,
    required this.onSearch,
    required this.onPrompts,
    this.promptsShown = false,
    required this.onTasks,
    required this.onTrash,
    this.offlineHint = '',
    this.onDaily,
    this.onBack,
    this.onSwitchVault,
    this.vaultMenu,
    this.syncDot,
    this.trailing = const [],
  });

  final bool foldersOpen;
  final VoidCallback onToggleFolders;

  /// Search / go to or do anything: the command palette (the search screen until then).
  final VoidCallback onSearch;

  /// The prompt library; [promptsShown] while it is the page (no note open).
  final VoidCallback onPrompts;
  final bool promptsShown;

  /// Null while offline (with [offlineHint] in the tooltip).
  final VoidCallback? onTasks;
  final VoidCallback? onTrash;
  final String offlineHint;

  /// Today's note (editors only).
  final VoidCallback? onDaily;

  /// Set when the workspace was pushed over the vault list: a back button on top.
  final VoidCallback? onBack;
  final VoidCallback? onSwitchVault;

  /// The vault menu (files, members, export, import...).
  final Widget? vaultMenu;

  /// The sync status dot, when there is something to say.
  final Widget? syncDot;

  /// At the bottom: the account menu.
  final List<Widget> trailing;

  String _hint(String label, VoidCallback? on) =>
      on == null && offlineHint.isNotEmpty ? '$label ($offlineHint)' : label;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Material(
      key: const Key('trail-rail'),
      color: t.pane,
      shape: Border(right: BorderSide(color: t.line, width: 2)),
      child: SizedBox(
        width: NotesTokens.railWidth,
        child: SafeArea(
          right: false,
          child: Column(
            children: [
              Expanded(
                child: SingleChildScrollView(
                  child: Column(
                    children: [
                      const SizedBox(height: NotesTokens.space3),
                      if (onBack != null)
                        BackButton(onPressed: onBack)
                      else
                        const Padding(padding: EdgeInsets.symmetric(vertical: 4), child: BrandMark(size: 24)),
                      const SizedBox(height: NotesTokens.space3),
                      _RailButton(
                        key: const Key('rail-folders'),
                        tooltip: foldersOpen ? 'Hide folders' : 'Show folders',
                        icon: Icons.folder_outlined,
                        selectedIcon: Icons.folder,
                        selected: foldersOpen,
                        toggle: true,
                        onPressed: onToggleFolders,
                      ),
                      _RailButton(
                        key: const Key('rail-prompts'),
                        tooltip: 'Prompts',
                        icon: Icons.data_object,
                        selected: promptsShown,
                        onPressed: onPrompts,
                      ),
                      _RailButton(tooltip: 'Search', icon: Icons.search, onPressed: onSearch),
                      if (onDaily != null)
                        _RailButton(tooltip: 'Today’s note', icon: Icons.today_outlined, onPressed: onDaily!),
                      _RailButton(tooltip: _hint('Tasks', onTasks), icon: Icons.checklist, onPressed: onTasks),
                      _RailButton(tooltip: _hint('Trash', onTrash), icon: Icons.delete_outline, onPressed: onTrash),
                      ?vaultMenu,
                    ],
                  ),
                ),
              ),
              ?syncDot,
              if (onSwitchVault != null)
                _RailButton(tooltip: 'Switch library', icon: Icons.swap_horiz, onPressed: onSwitchVault!),
              ...trailing,
              const SizedBox(height: NotesTokens.space3),
            ],
          ),
        ),
      ),
    );
  }
}

class _RailButton extends StatelessWidget {
  const _RailButton({
    super.key,
    required this.tooltip,
    required this.icon,
    required this.onPressed,
    this.selectedIcon,
    this.selected = false,
    this.toggle = false,
  });

  final String tooltip;
  final IconData icon;
  final IconData? selectedIcon;
  final bool selected;

  /// An open/closed toggle (the folders): when open it is ink with no fill. Otherwise a
  /// selected button is the current place: an ink square with the sheet's colour on it.
  final bool toggle;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: IconButton(
        tooltip: tooltip,
        isSelected: selected,
        onPressed: onPressed,
        style: IconButton.styleFrom(
          fixedSize: const Size(44, 44),
          backgroundColor: selected && !toggle ? t.ink : null,
          foregroundColor: selected ? (toggle ? t.ink : t.pane) : t.ink2,
        ),
        icon: Icon(icon),
        selectedIcon: Icon(selectedIcon ?? icon),
      ),
    );
  }
}

/// The sync status as a dot in the rail: the chip's label and explanation as its tooltip,
/// the chip's tap (refused folder changes) as its tap.
class SyncDot extends StatelessWidget {
  const SyncDot({super.key, required this.status, required this.label, required this.tip, this.onTap});
  final SyncStatus status;
  final String label;
  final String tip;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = NotesTokens.of(context);
    final color = !status.online || status.failed > 0 || status.conflicts > 0 ? scheme.error : t.accent;
    return Tooltip(
      message: '$label. $tip',
      child: Semantics(
        label: 'Sync: $label',
        button: onTap != null,
        child: InkResponse(
          key: const Key('sync-dot'),
          onTap: onTap,
          radius: 20,
          child: SizedBox(
            width: 44,
            height: 36,
            child: Center(
              child: Container(
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                  color: color,
                  shape: BoxShape.circle,
                  border: Border.all(color: t.pane, width: 2),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
