// The per-note actions menu, shared by the tree rows and the open note's header. Viewers
// only get what doesn't write to the vault: pin (pins are per user), share, copy link.
// Offline (M10) pin and publish are off; rename, move and trash work offline (M11a)
// unless the note waits on a refused or conflicting change.
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../providers.dart' show onlineOnlyHint;

/// Why rename, move and trash are off for a note (M11a).
const blockedHint = 'Resolve this note’s unsent change first';

enum NoteAction {
  pin,
  unpin,
  share,
  copyLink,
  download,
  rename,
  moveToFolder,
  publish,
  unpublish,
  trash,
  // M13: column and trail actions.
  openBeside,
  history,
  goToHeading,
  focus,
  closeColumn,
}

class NoteActionsMenu extends StatelessWidget {
  const NoteActionsMenu({
    super.key,
    required this.note,
    required this.canEdit,
    required this.pinned,
    required this.onSelected,
    this.online = true,
    this.canMove = true,
    this.canTrash = true,
    this.openBeside = false,
    this.column = false,
    this.history = true,
    this.focusAndClose = false,
    this.icon,
  });

  final NoteMeta note;
  final bool canEdit;
  final bool pinned;

  /// False disables what needs the server (pins, publish).
  final bool online;

  /// False (the note's unsent change must be resolved first) disables these, with a hint.
  final bool canMove;
  final bool canTrash;
  final void Function(NoteAction action) onSelected;

  /// M13: offer "Open beside" (append to the trail).
  final bool openBeside;

  /// M13: the menu of an open column: also History and Go to heading.
  final bool column;

  /// False disables History (offline, or a note not yet on the server).
  final bool history;

  /// Phones: Focus and Close column live here instead of the header.
  final bool focusAndClose;

  final Widget? icon;

  @override
  Widget build(BuildContext context) => PopupMenuButton<NoteAction>(
    tooltip: 'Note actions',
    icon: icon,
    onSelected: onSelected,
    itemBuilder: (_) => items(),
  );

  /// The same menu at [position] (a long press on a tree row).
  Future<void> showAt(BuildContext context, Offset position) async {
    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
    final local = overlay.globalToLocal(position);
    final picked = await showMenu<NoteAction>(
      context: context,
      position: RelativeRect.fromLTRB(
        local.dx,
        local.dy,
        overlay.size.width - local.dx,
        overlay.size.height - local.dy,
      ),
      items: items(),
    );
    if (picked != null) onSelected(picked);
  }

  List<PopupMenuEntry<NoteAction>> items() {
    final published = note.publicToken != null;
    return [
      if (openBeside) const PopupMenuItem(value: NoteAction.openBeside, child: Text('Open beside')),
      if (column) ...[
        if (focusAndClose) const PopupMenuItem(value: NoteAction.focus, child: Text('Focus')),
        const PopupMenuItem(value: NoteAction.goToHeading, child: Text('Go to heading…')),
        _item(NoteAction.history, 'History', history, onlineOnlyHint),
        if (focusAndClose) const PopupMenuItem(value: NoteAction.closeColumn, child: Text('Close column')),
        const PopupMenuDivider(),
      ],
      if (pinned)
        _item(NoteAction.unpin, 'Unpin', online, onlineOnlyHint)
      else
        _item(NoteAction.pin, 'Pin', online, onlineOnlyHint),
      const PopupMenuItem(value: NoteAction.share, child: Text('Share…')),
      if (published) const PopupMenuItem(value: NoteAction.copyLink, child: Text('Copy public link')),
      // The sheet it opens disables what needs the server.
      const PopupMenuItem(value: NoteAction.download, child: Text('Download…')),
      if (canEdit) ...[
        const PopupMenuDivider(),
        _item(NoteAction.rename, 'Rename or move', canMove, blockedHint),
        _item(NoteAction.moveToFolder, 'Move to folder…', canMove, blockedHint),
        if (published)
          _item(NoteAction.unpublish, 'Stop publishing', online, onlineOnlyHint)
        else
          _item(NoteAction.publish, 'Publish to the web', online, onlineOnlyHint),
        _item(NoteAction.trash, 'Move to trash', canTrash, blockedHint),
      ],
    ];
  }

  /// Disabled items say why ([hint]).
  static PopupMenuItem<NoteAction> _item(NoteAction value, String label, bool enabled, String hint) => PopupMenuItem(
    value: value,
    enabled: enabled,
    child: enabled
        ? Text(label)
        : ListTile(contentPadding: EdgeInsets.zero, enabled: false, title: Text(label), subtitle: Text(hint)),
  );
}

/// Shown next to published notes.
class PublishedBadge extends StatelessWidget {
  const PublishedBadge({super.key, this.size = 16});
  final double size;

  @override
  Widget build(BuildContext context) => Tooltip(
    message: 'Published: anyone with the link can read it',
    child: Icon(Icons.public, size: size, color: Theme.of(context).colorScheme.primary),
  );
}
