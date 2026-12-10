// The vault's folder/note tree (web/src/workspace/Sidebar.tsx). M12: notes, attachments
// and folders can be long-pressed and dragged onto a folder or the vault root.
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/paths.dart';
import '../core/tree.dart';
import '../features/files/files_screen.dart' show formatBytes, iconForAttachment;
import '../offline/attachment_sync.dart' show AttachmentState;
import '../providers.dart' show onlineOnlyHint;
import 'note_actions.dart';

enum _FolderAction { newNote, newFolder, move, rename, delete, download, keepOffline }

/// What is dragged in the tree (M12).
sealed class TreeDragItem {
  const TreeDragItem();

  /// The folder it is in now ('' = root).
  String get folder;
}

class DraggedNote extends TreeDragItem {
  const DraggedNote(this.note);
  final NoteMeta note;
  @override
  String get folder => parentFolder(note.path);
}

class DraggedFile extends TreeDragItem {
  const DraggedFile(this.file);
  final TreeFile file;
  @override
  String get folder => file.folder;
}

class DraggedFolder extends TreeDragItem {
  const DraggedFolder(this.path);
  final String path;
  @override
  String get folder => parentFolder(path);
}

/// Whether [item] may be dropped into [folder] ('' = root): not where it is already (a
/// no-op), and a folder never into itself or one of its subfolders.
bool canDropInto(TreeDragItem item, String folder) {
  if (pathKey(item.folder) == pathKey(folder)) return false;
  if (item is DraggedFolder && isUnderFolder(folder, item.path)) return false;
  return true;
}

class NoteTreeView extends StatefulWidget {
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
    this.onMoveFolder,
    this.onRenameFolder,
    this.onDrop,
  });

  /// M11b: an attachment row was tapped.
  final void Function(TreeFile file)? onOpenFile;

  /// M11b: what this device keeps offline; null = no offline storage (no toggle).
  final AttachmentState? attachments;

  /// Total size of the attachments under a folder, shown next to the toggle.
  final int Function(String folder)? folderSize;

  /// "Keep attachments offline" turned on or off for a folder.
  final void Function(String folder, bool on)? onKeepOffline;

  /// M12: "Move to folder…" and "Rename folder…" in the folder menu (editor+, online).
  final void Function(String folder)? onMoveFolder;
  final void Function(String folder)? onRenameFolder;

  /// M12: a note, attachment or folder was dropped onto [folder] ('' = root); only drops
  /// [canDropInto] allows. Null = no dragging. Folders and attachments drag only online.
  final void Function(TreeDragItem item, String folder)? onDrop;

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

  /// False disables the folder actions that need the server (move, rename, download).
  final bool online;

  @override
  State<NoteTreeView> createState() => _NoteTreeViewState();
}

class _NoteTreeViewState extends State<NoteTreeView> {
  /// Something is being dragged: the root drop zone shows.
  bool _dragging = false;

  bool get _canDrag => widget.canEdit && widget.onDrop != null;

  @override
  Widget build(BuildContext context) {
    // Always scrollable so pull-to-refresh works on a short tree.
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      children: [
        ...widget.header,
        if (_dragging) _rootTarget(),
        if (widget.nodes.isEmpty)
          const Padding(padding: EdgeInsets.all(16), child: Text('No notes yet.'))
        else
          // Keyed: the root drop zone showing up mustn't remount the row being dragged.
          for (final n in widget.nodes)
            KeyedSubtree(key: ValueKey('tree:${n.runtimeType}:${n.path}'), child: _node(context, n, 0)),
      ],
    );
  }

  /// A drop target for [folder]. It claims every drag over it, so a refused drop never
  /// falls through to the folder around it, and highlights only drops it would take.
  Widget _target(String folder, Widget child) => DragTarget<TreeDragItem>(
        onWillAcceptWithDetails: (_) => true,
        onAcceptWithDetails: (d) {
          if (canDropInto(d.data, folder)) widget.onDrop?.call(d.data, folder);
        },
        builder: (context, candidates, _) {
          final hovered = candidates.any((c) => c != null && canDropInto(c, folder));
          // A Material, not a ColoredBox: list tiles paint their ink on it.
          return Material(
            key: ValueKey('drop-zone:$folder'),
            color: hovered ? Theme.of(context).colorScheme.primaryContainer : Colors.transparent,
            child: child,
          );
        },
      );

  Widget _rootTarget() => _target(
        '',
        const ListTile(
          key: Key('drop-root'),
          dense: true,
          leading: Icon(Icons.home_outlined, size: 20),
          title: Text('Move to vault root'),
        ),
      );

  /// Long-press to drag [child] as [item] (when [enabled]).
  Widget _draggable(TreeDragItem item, String label, IconData icon, Widget child, {bool enabled = true}) {
    if (!_canDrag || !enabled) return child;
    return LongPressDraggable<TreeDragItem>(
      data: item,
      onDragStarted: () => setState(() => _dragging = true),
      onDragEnd: (_) {
        if (mounted) setState(() => _dragging = false);
      },
      feedback: Material(
        elevation: 4,
        borderRadius: BorderRadius.circular(8),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 18),
            const SizedBox(width: 8),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 220),
              child: Text(label, overflow: TextOverflow.ellipsis),
            ),
          ]),
        ),
      ),
      childWhenDragging: Opacity(opacity: 0.4, child: child),
      child: child,
    );
  }

  /// A folder action that needs the server: off, with the hint, while offline.
  PopupMenuItem<_FolderAction> _onlineItem(_FolderAction value, String label) => PopupMenuItem(
        value: value,
        enabled: widget.online,
        child: Text(widget.online ? label : '$label ($onlineOnlyHint)'),
      );

  Widget _node(BuildContext context, TreeNode node, int depth) {
    final indent = EdgeInsets.only(left: 8.0 + depth * 14, right: 4);
    final attachments = widget.attachments;
    switch (node) {
      case FolderNode():
        final tile = ExpansionTile(
          key: PageStorageKey('folder:${node.path}:${widget.expandAll}'),
          initiallyExpanded: widget.expandAll,
          tilePadding: indent,
          dense: true,
          leading: const Icon(Icons.folder_outlined, size: 20),
          title: Text(node.name, key: ValueKey('folder-row:${node.path}')),
          // Every role: viewers can download a folder too.
          trailing: PopupMenuButton<_FolderAction>(
            key: ValueKey('folder-menu:${node.path}'),
            tooltip: 'Folder actions',
            onSelected: (a) => switch (a) {
              _FolderAction.newNote => widget.onNewNote(node.path),
              _FolderAction.newFolder => widget.onNewFolder(node.path),
              _FolderAction.move => widget.onMoveFolder?.call(node.path),
              _FolderAction.rename => widget.onRenameFolder?.call(node.path),
              _FolderAction.delete => widget.onDeleteFolder(node.path),
              _FolderAction.download => widget.onDownloadFolder(node.path),
              _FolderAction.keepOffline =>
                widget.onKeepOffline?.call(node.path, !(attachments?.marked(node.path) ?? false)),
            },
            itemBuilder: (_) => [
              if (widget.canEdit) ...[
                const PopupMenuItem(value: _FolderAction.newNote, child: Text('New note here')),
                // Folders are made and removed offline too (M11a).
                const PopupMenuItem(value: _FolderAction.newFolder, child: Text('New folder here')),
                // A move or rename is one server job (M12): online only.
                if (widget.onMoveFolder != null) _onlineItem(_FolderAction.move, 'Move to folder…'),
                if (widget.onRenameFolder != null) _onlineItem(_FolderAction.rename, 'Rename folder…'),
                const PopupMenuItem(value: _FolderAction.delete, child: Text('Delete folder')),
                const PopupMenuDivider(),
              ],
              _onlineItem(_FolderAction.download, 'Download folder (.zip)'),
              if (attachments != null && widget.onKeepOffline != null) _keepOfflineItem(node.path),
            ],
          ),
          children: [for (final c in node.children) _node(context, c, depth + 1)],
        );
        final dragged =
            _draggable(DraggedFolder(node.path), node.name, Icons.folder_outlined, tile, enabled: widget.online);
        return _canDrag ? _target(node.path, dragged) : dragged;
      case NoteNode(:final note):
        return _draggable(
          DraggedNote(note),
          node.name,
          Icons.description_outlined,
          ListTile(
            key: ValueKey('note:${note.id}'),
            dense: true,
            contentPadding: indent,
            selected: note.id == widget.selectedId,
            leading: const Icon(Icons.description_outlined, size: 20),
            title: Row(children: [
              Flexible(child: Text(node.name, overflow: TextOverflow.ellipsis)),
              if (note.publicToken != null) ...[const SizedBox(width: 4), const PublishedBadge(size: 14)],
            ]),
            onTap: () => widget.onOpen(note),
            trailing: KeyedSubtree(key: ValueKey('note-menu:${note.id}'), child: widget.noteMenu(note)),
          ),
        );
      case FileNode(:final file):
        final kept = attachments?.held.containsKey(file.id) ?? false;
        final onOpenFile = widget.onOpenFile;
        return _draggable(
          DraggedFile(file),
          node.name,
          iconForAttachment(file.contentType),
          enabled: widget.online,
          ListTile(
            key: ValueKey('file:${file.id}'),
            dense: true,
            contentPadding: indent,
            leading:
                Icon(iconForAttachment(file.contentType), size: 20, color: Theme.of(context).colorScheme.tertiary),
            title: Text(node.name, overflow: TextOverflow.ellipsis),
            onTap: onOpenFile == null ? null : () => onOpenFile(file),
            trailing: kept
                ? const Tooltip(
                    message: 'Kept on this device',
                    child: Padding(
                      padding: EdgeInsets.only(right: 12),
                      child: Icon(Icons.offline_pin_outlined, size: 16),
                    ),
                  )
                : null,
          ),
        );
    }
  }

  /// "Keep attachments offline · (size)": checked when the folder (or a parent) is kept;
  /// only the folder that was marked turns it off.
  CheckedPopupMenuItem<_FolderAction> _keepOfflineItem(String folder) {
    final state = widget.attachments!;
    final keeps = state.keeps(folder);
    final size = widget.folderSize?.call(folder);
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
