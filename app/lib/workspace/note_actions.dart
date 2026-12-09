// The per-note actions menu, shared by the tree rows and the open note's header. Viewers
// only get what doesn't write to the vault: pin (pins are per user), share, copy link.
// Offline (M10) only share, copy link and download stay enabled.
import 'package:flutter/material.dart';

import '../api/models.dart';

enum NoteAction { pin, unpin, share, copyLink, download, rename, publish, unpublish, trash }

class NoteActionsMenu extends StatelessWidget {
  const NoteActionsMenu({
    super.key,
    required this.note,
    required this.canEdit,
    required this.pinned,
    required this.onSelected,
    this.online = true,
  });

  final NoteMeta note;
  final bool canEdit;
  final bool pinned;

  /// False disables what needs the server (pins, rename/move, publish, trash).
  final bool online;
  final void Function(NoteAction action) onSelected;

  @override
  Widget build(BuildContext context) {
    final published = note.publicToken != null;
    return PopupMenuButton<NoteAction>(
      tooltip: 'Note actions',
      onSelected: onSelected,
      itemBuilder: (_) => [
        if (pinned)
          PopupMenuItem(value: NoteAction.unpin, enabled: online, child: const Text('Unpin'))
        else
          PopupMenuItem(value: NoteAction.pin, enabled: online, child: const Text('Pin')),
        const PopupMenuItem(value: NoteAction.share, child: Text('Share…')),
        if (published) const PopupMenuItem(value: NoteAction.copyLink, child: Text('Copy public link')),
        // The sheet it opens disables what needs the server.
        const PopupMenuItem(value: NoteAction.download, child: Text('Download…')),
        if (canEdit) ...[
          const PopupMenuDivider(),
          PopupMenuItem(value: NoteAction.rename, enabled: online, child: const Text('Rename or move')),
          if (published)
            PopupMenuItem(value: NoteAction.unpublish, enabled: online, child: const Text('Stop publishing'))
          else
            PopupMenuItem(value: NoteAction.publish, enabled: online, child: const Text('Publish to the web')),
          PopupMenuItem(value: NoteAction.trash, enabled: online, child: const Text('Move to trash')),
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
