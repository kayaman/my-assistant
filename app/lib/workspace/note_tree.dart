// The vault's folder/note tree (web/src/workspace/Sidebar.tsx).
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/tree.dart';

enum _NoteAction { rename, delete }

enum _FolderAction { newNote, newFolder, delete }

class NoteTreeView extends StatelessWidget {
  const NoteTreeView({
    super.key,
    required this.nodes,
    required this.selectedId,
    required this.canEdit,
    required this.onOpen,
    required this.onNewNote,
    required this.onNewFolder,
    required this.onRename,
    required this.onDelete,
    required this.onDeleteFolder,
    this.expandAll = false,
  });

  final List<TreeNode> nodes;
  final String? selectedId;
  final bool canEdit;
  final void Function(NoteMeta note) onOpen;
  final void Function(String folder) onNewNote;
  final void Function(String parent) onNewFolder;
  final void Function(NoteMeta note) onRename;
  final void Function(NoteMeta note) onDelete;
  final void Function(String folder) onDeleteFolder;

  /// Open every folder (used while a tag filter is on).
  final bool expandAll;

  @override
  Widget build(BuildContext context) {
    if (nodes.isEmpty) {
      return const Padding(padding: EdgeInsets.all(16), child: Text('No notes yet.'));
    }
    // Always scrollable so pull-to-refresh works on a short tree.
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      children: [for (final n in nodes) _node(context, n, 0)],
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
          trailing: canEdit
              ? PopupMenuButton<_FolderAction>(
                  key: ValueKey('folder-menu:${node.path}'),
                  tooltip: 'Folder actions',
                  onSelected: (a) => switch (a) {
                    _FolderAction.newNote => onNewNote(node.path),
                    _FolderAction.newFolder => onNewFolder(node.path),
                    _FolderAction.delete => onDeleteFolder(node.path),
                  },
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: _FolderAction.newNote, child: Text('New note here')),
                    PopupMenuItem(value: _FolderAction.newFolder, child: Text('New folder here')),
                    PopupMenuItem(value: _FolderAction.delete, child: Text('Delete folder')),
                  ],
                )
              : null,
          children: [for (final c in node.children) _node(context, c, depth + 1)],
        );
      case NoteNode(:final note):
        return ListTile(
          key: ValueKey('note:${note.id}'),
          dense: true,
          contentPadding: indent,
          selected: note.id == selectedId,
          leading: const Icon(Icons.description_outlined, size: 20),
          title: Text(node.name, overflow: TextOverflow.ellipsis),
          onTap: () => onOpen(note),
          trailing: canEdit
              ? PopupMenuButton<_NoteAction>(
                  key: ValueKey('note-menu:${note.id}'),
                  tooltip: 'Note actions',
                  onSelected: (a) => switch (a) {
                    _NoteAction.rename => onRename(note),
                    _NoteAction.delete => onDelete(note),
                  },
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: _NoteAction.rename, child: Text('Rename or move')),
                    PopupMenuItem(value: _NoteAction.delete, child: Text('Delete')),
                  ],
                )
              : null,
        );
    }
  }
}
