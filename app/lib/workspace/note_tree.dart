// The vault's folder/note tree (web/src/workspace/Sidebar.tsx).
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/tree.dart';
import '../features/files/files_screen.dart' show formatBytes, iconForAttachment;
import '../offline/attachment_sync.dart' show AttachmentState;
import '../providers.dart' show onlineOnlyHint;
import 'note_actions.dart';

enum _FolderAction { newNote, newFolder, delete, download, keepOffline }

class NoteTreeView extends StatelessWidget {
  const NoteTreeView({
    super.key,
    required this.nodes,
    required this.selectedId,
    required this.canEdit,
    required this.onOpen,
    required this.onNewNote,
    required this.onNewFolder,
    required this.onDeleteFolder,
    required this.onDownloadFolder,
    required this.noteMenu,
    this.header = const [],
    this.expandAll = false,
    this.online = true,
    this.onOpenFile,
    this.attachments,
    this.folderSize,
    this.onKeepOffline,
  });

  /// M11b: an attachment row was tapped.
  final void Function(TreeFile file)? onOpenFile;

  /// M11b: what this device keeps offline; null = no offline storage (no toggle).
  final AttachmentState? attachments;

  /// Total size of the attachments under a folder, shown next to the toggle.
  final int Function(String folder)? folderSize;

  /// "Keep attachments offline" turned on or off for a folder.
  final void Function(String folder, bool on)? onKeepOffline;

  final List<TreeNode> nodes;
  final String? selectedId;
  final bool canEdit;
  final void Function(NoteMeta note) onOpen;
  final void Function(String folder) onNewNote;
  final void Function(String parent) onNewFolder;
  final void Function(String folder) onDeleteFolder;

  /// "Download folder (.zip)": every role, online only.
  final void Function(String folder) onDownloadFolder;

  /// The actions menu for a note row (every role gets one: pins are per user).
  final Widget Function(NoteMeta note) noteMenu;

  /// Scrolls with the tree, above it (pinned and recent notes).
  final List<Widget> header;

  /// Open every folder (used while a tag filter is on).
  final bool expandAll;

  /// False disables the folder actions that need the server (new folder, delete, download).
  final bool online;

  @override
  Widget build(BuildContext context) {
    // Always scrollable so pull-to-refresh works on a short tree.
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      children: [
        ...header,
        if (nodes.isEmpty)
          const Padding(padding: EdgeInsets.all(16), child: Text('No notes yet.'))
        else
          for (final n in nodes) _node(context, n, 0),
      ],
    );
  }

  Widget _node(BuildContext context, TreeNode node, int depth) {
    final indent = EdgeInsets.only(left: 8.0 + depth * 14, right: 4);
    switch (node) {
      case FolderNode():
        return ExpansionTile(
          key: PageStorageKey('folder:${node.path}:$expandAll'),
          initiallyExpanded: expandAll,
          tilePadding: indent,
          dense: true,
          leading: const Icon(Icons.folder_outlined, size: 20),
          title: Text(node.name),
          // Every role: viewers can download a folder too.
          trailing: PopupMenuButton<_FolderAction>(
            key: ValueKey('folder-menu:${node.path}'),
            tooltip: 'Folder actions',
            onSelected: (a) => switch (a) {
              _FolderAction.newNote => onNewNote(node.path),
              _FolderAction.newFolder => onNewFolder(node.path),
              _FolderAction.delete => onDeleteFolder(node.path),
              _FolderAction.download => onDownloadFolder(node.path),
              _FolderAction.keepOffline =>
                onKeepOffline?.call(node.path, !(attachments?.marked(node.path) ?? false)),
            },
            itemBuilder: (_) => [
              if (canEdit) ...[
                const PopupMenuItem(value: _FolderAction.newNote, child: Text('New note here')),
                // Folders are made and removed offline too (M11a).
                const PopupMenuItem(value: _FolderAction.newFolder, child: Text('New folder here')),
                const PopupMenuItem(value: _FolderAction.delete, child: Text('Delete folder')),
                const PopupMenuDivider(),
              ],
              PopupMenuItem(
                value: _FolderAction.download,
                enabled: online,
                child: Text(online ? 'Download folder (.zip)' : 'Download folder (.zip) ($onlineOnlyHint)'),
              ),
              if (attachments != null && onKeepOffline != null) _keepOfflineItem(node.path),
            ],
          ),
          children: [for (final c in node.children) _node(context, c, depth + 1)],
        );
      case NoteNode(:final note):
        return ListTile(
          key: ValueKey('note:${note.id}'),
          dense: true,
          contentPadding: indent,
          selected: note.id == selectedId,
          leading: const Icon(Icons.description_outlined, size: 20),
          title: Row(children: [
            Flexible(child: Text(node.name, overflow: TextOverflow.ellipsis)),
            if (note.publicToken != null) ...[const SizedBox(width: 4), const PublishedBadge(size: 14)],
          ]),
          onTap: () => onOpen(note),
          trailing: KeyedSubtree(key: ValueKey('note-menu:${note.id}'), child: noteMenu(note)),
        );
      case FileNode(:final file):
        final kept = attachments?.held.containsKey(file.id) ?? false;
        return ListTile(
          key: ValueKey('file:${file.id}'),
          dense: true,
          contentPadding: indent,
          leading: Icon(iconForAttachment(file.contentType), size: 20, color: Theme.of(context).colorScheme.tertiary),
          title: Text(node.name, overflow: TextOverflow.ellipsis),
          onTap: onOpenFile == null ? null : () => onOpenFile!(file),
          trailing: kept
              ? const Tooltip(
                  message: 'Kept on this device',
                  child: Padding(
                    padding: EdgeInsets.only(right: 12),
                    child: Icon(Icons.offline_pin_outlined, size: 16),
                  ),
                )
              : null,
        );
    }
  }

  /// "Keep attachments offline · (size)": checked when the folder (or a parent) is kept;
  /// only the folder that was marked turns it off.
  CheckedPopupMenuItem<_FolderAction> _keepOfflineItem(String folder) {
    final state = attachments!;
    final keeps = state.keeps(folder);
    final size = folderSize?.call(folder);
    return CheckedPopupMenuItem(
      value: _FolderAction.keepOffline,
      checked: keeps,
      enabled: !keeps || state.marked(folder),
      child: Text(size == null ? 'Keep attachments offline' : 'Keep attachments offline · ${formatBytes(size)}'),
    );
  }
}

/// A short list of notes (Pinned, Recent) above the tree.
class NoteShortcutSection extends StatelessWidget {
  const NoteShortcutSection({
    super.key,
    required this.title,
    required this.icon,
    required this.notes,
    required this.selectedId,
    required this.onOpen,
    required this.keyPrefix,
  });

  final String title;
  final IconData icon;
  final List<NoteMeta> notes;
  final String? selectedId;
  final void Function(NoteMeta note) onOpen;
  final String keyPrefix;

  @override
  Widget build(BuildContext context) {
    if (notes.isEmpty) return const SizedBox.shrink();
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 2),
          child: Text(title, style: theme.textTheme.labelMedium?.copyWith(color: theme.colorScheme.outline)),
        ),
        for (final n in notes)
          ListTile(
            key: ValueKey('$keyPrefix:${n.id}'),
            dense: true,
            visualDensity: VisualDensity.compact,
            contentPadding: const EdgeInsets.only(left: 8, right: 8),
            selected: n.id == selectedId,
            leading: Icon(icon, size: 18),
            title: Text(n.title, overflow: TextOverflow.ellipsis),
            onTap: () => onOpen(n),
          ),
        const Divider(height: 8),
      ],
    );
  }
}
