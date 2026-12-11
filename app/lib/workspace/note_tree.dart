// The vault's folder/note tree (web/src/workspace/Sidebar.tsx). M12: notes, attachments
// and folders can be long-pressed and dragged onto a folder or the vault root (attachments
// onto a folder only: files live in folders). The folder menu uploads files into it; an
// attachment row has its own menu (web/src/files/fileMenu.ts).
import 'dart:async';

import 'package:flutter/gestures.dart' show kLongPressTimeout, kTouchSlop;
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/prompts.dart';
import '../core/paths.dart';
import '../core/tree.dart';
import '../features/files/file_utils.dart' show formatBytes, iconForAttachment;
import '../offline/attachment_sync.dart' show AttachmentState;
import '../providers.dart' show onlineOnlyHint;
import 'note_actions.dart';
import 'skeleton.dart';

enum _FolderAction { newNote, newFolder, upload, photo, move, rename, delete, download, keepOffline }

/// The actions on an attachment row (web fileMenuItems, plus Copy embed).
enum FileAction { open, download, share, copyEmbed, move, trash }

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
/// no-op), a folder never into itself or one of its subfolders, an attachment never at the
/// root (files live in folders).
bool canDropInto(TreeDragItem item, String folder) {
  if (item is DraggedFile && folder.isEmpty) return false;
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
    this.onFileAction,
    this.attachments,
    this.folderSize,
    this.onKeepOffline,
    this.onMoveFolder,
    this.onRenameFolder,
    this.onUploadTo,
    this.onTakePhoto,
    this.onDrop,
    this.menuButtons = true,
    this.onNoteMenuAt,
  });

  /// M13: the row menu buttons show (desktop, mouse). A long press opens the same menus
  /// either way; a long press that moves drags the row (M12).
  final bool menuButtons;

  /// A long press on a note row: open its menu at this global position.
  final void Function(NoteMeta note, Offset position)? onNoteMenuAt;

  /// M11b: an attachment row was tapped.
  final void Function(TreeFile file)? onOpenFile;

  /// An action from an attachment row's menu; null = no menu.
  final void Function(TreeFile file, FileAction action)? onFileAction;

  /// M11b: what this device keeps offline; null = no offline storage (no toggle).
  final AttachmentState? attachments;

  /// Total size of the attachments under a folder, shown next to the toggle.
  final int Function(String folder)? folderSize;

  /// "Keep attachments offline" turned on or off for a folder.
  final void Function(String folder, bool on)? onKeepOffline;

  /// M12: "Move to folder…" and "Rename folder…" in the folder menu (editor+, online).
  final void Function(String folder)? onMoveFolder;
  final void Function(String folder)? onRenameFolder;

  /// "Upload here…" in the folder menu (editor+, online): pick a file, upload it there.
  final void Function(String folder)? onUploadTo;

  /// "Take a photo…" in the folder menu (editor+, online, a device with a camera): the
  /// camera's picture is uploaded into that folder. Null = not offered.
  final void Function(String folder)? onTakePhoto;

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
  /// What is being dragged: the root drop zone shows (not for an attachment).
  TreeDragItem? _dragging;

  bool get _canDrag => widget.canEdit && widget.onDrop != null;

  /// A long press that didn't move opened a menu: the drag it also started drops nothing.
  bool _suppressDrop = false;

  @override
  Widget build(BuildContext context) {
    // Always scrollable so pull-to-refresh works on a short tree.
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      children: [
        ...widget.header,
        if (_dragging != null && _dragging is! DraggedFile) _rootTarget(),
        if (widget.nodes.isEmpty)
          EmptyState(
            scroll: false,
            icon: widget.expandAll ? Icons.sell_outlined : Icons.note_add_outlined,
            title: widget.expandAll ? 'No notes with this tag' : 'No notes yet',
            message: widget.expandAll
                ? null
                : widget.canEdit
                ? 'Your notes and folders show up here.'
                : 'Notes added to this library show up here.',
            action: widget.canEdit && !widget.expandAll
                ? FilledButton.tonalIcon(
                    key: const Key('new-note-tree-empty'),
                    onPressed: () => widget.onNewNote(''),
                    icon: const Icon(Icons.edit_note),
                    label: const Text('New note'),
                  )
                : null,
          )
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
      if (_suppressDrop) return;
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
      title: Text('Move to library root'),
    ),
  );

  /// Long-press to drag [child] as [item] (when [enabled]); a long press that doesn't move
  /// opens the row's menu ([onMenu]) instead.
  Widget _draggable(
    TreeDragItem item,
    String label,
    IconData icon,
    Widget child, {
    bool enabled = true,
    void Function(Offset at)? onMenu,
    double? menuHeader,
  }) {
    Widget withMenu(Widget w) => onMenu == null
        ? w
        : _LongPressMenu(
            header: menuHeader,
            onDown: () => _suppressDrop = false,
            onFired: (at) {
              // The row didn't move: no drop, wherever the shifted rows put the finger.
              _suppressDrop = true;
              WidgetsBinding.instance.addPostFrameCallback((_) {
                if (mounted) onMenu(at);
              });
            },
            child: w,
          );
    if (!_canDrag || !enabled) return withMenu(child);
    return withMenu(LongPressDraggable<TreeDragItem>(
      data: item,
      onDragStarted: () => setState(() => _dragging = item),
      onDragEnd: (_) {
        _suppressDrop = false;
        if (mounted) setState(() => _dragging = null);
      },
      feedback: Material(
        elevation: 4,
        borderRadius: BorderRadius.circular(8),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 18),
              const SizedBox(width: 8),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 220),
                child: Text(label, overflow: TextOverflow.ellipsis),
              ),
            ],
          ),
        ),
      ),
      childWhenDragging: Opacity(opacity: 0.4, child: child),
      child: child,
    ));
  }

  /// The folder menu at a long press.
  Future<void> _showFolderMenu(String folder, Offset position, {required bool empty}) async {
    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
    final local = overlay.globalToLocal(position);
    final picked = await showMenu<_FolderAction>(
      context: context,
      position: RelativeRect.fromLTRB(
        local.dx,
        local.dy,
        overlay.size.width - local.dx,
        overlay.size.height - local.dy,
      ),
      items: _folderItems(folder, empty: empty),
    );
    if (picked != null) _onFolderAction(folder, picked);
  }

  void _onFolderAction(String folder, _FolderAction a) => switch (a) {
    _FolderAction.newNote => widget.onNewNote(folder),
    _FolderAction.newFolder => widget.onNewFolder(folder),
    _FolderAction.upload => widget.onUploadTo?.call(folder),
    _FolderAction.photo => widget.onTakePhoto?.call(folder),
    _FolderAction.move => widget.onMoveFolder?.call(folder),
    _FolderAction.rename => widget.onRenameFolder?.call(folder),
    _FolderAction.delete => widget.onDeleteFolder(folder),
    _FolderAction.download => widget.onDownloadFolder(folder),
    _FolderAction.keepOffline => widget.onKeepOffline?.call(folder, !(widget.attachments?.marked(folder) ?? false)),
  };

  List<PopupMenuEntry<_FolderAction>> _folderItems(String folder, {required bool empty}) => [
    if (widget.canEdit) ...[
      const PopupMenuItem(value: _FolderAction.newNote, child: Text('New note here')),
      // Folders are made and removed offline too (M11a).
      const PopupMenuItem(value: _FolderAction.newFolder, child: Text('New folder here')),
      if (widget.onUploadTo != null) _onlineItem(_FolderAction.upload, 'Upload here…'),
      if (widget.onTakePhoto != null) _onlineItem(_FolderAction.photo, 'Take a photo…'),
      // A move or rename is one server job (M12): online only.
      if (widget.onMoveFolder != null) _onlineItem(_FolderAction.move, 'Move to folder…'),
      if (widget.onRenameFolder != null) _onlineItem(_FolderAction.rename, 'Rename folder…'),
      const PopupMenuDivider(),
    ],
    _onlineItem(_FolderAction.download, 'Download folder (.zip)'),
    if (widget.attachments != null && widget.onKeepOffline != null) _keepOfflineItem(folder),
    if (widget.canEdit) ...[
      const PopupMenuDivider(),
      // An empty folder goes offline too (queued, M11a); one with notes or files in it
      // sends them to the trash, which needs the server.
      PopupMenuItem(
        value: _FolderAction.delete,
        enabled: empty || widget.online,
        child: Text(
          empty || widget.online ? 'Delete folder…' : 'Delete folder… ($onlineOnlyHint)',
          style: TextStyle(color: Theme.of(context).colorScheme.error),
        ),
      ),
    ],
  ];

  /// The attachment menu at a long press.
  Future<void> _showFileMenu(TreeFile file, Offset position) async {
    final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
    final local = overlay.globalToLocal(position);
    final picked = await showMenu<FileAction>(
      context: context,
      position: RelativeRect.fromLTRB(local.dx, local.dy, overlay.size.width - local.dx, overlay.size.height - local.dy),
      items: _fileItems(file),
    );
    if (picked != null) widget.onFileAction?.call(file, picked);
  }

  /// Offline, a file kept on this device still opens, downloads and shares; moving and
  /// trashing need the server (web fileMenuItems).
  List<PopupMenuEntry<FileAction>> _fileItems(TreeFile file) {
    final away = !widget.online && !(widget.attachments?.held.containsKey(file.id) ?? false);
    PopupMenuItem<FileAction> item(FileAction v, String label, {bool off = false, Color? color}) => PopupMenuItem(
      value: v,
      enabled: !off,
      child: Text(off ? '$label ($onlineOnlyHint)' : label, style: color == null ? null : TextStyle(color: color)),
    );
    return [
      item(FileAction.open, 'Open', off: away),
      item(FileAction.download, 'Download', off: away),
      item(FileAction.share, 'Share…', off: away),
      item(FileAction.copyEmbed, 'Copy embed'),
      if (widget.canEdit) ...[
        const PopupMenuDivider(),
        item(FileAction.move, 'Move to folder…', off: !widget.online),
        item(FileAction.trash, 'Move to trash', off: !widget.online, color: Theme.of(context).colorScheme.error),
      ],
    ];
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
          minTileHeight: 48,
          leading: const Icon(Icons.folder_outlined, size: 20),
          title: Text(node.name, key: ValueKey('folder-row:${node.path}')),
          // Every role: viewers can download a folder too. Touch: a long press opens it.
          trailing: widget.menuButtons
              ? PopupMenuButton<_FolderAction>(
                  key: ValueKey('folder-menu:${node.path}'),
                  tooltip: 'Folder actions',
                  onSelected: (a) => _onFolderAction(node.path, a),
                  itemBuilder: (_) => _folderItems(node.path, empty: node.children.isEmpty),
                )
              : null,
          children: [for (final c in node.children) _node(context, c, depth + 1)],
        );
        final dragged = _draggable(
          DraggedFolder(node.path),
          node.name,
          Icons.folder_outlined,
          tile,
          enabled: widget.online,
          onMenu: (at) => _showFolderMenu(node.path, at, empty: node.children.isEmpty),
          menuHeader: 56,
        );
        return _canDrag ? _target(node.path, dragged) : dragged;
      case NoteNode(:final note):
        return _draggable(
          DraggedNote(note),
          node.name,
          isPromptPath(note.path) ? Icons.data_object : Icons.description_outlined,
          onMenu: widget.onNoteMenuAt == null ? null : (at) => widget.onNoteMenuAt!(note, at),
          ListTile(
            key: ValueKey('note:${note.id}'),
            contentPadding: indent,
            selected: note.id == widget.selectedId,
            leading: isPromptPath(note.path)
                ? Icon(Icons.data_object, size: 20, color: Theme.of(context).colorScheme.primary)
                : const Icon(Icons.description_outlined, size: 20),
            title: Row(
              children: [
                Flexible(child: Text(node.name, overflow: TextOverflow.ellipsis)),
                if (note.publicToken != null) ...[const SizedBox(width: 4), const PublishedBadge(size: 14)],
              ],
            ),
            onTap: () => widget.onOpen(note),
            trailing: widget.menuButtons
                ? KeyedSubtree(key: ValueKey('note-menu:${note.id}'), child: widget.noteMenu(note))
                : null,
          ),
        );
      case FileNode(:final file):
        final kept = attachments?.held.containsKey(file.id) ?? false;
        final onOpenFile = widget.onOpenFile;
        final menu = widget.onFileAction != null;
        const keptIcon = Tooltip(
          message: 'Kept on this device',
          child: Padding(
            padding: EdgeInsets.only(right: 12),
            child: Icon(Icons.offline_pin_outlined, size: 16),
          ),
        );
        return _draggable(
          DraggedFile(file),
          node.name,
          iconForAttachment(file.contentType),
          enabled: widget.online,
          onMenu: menu ? (at) => _showFileMenu(file, at) : null,
          ListTile(
            key: ValueKey('file:${file.id}'),
            contentPadding: indent,
            leading: Icon(iconForAttachment(file.contentType), size: 20, color: Theme.of(context).colorScheme.tertiary),
            title: Text(node.name, overflow: TextOverflow.ellipsis),
            onTap: onOpenFile == null ? null : () => onOpenFile(file),
            trailing: menu && widget.menuButtons
                ? Row(mainAxisSize: MainAxisSize.min, children: [
                    if (kept) keptIcon,
                    PopupMenuButton<FileAction>(
                      key: ValueKey('file-menu:${file.id}'),
                      tooltip: 'Actions for ${file.name}',
                      onSelected: (a) => widget.onFileAction?.call(file, a),
                      itemBuilder: (_) => _fileItems(file),
                    ),
                  ])
                : kept
                ? keptIcon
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

/// Calls [onFired] when a press lasts [kLongPressTimeout] and is released without moving
/// (the finger may sit on a row that a drag pushed aside). With [header], only presses that
/// start within that many pixels from the top count (a folder's own row, not its children).
class _LongPressMenu extends StatefulWidget {
  const _LongPressMenu({required this.onFired, required this.child, this.onDown, this.header});
  final void Function(Offset at) onFired;
  final VoidCallback? onDown;
  final double? header;
  final Widget child;

  @override
  State<_LongPressMenu> createState() => _LongPressMenuState();
}

class _LongPressMenuState extends State<_LongPressMenu> {
  Timer? _timer;
  Offset? _down;
  bool _armed = false;

  void _cancel() {
    _timer?.cancel();
    _timer = null;
    _down = null;
    _armed = false;
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Listener(
        onPointerDown: (e) {
          widget.onDown?.call();
          _cancel();
          final header = widget.header;
          if (header != null && e.localPosition.dy > header) return;
          _down = e.position;
          _timer = Timer(kLongPressTimeout, () => _armed = true);
        },
        onPointerMove: (e) {
          final down = _down;
          if (down != null && (e.position - down).distance > kTouchSlop) _cancel();
        },
        onPointerUp: (e) {
          final at = _down;
          final fire = _armed && at != null;
          _cancel();
          if (fire) widget.onFired(at);
        },
        onPointerCancel: (_) => _cancel(),
        child: widget.child,
      );
}
