// The per-note actions menu, shared by the tree rows and the open note's header. Viewers
// only get what doesn't write to the vault: pin (pins are per user), share, copy link.
import 'package:flutter/material.dart';

import '../api/models.dart';

enum NoteAction { pin, unpin, share, copyLink, rename, publish, unpublish, trash }

class NoteActionsMenu extends StatelessWidget {
  const NoteActionsMenu({
    super.key,
    required this.note,
    required this.canEdit,
    required this.pinned,
    required this.onSelected,
  });

  final NoteMeta note;
  final bool canEdit;
  final bool pinned;
  final void Function(NoteAction action) onSelected;

  @override
  Widget build(BuildContext context) {
    final published = note.publicToken != null;
    return PopupMenuButton<NoteAction>(
      tooltip: 'Note actions',
      onSelected: onSelected,
      itemBuilder: (_) => [
        if (pinned)
          const PopupMenuItem(value: NoteAction.unpin, child: Text('Unpin'))
        else
          const PopupMenuItem(value: NoteAction.pin, child: Text('Pin')),
        const PopupMenuItem(value: NoteAction.share, child: Text('Share…')),
        if (published) const PopupMenuItem(value: NoteAction.copyLink, child: Text('Copy public link')),
        if (canEdit) ...[
          const PopupMenuDivider(),
          const PopupMenuItem(value: NoteAction.rename, child: Text('Rename or move')),
          if (published)
            const PopupMenuItem(value: NoteAction.unpublish, child: Text('Stop publishing'))
          else
            const PopupMenuItem(value: NoteAction.publish, child: Text('Publish to the web')),
          const PopupMenuItem(value: NoteAction.trash, child: Text('Move to trash')),
        ],
      ],
    );
  }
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
