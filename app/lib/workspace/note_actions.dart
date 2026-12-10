// The per-note actions menu, shared by the tree rows and the open note's header. Viewers
// only get what doesn't write to the vault: pin (pins are per user), share, copy link.
// Offline (M10) pin and publish are off; rename, move and trash work offline (M11a)
// unless the note waits on a refused or conflicting change.
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../providers.dart' show onlineOnlyHint;

/// Why rename, move and trash are off for a note (M11a).
const blockedHint = 'Resolve this note’s unsent change first';

enum NoteAction { pin, unpin, share, copyLink, download, rename, moveToFolder, publish, unpublish, trash }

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

  @override
  Widget build(BuildContext context) {
    final published = note.publicToken != null;
    return PopupMenuButton<NoteAction>(
      tooltip: 'Note actions',
      onSelected: onSelected,
      itemBuilder: (_) => [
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
      ],
    );
  }

  /// Disabled items say why ([hint]).
  static PopupMenuItem<NoteAction> _item(NoteAction value, String label, bool enabled, String hint) => PopupMenuItem(
        value: value,
        enabled: enabled,
        child: enabled
            ? Text(label)
            : ListTile(
                contentPadding: EdgeInsets.zero,
                enabled: false,
                title: Text(label),
                subtitle: Text(hint),
              ),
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
