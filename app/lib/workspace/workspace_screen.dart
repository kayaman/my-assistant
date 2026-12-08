// The workspace for one vault: tree + tags, editor, backlinks. Three panes when wide,
// drawers when narrow. Port of web/src/workspace/Workspace.tsx.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../core/links.dart';
import '../core/paths.dart';
import '../core/tree.dart';
import '../features/files/files_screen.dart';
import '../features/links/backlinks_panel.dart';
import '../features/links/tags_panel.dart';
import '../features/search/search_screen.dart';
import '../features/sharing/members_screen.dart';
import '../providers.dart';
import 'dialogs.dart';
import 'history_screen.dart';
import 'note_pane.dart';
import 'note_tree.dart';

/// Width at which the workspace shows tree, editor and backlinks side by side.
const wideLayoutBreakpoint = 900.0;
const _sideWidth = 280.0;

/// Three-pane (wide) / drawer (narrow) workspace for one vault: tree, editor, side panel.
class WorkspaceScreen extends ConsumerStatefulWidget {
  const WorkspaceScreen({super.key, required this.vault, this.trailingActions = const []});
  final VaultSummary vault;

  /// Appended to the app bar (the shell's account menu). The workspace owns the only app bar.
  final List<Widget> trailingActions;

  /// Before leaving the workspace around [context] without a route pop (route pops are
  /// guarded already): saves the open note and asks if text would be lost. True to go on.
  static Future<bool> confirmLeave(BuildContext context) =>
      context.findAncestorStateOfType<_WorkspaceScreenState>()?._confirmLeaveNote() ?? Future.value(true);

  @override
  ConsumerState<WorkspaceScreen> createState() => _WorkspaceScreenState();
}

class _WorkspaceScreenState extends ConsumerState<WorkspaceScreen> {
  final _scaffoldKey = GlobalKey<ScaffoldState>();

  /// Others may have changed the vault while the app was in the background.
  late final AppLifecycleListener _lifecycle;
  GlobalKey<NotePaneState> _paneKey = GlobalKey();
  String? _openId;
  String? _tag;

  VaultSummary get _vault => widget.vault;
  bool get _canEdit => _vault.role.atLeast(Role.editor);
  NotesApi get _api => ref.read(apiProvider);
  NotePaneState? get _pane => _paneKey.currentState;
  List<NoteMeta> get _notes => ref.read(treeProvider(_vault.id)).value?.notes ?? const [];

  /// Re-fetch what the sidebar shows: the tree and the tag counts.
  void _refreshTree() {
    if (!mounted) return;
    ref.invalidate(treeProvider(_vault.id));
    ref.invalidate(tagsProvider(_vault.id));
  }

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _refreshTree);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _pullToRefresh() =>
      ref.refresh(treeProvider(_vault.id).future).then((_) {}, onError: (_) {});

  void _toast(String text) {
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(text)));
  }

  void _closeDrawers() {
    final s = _scaffoldKey.currentState;
    if (s == null) return;
    if (s.isDrawerOpen) s.closeDrawer();
    if (s.isEndDrawerOpen) s.closeEndDrawer();
  }

  /// The single guard for leaving the open note: flush, and ask before dropping text that
  /// didn't save. True when it is fine to leave.
  Future<bool> _confirmLeaveNote() => _pane?.confirmLeave() ?? Future.value(true);

  Future<void> _open(String noteId) async {
    _closeDrawers();
    if (noteId == _openId) return;
    if (!await _confirmLeaveNote() || !mounted || noteId == _openId) return;
    setState(() {
      _openId = noteId;
      _paneKey = GlobalKey();
    });
  }

  void _closeNote() => setState(() {
        _openId = null;
        _paneKey = GlobalKey();
      });

  String _fromPath() => _pane?.path ?? '';

  bool _isResolved(String raw) => resolveNoteLink(raw, _notes, _fromPath()) != null;

  /// Follow a wikilink: open the note it resolves to, or create it (editor+).
  Future<void> _openTarget(String raw) async {
    final hit = resolveNoteLink(raw, _notes, _fromPath());
    if (hit != null) return _open(hit.id);
    if (!_canEdit) return _toast('That note doesn’t exist, and this vault is read-only for you.');
    try {
      final note = await _api.createNote(_vault.id, newNotePathFor(raw));
      _refreshTree();
      _open(note.id);
    } on PathTakenException {
      // The tree was stale: the note exists now. Look again.
      final tree = await ref.refresh(treeProvider(_vault.id).future);
      final again = resolveNoteLink(raw, tree.notes, _fromPath());
      if (again != null) {
        _open(again.id);
      } else {
        _toast('Couldn’t create “${parseWikilink(raw).target}”: that name is taken.');
      }
    } catch (e) {
      _toast('Couldn’t create the note: $e');
    }
  }

  /// After a save: refresh the tree and tags when something they show (path, tags) changed.
  /// Saves can land after the workspace is gone (the final flush), hence the mounted check.
  void _onMeta(NoteMeta meta) {
    if (!mounted) return;
    final known = _notes.where((n) => n.id == meta.id).firstOrNull;
    if (known == null || known.path != meta.path || known.tags.join('\n') != meta.tags.join('\n')) {
      _refreshTree();
    }
  }

  /// A save changed the open note's outgoing links: any note's backlinks may be stale.
  void _onLinksChanged() {
    if (mounted) ref.invalidate(backlinksProvider);
  }

  void _onMissing() {
    _toast('That note no longer exists.');
    _refreshTree();
    _closeNote();
  }

  /* ── tree actions (editor+) ── */

  Future<void> _newNote(String folder) async {
    String? createdId;
    await showPromptDialog(
      context,
      title: 'New note',
      label: 'Name',
      initial: 'Untitled',
      hint: folder.isEmpty ? null : 'In $folder',
      submitLabel: 'Create',
      onSubmit: (raw) async {
        final name = raw.trim().replaceFirst(RegExp(r'\.md$', caseSensitive: false), '').trim();
        if (name.isEmpty) return 'Enter a name.';
        if (name.contains('/') || name.contains(r'\')) return 'Names can’t contain “/”.';
        String path;
        try {
          path = normalizePath(folder.isEmpty ? '$name.md' : '$folder/$name.md');
        } on InvalidPathException {
          return 'That isn’t a valid name.';
        }
        try {
          final note = await _api.createNote(_vault.id, path);
          _refreshTree();
          createdId = note.id;
          return null;
        } on PathTakenException {
          return 'That name is taken: there is already a note called “$name” here.';
        }
      },
    );
    // Opened once the prompt is gone, so a leave confirmation can't stack under it.
    final id = createdId;
    if (id != null && mounted) await _open(id);
  }

  Future<void> _newFolder(String parent) async {
    await showPromptDialog(
      context,
      title: 'New folder',
      label: 'Folder path',
      initial: parent.isEmpty ? '' : '$parent/',
      hint: 'Use “/” for nested folders, like Projects/2027.',
      submitLabel: 'Create folder',
      onSubmit: (raw) async {
        String path;
        try {
          path = normalizePath(raw);
        } on InvalidPathException {
          return 'That isn’t a valid folder name.';
        }
        final folders = ref.read(treeProvider(_vault.id)).value?.folders ?? const [];
        if (folders.any((f) => pathKey(f) == pathKey(path))) return '“$path” already exists.';
        await _api.createFolder(_vault.id, path);
        _refreshTree();
        return null;
      },
    );
  }

  Future<void> _rename(NoteMeta meta) async {
    await showPromptDialog(
      context,
      title: 'Rename or move note',
      label: 'Path in the vault',
      initial: meta.path.replaceFirst(RegExp(r'\.md$', caseSensitive: false), ''),
      hint: 'Change the folder part to move it, like Archive/2026/Plan.',
      submitLabel: 'Save',
      onSubmit: (raw) async {
        String path;
        try {
          path = '${normalizePath(raw).replaceFirst(RegExp(r'\.md$', caseSensitive: false), '')}.md';
          path = normalizePath(path);
        } on InvalidPathException {
          return 'That isn’t a valid name.';
        }
        if (path == meta.path) return null;
        final pane = _pane;
        String? err;
        if (meta.id == _openId && pane != null) {
          err = await pane.moveTo(path);
        } else {
          err = await _moveClosed(meta.id, path);
        }
        if (err == null) _refreshTree();
        return err;
      },
    );
  }

  Future<String?> _moveClosed(String noteId, String path) async {
    final note = await _api.getNote(_vault.id, noteId);
    try {
      final r = await _api.saveNote(_vault.id, noteId, note.version, note.body, path: path);
      return switch (r) {
        Saved() => null,
        Conflict() => 'This note changed meanwhile. Try again.',
        Deleted() => 'This note no longer exists.',
      };
    } on PathTakenException {
      return 'That name is taken: there is already a note at “${titleFromPath(path)}”.';
    }
  }

  Future<void> _delete(NoteMeta meta) async {
    final ok = await showConfirmDialog(
      context,
      title: 'Delete note?',
      message: '“${meta.title}” will be deleted for everyone in this vault. Links to it will show as missing.',
      confirmLabel: 'Delete note',
      danger: true,
    );
    if (!ok || !mounted) return;
    final isOpen = meta.id == _openId;
    var version = meta.version;
    final pane = _pane;
    if (isOpen && pane != null) {
      // Save pending edits first so our own autosave can't look like someone else's.
      await pane.flush();
      version = pane.version ?? version;
    }
    try {
      final r = await _api.deleteNote(_vault.id, meta.id, version: version);
      if (r is Conflict) {
        if (!mounted) return;
        final anyway = await showConfirmDialog(
          context,
          title: 'This note changed since you opened it',
          message: 'A newer version (v${r.current.version}) exists. Delete “${meta.title}” anyway? '
              'The newer text will be deleted too, for everyone in this vault.',
          confirmLabel: 'Delete anyway',
          danger: true,
        );
        if (!anyway) return;
        // Only an explicit "Delete anyway" sends no If-Match.
        await _api.deleteNote(_vault.id, meta.id);
      }
      if (meta.id == _openId) {
        _pane?.discard();
        _closeNote();
      }
      _refreshTree();
    } on NotFoundException {
      _refreshTree();
    } catch (e) {
      _toast('Couldn’t delete the note: $e');
    }
  }

  Future<void> _deleteFolder(String path) async {
    final ok = await showConfirmDialog(
      context,
      title: 'Delete folder?',
      message: 'The empty folder “$path” will be removed.',
      confirmLabel: 'Delete folder',
      danger: true,
    );
    if (!ok) return;
    try {
      await _api.deleteFolder(_vault.id, path);
      _refreshTree();
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.status == 409) {
        await showMessageDialog(
          context,
          title: 'Folder not empty',
          message: '“$path” isn’t empty. Move or delete its notes first.',
        );
        _refreshTree();
      } else {
        _toast('Couldn’t delete the folder: $e');
      }
    }
  }

  /* ── navigation ── */

  /// The feature screens are full Scaffolds with their own app bars.
  void _push(Widget Function(BuildContext context) screen) {
    Navigator.of(context).push(MaterialPageRoute<void>(builder: screen));
  }

  // SearchScreen pops itself, then calls onOpen.
  void _openSearch() => _push((_) => SearchScreen(vault: _vault, onOpen: _open));

  void _openHistory() {
    final id = _openId;
    if (id == null) return;
    final title = titleFromPath(_pane?.path ?? _notes.where((n) => n.id == id).firstOrNull?.path ?? '');
    Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => HistoryScreen(
        vault: _vault,
        noteId: id,
        title: title,
        onRestore: (v) async {
          final pane = _pane;
          if (pane == null || _openId != id) return 'The note is not open.';
          return pane.restore(v);
        },
      ),
    ));
  }

  /* ── layout ── */

  Widget _sidebar() {
    final treeAsync = ref.watch(treeProvider(_vault.id));
    final theme = Theme.of(context);
    final tag = _tag;
    final Widget tree = switch (treeAsync) {
      AsyncData(:final value) => NoteTreeView(
          nodes: buildTree(value.folders, value.notes, tag: tag),
          selectedId: _openId,
          canEdit: _canEdit,
          expandAll: tag != null,
          onOpen: (n) => _open(n.id),
          onNewNote: _newNote,
          onNewFolder: _newFolder,
          onRename: _rename,
          onDelete: _delete,
          onDeleteFolder: _deleteFolder,
        ),
      AsyncError(:final error) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('Couldn’t load the notes: $error', textAlign: TextAlign.center),
            TextButton(onPressed: _refreshTree, child: const Text('Try again')),
          ]),
        ),
      _ => const Center(child: CircularProgressIndicator()),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 4, 0),
          child: Row(children: [
            Expanded(child: Text('Notes', style: theme.textTheme.titleSmall)),
            IconButton(
              tooltip: 'Refresh notes',
              icon: const Icon(Icons.refresh),
              onPressed: _refreshTree,
            ),
            if (_canEdit) ...[
              IconButton(
                key: const Key('new-note'),
                tooltip: 'New note',
                icon: const Icon(Icons.note_add_outlined),
                onPressed: () => _newNote(''),
              ),
              IconButton(
                key: const Key('new-folder'),
                tooltip: 'New folder',
                icon: const Icon(Icons.create_new_folder_outlined),
                onPressed: () => _newFolder(''),
              ),
            ],
          ]),
        ),
        if (tag != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Align(
              alignment: Alignment.centerLeft,
              child: InputChip(
                key: const Key('tag-filter'),
                label: Text('#$tag'),
                onDeleted: () => setState(() => _tag = null),
                deleteButtonTooltipMessage: 'Clear tag filter',
              ),
            ),
          ),
        Expanded(child: RefreshIndicator(onRefresh: _pullToRefresh, child: tree)),
        const Divider(height: 1),
        SizedBox(
          height: 220,
          child: TagsPanel(
            vault: _vault,
            onTag: (t) => setState(() => _tag = t),
          ),
        ),
      ],
    );
  }

  Widget _editor() {
    final id = _openId;
    if (id == null) {
      return Center(
        child: Text(
          _canEdit ? 'Pick a note, or create one.' : 'Pick a note to read.',
          style: Theme.of(context).textTheme.bodyLarge,
        ),
      );
    }
    return NotePane(
      key: _paneKey,
      vault: _vault,
      noteId: id,
      isResolved: _isResolved,
      onWikilink: _openTarget,
      onMeta: _onMeta,
      onLinksChanged: _onLinksChanged,
      onMissing: _onMissing,
    );
  }

  Widget _backlinks() {
    final id = _openId;
    if (id == null) {
      return const Center(
        child: Padding(padding: EdgeInsets.all(16), child: Text('Open a note to see its backlinks.')),
      );
    }
    return BacklinksPanel(key: ValueKey('backlinks:$id'), vault: _vault, noteId: id, onOpen: _open);
  }

  @override
  Widget build(BuildContext context) {
    // Keep the (auto-disposed) tree alive while the workspace is open, even when the narrow
    // layout's drawer isn't built: wikilink resolution reads it.
    ref.watch(treeProvider(_vault.id));
    final wide = MediaQuery.sizeOf(context).width >= wideLayoutBreakpoint;
    final appBar = AppBar(
      title: Text(_vault.name),
      actions: [
        IconButton(tooltip: 'Search', icon: const Icon(Icons.search), onPressed: _openSearch),
        IconButton(
          tooltip: 'Files',
          icon: const Icon(Icons.attach_file),
          onPressed: () => _push((_) => FilesScreen(vault: _vault)),
        ),
        IconButton(
          tooltip: 'Members',
          icon: const Icon(Icons.group_outlined),
          onPressed: () => _push((_) => MembersScreen(vault: _vault)),
        ),
        IconButton(
          tooltip: 'History',
          icon: const Icon(Icons.history),
          onPressed: _openId == null ? null : _openHistory,
        ),
        if (!wide)
          IconButton(
            tooltip: 'Backlinks',
            icon: const Icon(Icons.link),
            onPressed: () => _scaffoldKey.currentState?.openEndDrawer(),
          ),
        ...widget.trailingActions,
      ],
    );
    if (wide) {
      return Scaffold(
        key: _scaffoldKey,
        appBar: appBar,
        body: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: _sideWidth, child: _sidebar()),
            const VerticalDivider(width: 1),
            Expanded(child: _editor()),
            const VerticalDivider(width: 1),
            SizedBox(width: _sideWidth, child: _backlinks()),
          ],
        ),
      );
    }
    return Scaffold(
      key: _scaffoldKey,
      appBar: appBar,
      drawer: Drawer(child: SafeArea(child: _sidebar())),
      endDrawer: Drawer(child: SafeArea(child: _backlinks())),
      body: _editor(),
    );
  }
}
