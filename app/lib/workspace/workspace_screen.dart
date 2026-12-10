// The workspace for one vault: tree + tags, editor, backlinks. Three panes when wide,
// drawers when narrow. Port of web/src/workspace/Workspace.tsx.
import 'dart:async';

import 'package:flutter/material.dart';

import 'error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../auth/auth.dart' show AppConfig;
import '../core/links.dart';
import '../core/notetext.dart';
import '../core/paths.dart';
import '../core/tree.dart';
import '../features/download/download.dart' show embedsFiles;
import '../features/download/note_download.dart';
import '../features/files/attachment_open.dart' show canOpenAttachment, openAttachment;
import '../features/files/files_screen.dart';
import '../offline/attachment_sync.dart' show AttachmentState, folderSize;
import '../features/links/backlinks_panel.dart';
import '../features/links/tags_panel.dart';
import '../features/search/search_screen.dart';
import '../features/share/share_out.dart';
import '../features/sharing/members_screen.dart';
import '../features/tasks/tasks_screen.dart';
import '../features/transfer/transfer.dart';
import '../features/trash/trash_screen.dart';
import '../offline/outbox.dart' show FolderOp, isTempId;
import '../offline/sync_engine.dart';
import '../providers.dart';
import '../settings/app_settings.dart';
import '../theme/brand_mark.dart';
import '../settings/settings_screen.dart' show openSettings;
import 'command_sheet.dart';
import 'commands.dart';
import 'dialogs.dart';
import 'folder_move.dart';
import 'folder_picker.dart';
import 'history_screen.dart';
import 'note_actions.dart';
import 'note_pane.dart';
import 'note_tree.dart';
import 'peek_sheet.dart' show peekExcerpt;

/// Width at which the workspace shows tree, editor and backlinks side by side.
const wideLayoutBreakpoint = 900.0;
const _sideWidth = 280.0;

/// Recent notes shown above the tree.
const _recentShown = 5;

enum _VaultAction { backlinks, history, files, members, tasks, trash, export, import }

/// The page a published note is read at: `https://<domain>/p/<token>` (the API's domain).
String publicNoteUrl(AppConfig config, String token) {
  final base = config.apiBase.endsWith('/') ? config.apiBase.substring(0, config.apiBase.length - 1) : config.apiBase;
  return '$base/p/$token';
}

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

  /// M10: the vault's sync engine; null = online only (no local copy).
  VaultSync? get _sync => ref.read(vaultSyncProvider(_vault.id));
  bool get _online => ref.read(syncStatusProvider(_vault.id)).value?.online ?? true;
  NotePaneState? get _pane => _paneKey.currentState;
  List<NoteMeta> get _notes => ref.read(treeProvider(_vault.id)).value?.notes ?? const [];
  VaultSettings get _settings => ref.read(vaultSettingsOverrideProvider(_vault.id)) ?? _vault.settings;
  List<String> get _pins => ref.read(pinsOverrideProvider(_vault.id)) ?? _vault.pins;
  NoteMeta? _metaOf(String id) => _notes.where((n) => n.id == id).firstOrNull;
  NoteMeta? _metaAt(String path) => _notes.where((n) => pathKey(n.path) == pathKey(path)).firstOrNull;

  /// Re-fetch what the sidebar shows: the tree and the tag counts.
  void _refreshTree() {
    if (!mounted) return;
    ref.invalidate(treeProvider(_vault.id));
    ref.invalidate(tagsProvider(_vault.id));
  }

  /// The app is in the foreground: the sync engine polls only then.
  bool _resumed = true;

  @override
  void initState() {
    super.initState();
    final state = WidgetsBinding.instance.lifecycleState;
    _resumed = state == null || state == AppLifecycleState.resumed;
    _lifecycle = AppLifecycleListener(
      onResume: _onResume,
      onShow: () => _sync?.setActive(true),
      onHide: () => _sync?.setActive(false),
      onPause: () => _sync?.setActive(false),
    );
    // Keeps the engine alive while the workspace is open, and polling while resumed.
    ref.listenManual<VaultSync?>(vaultSyncProvider(_vault.id), (prev, next) {
      prev?.setActive(false);
      next?.setActive(_resumed);
      _engine = next;
      _syncEvents?.cancel();
      _syncEvents = next?.events.listen(_onSyncEvent);
    }, fireImmediately: true);
    ref.listenManual(syncStatusProvider(_vault.id), (_, _) => _tellFailedFolders());
  }

  StreamSubscription<SyncEvent>? _syncEvents;

  /// M11a: what replaying offline structure changes did, told whichever note is open.
  void _onSyncEvent(SyncEvent e) {
    if (!mounted) return;
    switch (e) {
      case NoteKept(:final note):
        _refreshTree();
        _toast('“${note.title}” was changed on another device, so it was kept.');
      case NoteMoved(:final path, :final requested) when path != requested:
        _toast('“${titleFromPath(requested)}” was saved as “${titleFromPath(path)}”, because that name was taken.');
      case NoteRecreated(:final note):
        _toast('“${note.title}” was deleted on another device; your changes were saved as a new note.');
      default:
        break;
    }
  }

  /// Refused folder changes, each with Discard (from the sync chip): the lasting way back
  /// after the notice is gone.
  Future<void> _showFailedFolders() async {
    final sync = _sync;
    if (sync == null) return;
    await showDialog<void>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) {
          final failed = sync.failedFolders();
          if (failed.isEmpty) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (context.mounted) Navigator.of(context).pop();
            });
          }
          return AlertDialog(
            key: const Key('failed-folders'),
            title: const Text('Folder changes that couldn’t sync'),
            content: SizedBox(
              width: 360,
              child: ListView(shrinkWrap: true, children: [
                for (final f in failed)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(f.op == FolderOp.mkdir ? Icons.create_new_folder_outlined : Icons.folder_delete_outlined),
                    title: Text(f.path),
                    subtitle: Text(f.op == FolderOp.mkdir ? 'New folder' : 'Delete folder'),
                    trailing: TextButton(
                      key: ValueKey('discard-folder:${f.path}'),
                      onPressed: () async {
                        await sync.discardFailedFolder(f.path);
                        setDialogState(() {});
                      },
                      child: const Text('Discard'),
                    ),
                  ),
              ]),
            ),
            actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Close'))],
          );
        },
      ),
    );
  }

  /// Refused folder changes already told (by path key), so each is told once.
  final _toldFolders = <String>{};

  void _tellFailedFolders() {
    final sync = _sync;
    if (sync == null || !mounted) return;
    final failed = [for (final f in sync.failedFolders()) f.path];
    final keys = {for (final p in failed) pathKey(p)};
    _toldFolders.retainAll(keys);
    final fresh = [for (final p in failed) if (_toldFolders.add(pathKey(p))) p];
    if (fresh.isEmpty) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(
      content: const Text('A folder change couldn’t sync.'),
      // A notice only: the sync chip lists refused folder changes until they are discarded.
      persist: false,
      action: SnackBarAction(
        label: 'Discard',
        onPressed: () async {
          for (final p in failed) {
            await sync.discardFailedFolder(p);
          }
        },
      ),
    ));
  }

  /// The engine this workspace made active; it outlives the workspace (one per vault for
  /// the session), so it is made inactive again on leaving.
  VaultSync? _engine;

  /// Back in the foreground: others may have changed the vault meanwhile.
  void _onResume() {
    _resumed = true;
    final sync = _sync;
    if (sync == null) return _refreshTree();
    sync.setActive(true); // syncs at once, then polls
  }

  /// Through the sync engine when there is one (works offline), else straight to the API.
  Future<Note> _createNote(String path, {String? body}) =>
      _sync?.create(path, body: body) ?? _api.createNote(_vault.id, path, body: body);

  Future<Note> _readNote(String id) => _sync?.readNote(id) ?? _api.getNote(_vault.id, id);

  /// The tree as fresh as can be: synced first (offline: the local copy).
  Future<Tree> _freshTree() async {
    final sync = _sync;
    if (sync == null) return ref.refresh(treeProvider(_vault.id).future);
    if (sync.status.online) await sync.syncNow();
    return sync.localTree();
  }

  /// A note created offline reached the server under its real id.
  void _onRemapped(String oldId, Note note) {
    if (!mounted) return;
    if (_openId == oldId) setState(() => _openId = note.id);
    final settings = ref.read(settingsProvider.notifier);
    if (ref.read(settingsProvider).recentIn(_vault.id).contains(oldId)) {
      settings.forgetRecent(_vault.id, oldId);
      settings.recordRecent(_vault.id, note.id);
    }
  }

  @override
  void dispose() {
    _syncEvents?.cancel();
    _engine?.setActive(false);
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _pullToRefresh() {
    final sync = _sync;
    if (sync != null) return sync.syncNow();
    return ref.refresh(treeProvider(_vault.id).future).then((_) {}, onError: (_) {});
  }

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
    ref.read(settingsProvider.notifier).recordRecent(_vault.id, noteId);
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
      final note = await _createNote(newNotePathFor(raw));
      _refreshTree();
      _open(note.id);
    } on PathTakenException {
      // The tree was stale: the note exists now. Look again.
      final tree = await _freshTree();
      final again = resolveNoteLink(raw, tree.notes, _fromPath());
      if (again != null) {
        _open(again.id);
      } else {
        _toast('Couldn’t create “${parseWikilink(raw).target}”: that name is taken.');
      }
    } catch (e) {
      _toast(couldnt('create the note', e));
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

  /// The note being moved to the trash here: its NoteGone is ours, not news.
  String? _trashing;

  void _onMissing() {
    if (_openId != null && _openId == _trashing) return;
    _toast('That note no longer exists.');
    _refreshTree();
    _closeNote();
  }

  /* ── tree actions (editor+) ── */

  /// With [template], its body goes through applyTemplate (title = the new note's name).
  Future<void> _newNote(String folder, {Note? template}) async {
    String? createdId;
    await showPromptDialog(
      context,
      title: template == null ? 'New note' : 'New note from “${template.title}”',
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
        final body = template == null ? null : applyTemplate(template.body, now: DateTime.now(), title: name);
        try {
          final note = await _createNote(path, body: body);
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

  /// The notes in the vault's templates folder (and its subfolders), by path.
  List<NoteMeta> _templates() {
    final folder = _settings.templatesFolder;
    final prefix = folder.isEmpty ? '' : '${pathKey(folder)}/';
    return _notes.where((n) => pathKey(n.path).startsWith(prefix)).toList()
      ..sort((a, b) => pathKey(a.path).compareTo(pathKey(b.path)));
  }

  /// Pick a note from the templates folder, then name the new note (vault root).
  Future<void> _newFromTemplate() async {
    _closeDrawers();
    final folder = _settings.templatesFolder;
    final templates = _templates();
    if (templates.isEmpty) {
      return showMessageDialog(
        context,
        title: 'No templates yet',
        message: folder.isEmpty
            ? 'Create a note to use it as a template.'
            : 'Notes in the “$folder” folder are offered as templates. '
                'Create one there, or pick another folder in Settings.',
      );
    }
    final picked = await showDialog<NoteMeta>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('New from template'),
        children: [
          for (final t in templates)
            SimpleDialogOption(
              key: ValueKey('template:${t.id}'),
              onPressed: () => Navigator.of(context).pop(t),
              child: ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.note_alt_outlined),
                title: Text(t.title),
                subtitle: folder.isEmpty ? null : Text(t.path.substring(folder.length + 1)),
              ),
            ),
        ],
      ),
    );
    if (picked == null || !mounted) return;
    final Note tpl;
    try {
      tpl = await _readNote(picked.id);
    } catch (e) {
      return _toast(couldnt('read the template', e));
    }
    if (mounted) await _newNote('', template: tpl);
  }

  /// Open today's daily note (settings: folder and name format), creating it from the
  /// daily template when it doesn't exist yet.
  Future<void> _openDaily() async {
    _closeDrawers();
    final now = DateTime.now();
    final settings = _settings;
    String path;
    try {
      path = normalizePath(dailyNotePath(settings, now));
    } on InvalidPathException {
      return _toast('The daily note format doesn’t make a valid name. Fix it in Settings.');
    }
    var existing = _metaAt(path);
    if (existing == null) {
      // The tree may be stale (created on another device).
      try {
        final tree = await _freshTree();
        existing = tree.notes.where((n) => pathKey(n.path) == pathKey(path)).firstOrNull;
      } catch (_) {
        // offline: try to create; a taken path is handled below
      }
    }
    if (existing != null) return _open(existing.id);
    if (!mounted) return;
    String? body;
    final tplPath = settings.dailyTemplate;
    if (tplPath != null) {
      final tpl = _metaAt(tplPath);
      if (tpl == null) {
        _toast('The daily template “$tplPath” doesn’t exist, so today’s note starts empty.');
      } else {
        try {
          body = applyTemplate((await _readNote(tpl.id)).body, now: now, title: titleFromPath(path));
        } catch (e) {
          _toast(couldnt('read the daily template', e));
        }
      }
    }
    try {
      final note = await _createNote(path, body: body);
      _refreshTree();
      await _open(note.id);
    } on PathTakenException {
      final tree = await _freshTree();
      final again = tree.notes.where((n) => pathKey(n.path) == pathKey(path)).firstOrNull;
      if (again != null) await _open(again.id);
    } catch (e) {
      _toast(couldnt('create today’s note', e));
    }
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
        final sync = _sync;
        try {
          // Through the sync engine: offline it is queued and shown at once (M11a).
          if (sync != null) {
            await sync.createFolder(path);
          } else {
            await _api.createFolder(_vault.id, path);
          }
        } on InvalidPathException {
          return 'That isn’t a valid folder name.';
        }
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
        return _moveNote(meta, path);
      },
    );
  }

  /// Rename or move [meta] to [path] (works offline); an error to show, or null.
  Future<String?> _moveNote(NoteMeta meta, String path) async {
    final pane = _pane;
    final err = meta.id == _openId && pane != null ? await pane.moveTo(path) : await _moveClosed(meta, path);
    if (err == null) _refreshTree();
    return err;
  }

  /* ── M12: Move to folder…, Rename folder…, drag and drop ── */

  Tree get _tree => ref.read(treeProvider(_vault.id)).value ?? const Tree(folders: [], notes: []);

  static String _name(String path) => path.substring(path.lastIndexOf('/') + 1);

  static String _join(String folder, String name) => folder.isEmpty ? name : '$folder/$name';

  /// "Move to folder…" in the note menu; works offline like Rename or move.
  Future<void> _pickFolderForNote(NoteMeta meta) async {
    final to = await showFolderPicker(context, allFolders(_tree),
        title: 'Move “${meta.title}” to', current: parentFolder(meta.path));
    if (to != null && mounted) await _moveNoteInto(meta, to);
  }

  Future<void> _moveNoteInto(NoteMeta meta, String folder) async {
    final err = await _moveNote(meta, _join(folder, _name(meta.path)));
    _toast(err ?? 'Moved “${meta.title}” to ${folderLabel(folder)}.');
  }

  /// An attachment dropped on a folder (online only, like the Files screen's move).
  Future<void> _moveFileInto(TreeFile f, String folder) async {
    try {
      await _api.moveFile(_vault.id, f.id, folder);
      _toast('Moved “${f.name}” to ${folderLabel(folder)}.');
    } on PathTakenException {
      _toast('${folderLabel(folder)} already has a file named “${f.name}”.');
    } on NotFoundException catch (e) {
      _toast(e.code == 'folder_not_found' ? 'That folder no longer exists.' : couldnt('move “${f.name}”', e));
    } catch (e) {
      _toast(couldnt('move “${f.name}”', e));
    }
    if (!mounted) return;
    _refreshTree();
    ref.invalidate(filesProvider(_vault.id));
  }

  void _onDrop(TreeDragItem item, String folder) {
    switch (item) {
      case DraggedNote(:final note):
        _moveNoteInto(note, folder);
      case DraggedFile(:final file):
        _moveFileInto(file, folder);
      case DraggedFolder(:final path):
        _moveFolder(path, _join(folder, _name(path)));
    }
  }

  /// "Move to folder…" in the folder menu: anywhere but into itself.
  Future<void> _pickFolderForFolder(String folder) async {
    final to = await showFolderPicker(context, allFolders(_tree),
        title: 'Move “${_name(folder)}” to', excludeSubtreeOf: folder, current: parentFolder(folder));
    if (to != null && mounted) await _moveFolder(folder, _join(to, _name(folder)));
  }

  /// "Rename folder…": a new name in the same parent.
  Future<void> _renameFolder(String folder) async {
    final parent = parentFolder(folder);
    String? to;
    await showPromptDialog(
      context,
      title: 'Rename folder',
      label: 'Name',
      initial: _name(folder),
      submitLabel: 'Rename',
      onSubmit: (raw) async {
        final name = raw.trim();
        if (name.isEmpty) return 'Enter a name.';
        if (name.contains('/') || name.contains(r'\')) return 'Names can’t contain “/”.';
        String path;
        try {
          path = normalizePath(_join(parent, name));
        } on InvalidPathException {
          return 'That isn’t a valid name.';
        }
        if (path == folder) return null;
        final clash = _folderMoveClash(folder, path);
        if (clash != null) return clash;
        to = path;
        return null;
      },
    );
    final target = to;
    if (target != null && mounted) await _moveFolder(folder, target);
  }

  /// Why moving [from] to [to] can't work, seen from the local tree; null when it may.
  String? _folderMoveClash(String from, String to) {
    final invalid = checkFolderMove(from, to);
    if (invalid != null) return folderMoveErrorText(invalid, to);
    if (pathKey(from) == pathKey(to)) return null; // a case-only rename
    final tree = _tree;
    final key = pathKey(to);
    if (allFolders(tree).any((f) => pathKey(f) == key) || tree.notes.any((n) => pathKey(n.path) == key)) {
      return folderMoveErrorText('path_taken', to);
    }
    return null;
  }

  /// A folder move started here is running.
  bool _folderMoving = false;

  /// Moves (or renames) folder [from] to [to]: online only, one server job. The open note's
  /// text is saved and the outbox sent first; the sync chip says "Moving folder…" meanwhile.
  /// With [resume] (Try again after a failed move) the same move is sent again: the server
  /// finishes it, so a half-moved `to` isn't a clash.
  Future<void> _moveFolder(String from, String to, {bool resume = false}) async {
    if (!_online) return _toast('Moving a folder is $onlineOnlyHint.');
    final clash = resume ? null : _folderMoveClash(from, to);
    if (clash != null) return _toast(clash);
    if (_folderMoving) return _toast(folderMoveErrorText('job_running', to));
    _folderMoving = true;
    try {
      await _pane?.flush();
      final sync = _sync;
      final interval = ref.read(jobPollIntervalProvider);
      final Job job;
      if (sync != null) {
        job = await sync.moveFolder(from, to, interval: interval);
      } else {
        _toast('Moving folder…');
        job = await runFolderMoveJob(_api, _vault.id, from, to, interval);
      }
      if (!mounted) return;
      _refreshTree();
      if (job.status != JobStatus.done) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(
          content: Text(folderMoveErrorText(job.error, to)),
          persist: false,
          action: SnackBarAction(label: 'Try again', onPressed: () => _moveFolder(from, to, resume: true)),
        ));
        return;
      }
      final open = _pane?.path;
      final skipped = job.stats?.skipped ?? 0;
      // A note that stayed behind (its name taken at `to`) keeps its path.
      if (open != null && isUnderFolder(open, from) && _metaAt(open) == null) {
        _pane?.followPath(remapPath(open, from, to));
      }
      final done = pathKey(parentFolder(from)) == pathKey(parentFolder(to))
          ? 'Renamed “${_name(from)}” to “${_name(to)}”.'
          : 'Moved “${_name(from)}” to ${folderLabel(parentFolder(to))}.';
      _toast(skipped == 0 ? done : '$done ${skippedText(skipped, from)}');
    } on ForbiddenException {
      _toast('You need editor access to move folders.');
    } on UnauthorizedException {
      // The sign-in flow takes over.
    } on ApiException catch (e) {
      _toast(folderMoveErrorText(e.code, to));
      _refreshTree();
    } catch (e) {
      _toast(isNetworkError(e)
          ? 'The connection dropped. If the move had started, it finishes on the server.'
          : couldnt('move the folder', e));
    } finally {
      _folderMoving = false;
    }
  }

  Future<String?> _moveClosed(NoteMeta meta, String path) async {
    final sync = _sync;
    try {
      final WriteResult r;
      if (sync != null) {
        // Over the version the tree shows (offline: queued and shown at once).
        r = await sync.move(meta.id, meta.version, path);
      } else {
        final note = await _api.getNote(_vault.id, meta.id);
        r = await _api.saveNote(_vault.id, meta.id, note.version, note.body, path: path);
      }
      return switch (r) {
        Saved() => null,
        Conflict() => 'This note changed meanwhile. Try again.',
        Deleted() => 'This note no longer exists.',
      };
    } on PathTakenException {
      return 'That name is taken: there is already a note at “${titleFromPath(path)}”.';
    } on InvalidPathException {
      return 'That isn’t a valid name.';
    } on NotFoundException {
      return 'This note no longer exists.';
    } on StateError {
      return blockedHint;
    }
  }

  /// Move a note to the trash (restorable for 30 days), with an Undo on the snack bar.
  /// Through the sync engine it works offline (M11a: queued, hidden at once); unsent text
  /// would go with it, so that asks first.
  Future<void> _trash(NoteMeta meta) async {
    _closeDrawers();
    final isOpen = meta.id == _openId;
    var version = meta.version;
    final pane = _pane;
    if (isOpen && pane != null) {
      // Save pending edits first so our own autosave can't look like someone else's.
      await pane.flush();
      version = pane.version ?? version;
    }
    final sync = _sync;
    if (sync != null && sync.hasUnsentText(meta.id)) {
      if (!mounted) return;
      final discard = await showConfirmDialog(
        context,
        title: 'Delete this note?',
        message: 'This note has changes that haven’t synced yet. Deleting it discards them.',
        confirmLabel: 'Move to trash',
        danger: true,
      );
      if (!discard) return;
    }
    // Only around the calls that may emit NoteGone, not across a dialog.
    Future<WriteResult> send(int? over) async {
      _trashing = meta.id;
      try {
        return sync != null
            ? await sync.trash(meta.id, over ?? version)
            : await _api.deleteNote(_vault.id, meta.id, version: over);
      } finally {
        if (_trashing == meta.id) _trashing = null;
      }
    }

    try {
      var r = await send(version);
      while (r is Conflict) {
        if (!mounted) return;
        final current = r.current;
        final anyway = await showConfirmDialog(
          context,
          title: 'This note changed since you opened it',
          message: 'A newer version (v${current.version}) exists. Move “${meta.title}” to the trash anyway? '
              'It goes with the newer text, for everyone in this vault.',
          confirmLabel: 'Move to trash anyway',
          danger: true,
        );
        if (!anyway) return;
        // Only an explicit "anyway" goes over the newer version (no If-Match without the engine).
        r = await send(sync != null ? current.version : null);
      }
      // Close the open note here: its NoteGone (if any) was ours, not news.
      if (meta.id == _openId) {
        _pane?.discard();
        _closeNote();
      }
      ref.read(settingsProvider.notifier).forgetRecent(_vault.id, meta.id);
      _refreshTree();
      if (!mounted) return;
      final api = _api;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(
          content: Text('Moved “${meta.title}” to the trash.'),
          // Times out, so what replay tells later (kept, renamed) shows; inside the grace
          // period a note made offline stays undoable (R11).
          persist: false,
          duration: const Duration(milliseconds: undoGraceMs - 2000),
          action: SnackBarAction(label: 'Undo', onPressed: () => _undoTrash(sync, api, meta)),
        ));
    } on NotFoundException {
      _refreshTree();
    } on StateError {
      _toast(blockedHint);
    } catch (e) {
      _toast(couldnt('move the note to the trash', e));
    }
  }

  /// [sync] and [api] are captured when the snack bar is shown: it may be tapped after
  /// this workspace is gone. A delete still queued is taken back on this device; one
  /// already sent comes back from the trash.
  Future<void> _undoTrash(VaultSync? sync, NotesApi api, NoteMeta meta) async {
    try {
      if (sync != null && await sync.undoTrash(meta.id)) {
        _refreshTree();
        return;
      }
      // A note made offline: once its create went it has a real id, and its delete put it
      // in the server's trash. One never sent never reached the trash (R11).
      final id = sync?.resolveId(meta.id) ?? meta.id;
      if (isTempId(id)) return _toast('Couldn’t undo; the note was already removed.');
      final restored = await api.restoreNote(_vault.id, id);
      _refreshTree();
      if (restored.path != meta.path) _toast('Restored as “${restored.path}”.');
    } catch (e) {
      _toast(couldnt('restore “${meta.title}”', e));
    }
  }

  /* ── note menu ── */

  void _onNoteAction(NoteMeta meta, NoteAction action) {
    switch (action) {
      case NoteAction.pin:
        _setPinned(meta, true);
      case NoteAction.unpin:
        _setPinned(meta, false);
      case NoteAction.share:
        _share(meta);
      case NoteAction.copyLink:
        _copyLink(meta);
      case NoteAction.download:
        _download(meta);
      case NoteAction.rename:
        _rename(meta);
      case NoteAction.moveToFolder:
        _pickFolderForNote(meta);
      case NoteAction.publish:
        _publish(meta);
      case NoteAction.unpublish:
        _unpublish(meta);
      case NoteAction.trash:
        _trash(meta);
    }
  }

  /// Only the latest pin change's answer is adopted.
  int _pinSeq = 0;

  /// Optimistic: the list changes at once and reverts if the server refuses.
  Future<void> _setPinned(NoteMeta meta, bool pin) async {
    final before = _pins;
    final next = [
      ...before.where((id) => id != meta.id),
      if (pin) meta.id,
    ];
    if (pin && next.length > maxPins) return _toast('You can pin up to $maxPins notes.');
    final pins = ref.read(pinsOverrideProvider(_vault.id).notifier);
    final seq = ++_pinSeq;
    pins.set(next);
    try {
      final saved = await _api.setPins(_vault.id, next);
      if (seq == _pinSeq) pins.set(saved);
    } catch (e) {
      if (seq != _pinSeq) return;
      pins.set(before);
      _toast(couldnt('${pin ? 'pin' : 'unpin'} “${meta.title}”', e));
    }
  }

  Future<void> _publish(NoteMeta meta) async {
    try {
      final r = await _api.publish(_vault.id, meta.id);
      _refreshTree();
      await ref.read(copyTextProvider)(r.url);
      _toast('Published. Anyone with the link can read it; link copied.');
    } catch (e) {
      _toast(couldnt('publish “${meta.title}”', e));
    }
  }

  Future<void> _unpublish(NoteMeta meta) async {
    try {
      await _api.unpublish(_vault.id, meta.id);
      _refreshTree();
      _toast('“${meta.title}” is no longer published. The old link stops working.');
    } catch (e) {
      _toast(couldnt('stop publishing', e));
    }
  }

  Future<void> _copyLink(NoteMeta meta) async {
    final token = meta.publicToken;
    if (token == null) return;
    await ref.read(copyTextProvider)(publicNoteUrl(ref.read(configProvider), token));
    _toast('Link copied.');
  }

  /// The public link when published, else the note's Markdown.
  Future<void> _share(NoteMeta meta) async {
    final share = ref.read(shareTextProvider);
    final token = meta.publicToken;
    try {
      if (token != null) {
        await share(publicNoteUrl(ref.read(configProvider), token), subject: meta.title);
        return;
      }
      final pane = _pane;
      final text = meta.id == _openId && pane != null ? pane.text : null;
      await share(text ?? (await _readNote(meta.id)).body, subject: meta.title);
    } catch (e) {
      _toast(couldnt('share “${meta.title}”', e));
    }
  }

  /// The open note's text as shown (it may not be saved yet), else the stored body (the
  /// local copy when offline). The zip needs the server, so not for notes made offline.
  Future<void> _download(NoteMeta meta) async {
    final String body;
    try {
      final pane = _pane;
      final text = meta.id == _openId && pane != null ? pane.text : null;
      body = text ?? (await _readNote(meta.id)).body;
    } catch (e) {
      return _toast(couldnt('read “${meta.title}”', e));
    }
    if (!mounted) return;
    final format = await showNoteDownloadSheet(
      context,
      online: _online && !isTempId(meta.id),
      embedsFiles: embedsFiles(body),
    );
    if (!mounted || format == null) return;
    switch (format) {
      case NoteDownloadFormat.markdown:
        await saveNoteMarkdown(context, ref, title: meta.title, body: body);
      case NoteDownloadFormat.zip:
        await saveNoteZip(context, ref,
            vaultId: _vault.id, title: meta.title, body: body, noteFolder: parentFolder(meta.path));
    }
  }

  /// Pin and publish are off while offline, and for notes made offline until they reach
  /// the server. Rename, move and trash work offline (M11a), not while the note waits on a
  /// refused or conflicting change.
  Widget _noteMenu(NoteMeta meta, List<String> pins) {
    final free = !(_sync?.isBlocked(meta.id) ?? false);
    return NoteActionsMenu(
      note: meta,
      canEdit: _canEdit,
      pinned: pins.contains(meta.id),
      online: _online && !isTempId(meta.id),
      canMove: free,
      canTrash: free,
      onSelected: (a) => _onNoteAction(meta, a),
    );
  }

  /* ── tasks ── */

  /// The open note's tasks go through its pane (autosave); others are edited directly.
  Future<ToggleOutcome> _toggleTask(VaultTask t) async {
    final pane = _pane;
    if (t.noteId == _openId && pane != null) {
      return pane.toggleTask(t.line, t.text, wantDone: !t.done) ? ToggleOutcome.toggled : ToggleOutcome.stale;
    }
    return toggleTaskInNote(_api, _vault.id, t);
  }

  /// Narrow screens also get Files and Members here instead of app bar icons.
  Widget _vaultMenu(bool wide, bool online) {
    // Everything here needs the server, except Files (M11b: the copies kept offline).
    PopupMenuItem<_VaultAction> item(_VaultAction v, IconData icon, String label, {bool offline = false}) {
      final on = online || offline;
      return PopupMenuItem(
        value: v,
        enabled: on,
        child: ListTile(
          contentPadding: EdgeInsets.zero,
          enabled: on,
          leading: Icon(icon),
          title: Text(label),
          subtitle: on ? null : const Text(onlineOnlyHint),
        ),
      );
    }

    return PopupMenuButton<_VaultAction>(
      tooltip: 'Vault menu',
      icon: const Icon(Icons.more_vert),
      onSelected: _onVaultAction,
      itemBuilder: (_) => [
        // Phones: the open note's backlinks and history live here, not in the app bar.
        if (!wide && _openId != null) ...[
          PopupMenuItem(
            value: _VaultAction.backlinks,
            child: const ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.link),
              title: Text('Backlinks'),
            ),
          ),
          if (!isTempId(_openId!)) item(_VaultAction.history, Icons.history, 'History'),
          const PopupMenuDivider(),
        ],
        if (!wide) ...[
          item(_VaultAction.files, Icons.attach_file, 'Files', offline: true),
          item(_VaultAction.members, Icons.group_outlined, 'Members'),
        ],
        item(_VaultAction.tasks, Icons.checklist, 'Tasks'),
        item(_VaultAction.trash, Icons.delete_outline, 'Trash'),
        const PopupMenuDivider(),
        item(_VaultAction.export, Icons.download_outlined, 'Export vault'),
        if (_canEdit) item(_VaultAction.import, Icons.upload_outlined, 'Import zip…'),
      ],
    );
  }

  void _onVaultAction(_VaultAction a) {
    switch (a) {
      case _VaultAction.backlinks:
        _scaffoldKey.currentState?.openEndDrawer();
      case _VaultAction.history:
        _openHistory();
      case _VaultAction.files:
        _openFiles();
      case _VaultAction.members:
        _push((_) => MembersScreen(vault: _vault));
      case _VaultAction.tasks:
        _push((_) => TasksScreen(vault: _vault, onOpen: _open, onToggle: _toggleTask));
      case _VaultAction.trash:
        _push((_) => TrashScreen(vault: _vault));
      case _VaultAction.export:
        exportVault(context, _vault);
      case _VaultAction.import:
        importVault(context, ref, _vault);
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
    final sync = _sync;
    try {
      // Through the sync engine: offline it is queued and hidden at once (M11a).
      if (sync != null) {
        await sync.deleteFolder(path);
      } else {
        await _api.deleteFolder(_vault.id, path);
      }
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
        _toast(couldnt('delete the folder', e));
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

  /// An attachment tapped in the tree: like the Files screen (the device's copy first).
  Future<void> _openFile(TreeFile f) async {
    final meta = FileMeta.fromTree(f);
    if (!canOpenAttachment(ref, _vault.id, meta, online: _online)) {
      return _toast('“${f.name}” is $onlineOnlyHint.');
    }
    try {
      await openAttachment(ref, _vault.id, meta);
    } catch (e) {
      _toast(couldnt('open “${f.name}”', e));
    }
  }

  /// "Keep attachments offline" for [folder] ('' = the whole vault) on this device.
  Future<void> _keepOffline(String folder, bool on) async {
    final sync = _sync;
    if (sync == null) return;
    final files = ref.read(treeProvider(_vault.id)).value?.files ?? const <TreeFile>[];
    final where = folder.isEmpty ? 'this vault' : folder;
    final size = formatBytes(folderSize(files, folder));
    try {
      await sync.setOfflineFolder(folder, on);
      _toast(on
          ? 'Attachments in $where ($size) are kept on this device.'
          : 'Attachments in $where are no longer kept on this device.');
    } catch (e) {
      _toast(couldnt('change what is kept offline', e));
    }
  }

  /// Attachments; uploads go to the open note's folder (M11b).
  void _openFiles() {
    final id = _openId;
    final path = id == null ? null : (_pane?.path ?? _metaOf(id)?.path);
    _push((_) => FilesScreen(vault: _vault, folder: path == null ? '' : parentFolder(path)));
  }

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

  /* ── M13: command sheet and desktop shortcuts (wiring) ── */

  /// The registry's view of the workspace. The trail callbacks (focus, read, open beside,
  /// close column, go to heading) and switchVault come with the M13 shell.
  CommandCtx _commandCtx() {
    final id = _openId;
    final meta = id == null ? null : _metaOf(id);
    final tree = ref.read(treeProvider(_vault.id)).value;
    final folder = meta == null ? '' : parentFolder(meta.path);
    final held = _sync != null && (tree?.filesListed ?? false)
        ? ref.read(attachmentStateProvider(_vault.id)).value ?? const AttachmentState()
        : null;
    final kept = held?.keeps(folder);
    final settings = ref.read(settingsProvider.notifier);
    VoidCallback? onNote(void Function(NoteMeta m) f) => meta == null ? null : () => f(meta);
    return CommandCtx(
      role: _vault.role,
      offline: !_online,
      noteId: meta?.id,
      noteTitle: meta?.title,
      pinned: meta != null && _pins.contains(meta.id),
      published: meta?.publicToken != null,
      blocked: meta != null && (_sync?.isBlocked(meta.id) ?? false),
      keptOffline: meta == null ? null : kept,
      keptVia: kept == true && !held!.marked(folder) ? parentFolder(folder) : null,
      themeMode: ref.read(settingsProvider).themeMode,
      apple: isApplePlatform,
      newNote: () => _newNote(''),
      newFromTemplate: _newFromTemplate,
      newFolder: () => _newFolder(''),
      daily: _openDaily,
      rename: onNote(_rename),
      moveTo: onNote(_pickFolderForNote),
      togglePin: onNote((m) => _setPinned(m, !_pins.contains(m.id))),
      trash: onNote(_trash),
      share: onNote(_share),
      download: onNote(_download),
      copyLink: onNote(_copyLink),
      togglePublish: onNote((m) => m.publicToken != null ? _unpublish(m) : _publish(m)),
      history: _openHistory,
      toggleKeptOffline: kept == null ? null : () => _keepOffline(folder, !kept),
      searchText: _openSearch,
      files: _openFiles,
      tasks: () => _onVaultAction(_VaultAction.tasks),
      openTrash: () => _onVaultAction(_VaultAction.trash),
      shareVault: () => _onVaultAction(_VaultAction.members),
      exportVault: () => _onVaultAction(_VaultAction.export),
      importVault: () => _onVaultAction(_VaultAction.import),
      setTheme: settings.setThemeMode,
      settings: () => openSettings(context, vault: _vault),
      showShortcuts: () => showShortcutsDialog(context, commands: buildCommands(_commandCtx()), apple: isApplePlatform),
    );
  }

  Future<void> _openCommandSheet() {
    final ctx = _commandCtx();
    return showCommandSheet(
      context,
      notes: _notes,
      recent: ref.read(settingsProvider).recentIn(_vault.id),
      commands: buildCommands(ctx),
      ctx: ctx,
      onOpen: _open,
    );
  }

  Widget _withCommands(Widget child) => CommandShortcuts(
        ctx: _commandCtx(),
        onPalette: _openCommandSheet,
        enabled: isDesktopPlatform,
        child: child,
      );

  /// Link previews read the local copy first (offline too), then the server.
  Future<String> _peekExcerpt(String raw) async {
    final hit = resolveNoteLink(raw, _notes, _fromPath());
    return hit == null ? '' : peekExcerpt(_readNote(hit.id));
  }

  Widget get _commandButton => IconButton(
        key: const Key('command-sheet-button'),
        tooltip: 'Go to or do anything',
        icon: const Icon(Icons.bolt_outlined),
        onPressed: _openCommandSheet,
      );

  /* ── layout ── */

  Widget _sidebar(bool online) {
    final treeAsync = ref.watch(treeProvider(_vault.id));
    final pins = ref.pins(_vault);
    final recentIds = ref.watch(settingsProvider.select((s) => s.recentIn(_vault.id)));
    final theme = Theme.of(context);
    final tag = _tag;
    // M11b: attachments in the tree, and "Keep attachments offline" (with a sync engine and
    // a server that lists files in the tree).
    final files = switch (treeAsync) {
      AsyncData(:final value) when value.filesListed => value.files,
      _ => null,
    };
    final attachments = ref.watch(vaultSyncProvider(_vault.id)) == null || files == null
        ? null
        : ref.watch(attachmentStateProvider(_vault.id)).value ?? const AttachmentState();
    final Widget tree = switch (treeAsync) {
      AsyncData(:final value) => () {
          final byId = {for (final n in value.notes) n.id: n};
          final pinned = [for (final id in pins) ?byId[id]];
          final recent = [
            for (final id in recentIds)
              if (!pins.contains(id)) ?byId[id],
          ].take(_recentShown).toList();
          return NoteTreeView(
            nodes: buildTree(value.folders, value.notes, tag: tag, files: value.files),
            onOpenFile: _openFile,
            attachments: attachments,
            folderSize: (folder) => folderSize(value.files, folder),
            onKeepOffline: _keepOffline,
            selectedId: _openId,
            canEdit: _canEdit,
            expandAll: tag != null,
            onOpen: (n) => _open(n.id),
            onNewNote: _newNote,
            onNewFolder: _newFolder,
            onDeleteFolder: _deleteFolder,
            onMoveFolder: _pickFolderForFolder,
            onRenameFolder: _renameFolder,
            // No dragging under a tag filter: the tree shows only part of each folder.
            onDrop: tag == null ? _onDrop : null,
            onDownloadFolder: (folder) => exportFolder(context, _vault, folder),
            online: online,
            noteMenu: (n) => _noteMenu(n, pins),
            header: tag != null
                ? const []
                : [
                    NoteShortcutSection(
                      title: 'Pinned',
                      icon: Icons.push_pin_outlined,
                      notes: pinned,
                      selectedId: _openId,
                      onOpen: (n) => _open(n.id),
                      keyPrefix: 'pinned',
                    ),
                    NoteShortcutSection(
                      title: 'Recent',
                      icon: Icons.schedule,
                      notes: recent,
                      selectedId: _openId,
                      onOpen: (n) => _open(n.id),
                      keyPrefix: 'recent',
                    ),
                  ],
          );
        }(),
      AsyncError(:final error) => Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(couldnt('load the notes', error), textAlign: TextAlign.center),
            TextButton(onPressed: _refreshTree, child: const Text('Try again')),
          ]),
        ),
      _ => const Center(child: CircularProgressIndicator()),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 4, 6),
          child: Row(children: [
            if (_canEdit)
              Expanded(
                child: FilledButton.tonalIcon(
                  key: const Key('new-note'),
                  style: FilledButton.styleFrom(alignment: Alignment.centerLeft),
                  onPressed: () => _newNote(''),
                  icon: const Icon(Icons.edit_note),
                  label: const Text('New note'),
                ),
              )
            else
              Expanded(child: Padding(
                padding: const EdgeInsets.only(left: 4),
                child: Text(_vault.name, style: theme.textTheme.titleMedium, overflow: TextOverflow.ellipsis),
              )),
            PopupMenuButton<String>(
              key: const Key('tree-more'),
              tooltip: 'More',
              icon: const Icon(Icons.more_horiz),
              onSelected: (v) => switch (v) {
                'template' => _newFromTemplate(),
                'folder' => _newFolder(''),
                'offline' => _keepOffline('', !(attachments?.marked('') ?? false)),
                _ => _refreshTree(),
              },
              itemBuilder: (_) => [
                if (_canEdit) ...[
                  const PopupMenuItem(
                    key: Key('new-from-template'),
                    value: 'template',
                    child: ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(Icons.note_alt_outlined),
                      title: Text('New from template'),
                    ),
                  ),
                  // Folders are made offline too (M11a).
                  const PopupMenuItem(
                    key: Key('new-folder'),
                    value: 'folder',
                    child: ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(Icons.create_new_folder_outlined),
                      title: Text('New folder'),
                    ),
                  ),
                  const PopupMenuDivider(),
                ],
                const PopupMenuItem(
                  value: 'refresh',
                  child: ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(Icons.refresh),
                    title: Text('Refresh notes'),
                  ),
                ),
                // M11b: the vault root = every attachment of the vault, on this device.
                if (attachments != null && files != null)
                  CheckedPopupMenuItem(
                    key: const Key('keep-all-offline'),
                    value: 'offline',
                    checked: attachments.marked(''),
                    child: Text('Keep all attachments offline · ${formatBytes(folderSize(files, ''))}'),
                  ),
              ],
            ),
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
        if (ref.watch(tagsProvider(_vault.id)).value?.isEmpty != true) ...[
          const Divider(height: 1),
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 200),
            child: TagsPanel(
              vault: _vault,
              onTag: (t) => setState(() => _tag = t),
            ),
          ),
        ],
      ],
    );
  }

  Widget _editor() {
    final id = _openId;
    if (id == null) {
      final theme = Theme.of(context);
      return Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const BrandMark(size: 56),
            const SizedBox(height: 20),
            Text(_vault.name, style: theme.textTheme.headlineSmall, textAlign: TextAlign.center),
            const SizedBox(height: 6),
            Text(
              _canEdit ? 'Pick a note, or create one.' : 'Pick a note to read.',
              style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant),
              textAlign: TextAlign.center,
            ),
            if (_canEdit) ...[
              const SizedBox(height: 24),
              FilledButton.icon(
                key: const Key('new-note-empty'),
                onPressed: () => _newNote(''),
                icon: const Icon(Icons.edit_note),
                label: const Text('New note'),
              ),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                key: const Key('daily-empty'),
                onPressed: _openDaily,
                icon: const Icon(Icons.today),
                label: const Text('Open today’s note'),
              ),
            ],
          ]),
        ),
      );
    }
    final meta = _metaOf(id);
    final pins = ref.pins(_vault);
    return NotePane(
      key: _paneKey,
      vault: _vault,
      noteId: id,
      isResolved: _isResolved,
      onWikilink: _openTarget,
      peek: _peekExcerpt,
      onMeta: _onMeta,
      onLinksChanged: _onLinksChanged,
      onMissing: _onMissing,
      onStaleTask: () => _toast('That task moved while you were editing. Try again.'),
      onRemapped: _onRemapped,
      headerActions: [
        if (meta?.publicToken != null) const Padding(padding: EdgeInsets.all(8), child: PublishedBadge()),
        if (meta != null) KeyedSubtree(key: const Key('open-note-menu'), child: _noteMenu(meta, pins)),
      ],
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
    final sync = ref.watch(syncStatusProvider(_vault.id)).value;
    final online = sync?.online ?? true;
    String hint(String label) => online ? label : '$label ($onlineOnlyHint)';
    final wide = MediaQuery.sizeOf(context).width >= wideLayoutBreakpoint;
    // Changes from offline still waiting in the other vaults (replayed in the background).
    final elsewhere = (ref.watch(pendingByVaultProvider).value ?? const {})
        .entries
        .where((e) => e.key != _vault.id)
        .fold<int>(0, (a, e) => a + e.value);
    final strip = !wide && sync != null && describeSync(sync, elsewhere: elsewhere) != null;
    // Refused folder changes are discarded from the chip (M11a).
    final folderFix = (_sync?.failedFolders().isNotEmpty ?? false) ? _showFailedFolders : null;
    final appBar = AppBar(
      title: Text(_vault.name),
      bottom: strip
          ? PreferredSize(
              preferredSize: const Size.fromHeight(28),
              child: SyncStatusChip(status: sync, elsewhere: elsewhere, banner: true, onTap: folderFix),
            )
          : null,
      actions: [
        if (wide && sync != null) SyncStatusChip(status: sync, elsewhere: elsewhere, onTap: folderFix),
        IconButton(tooltip: 'Search', icon: const Icon(Icons.search), onPressed: _openSearch),
        _commandButton,
        if (_canEdit) IconButton(tooltip: 'Today’s note', icon: const Icon(Icons.today), onPressed: _openDaily),
        if (wide) ...[
          IconButton(
            // M11b: works offline too (the files kept on this device).
            tooltip: 'Files',
            icon: const Icon(Icons.attach_file),
            onPressed: _openFiles,
          ),
          IconButton(
            tooltip: hint('Members'),
            icon: const Icon(Icons.group_outlined),
            onPressed: online ? () => _push((_) => MembersScreen(vault: _vault)) : null,
          ),
        ],
        if (wide)
          IconButton(
            tooltip: hint('History'),
            icon: const Icon(Icons.history),
            onPressed: _openId == null || !online || isTempId(_openId!) ? null : _openHistory,
          ),
        _vaultMenu(wide, online),
        ...widget.trailingActions,
      ],
    );
    if (wide) {
      return _withCommands(Scaffold(
        key: _scaffoldKey,
        appBar: appBar,
        body: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: _sideWidth, child: _sidebar(online)),
            const VerticalDivider(width: 1),
            Expanded(child: _editor()),
            const VerticalDivider(width: 1),
            SizedBox(width: _sideWidth, child: _backlinks()),
          ],
        ),
      ));
    }
    return _withCommands(Scaffold(
      key: _scaffoldKey,
      appBar: appBar,
      drawer: Drawer(child: SafeArea(child: _sidebar(online))),
      endDrawer: Drawer(child: SafeArea(child: _backlinks())),
      body: _editor(),
    ));
  }
}

/// What the sync status says: (icon, label, tooltip), or null when there is nothing to
/// say (online, nothing waiting). [elsewhere]: changes waiting in other vaults, shown when
/// this vault has nothing to say.
(IconData, String, String)? describeSync(SyncStatus s, {int elsewhere = 0}) =>
    _describeVault(s) ??
    (elsewhere > 0
        ? (
            Icons.cloud_upload_outlined,
            '$elsewhere waiting in other vaults',
            'Changes made offline in other vaults are sent in the background.',
          )
        : null);

(IconData, String, String)? _describeVault(SyncStatus s) {
  final waiting = s.pending - s.conflicts - s.failed;
  final moving = s.moving;
  if (moving != null && s.online) {
    return (Icons.drive_file_move_outlined, 'Moving folder…', 'Moving “$moving” and everything in it.');
  }
  if (!s.online) {
    return (
      Icons.cloud_off,
      s.pending - s.failed <= 0 ? 'Offline' : 'Offline · ${s.pending - s.failed} waiting',
      'No connection. Notes open from this device; edits and new notes are kept here '
          'and sent when you are back online.',
    );
  }
  if (waiting > 0) return (Icons.sync, 'Syncing…', 'Sending changes made offline.');
  if (s.failed > 0) {
    return (
      Icons.error_outline,
      '${s.failed} couldn’t sync',
      'The server refused changes made offline. Open the note to copy or discard them; '
          'tap here for folder changes.',
    );
  }
  if (s.conflicts > 0) {
    return (
      Icons.warning_amber,
      s.conflicts == 1 ? '1 conflict' : '${s.conflicts} conflicts',
      'Changes made offline met newer versions. Open the note to choose.',
    );
  }
  if (s.downloading > 0) {
    return (
      Icons.cloud_download_outlined,
      'Downloading ${s.downloading} attachment${s.downloading == 1 ? '' : 's'}…',
      'Saving the attachments of folders kept offline on this device.',
    );
  }
  return null;
}

/// The vault's sync status (M10): a chip in the app bar on wide screens, a strip under it
/// ([banner]) on phones, where the app bar has no room left. Nothing while online with
/// nothing waiting.
class SyncStatusChip extends StatelessWidget {
  const SyncStatusChip({super.key, required this.status, this.elsewhere = 0, this.banner = false, this.onTap});
  final SyncStatus status;

  /// Set while there is something to act on here (refused folder changes, M11a).
  final VoidCallback? onTap;

  /// Changes waiting in other vaults.
  final int elsewhere;
  final bool banner;

  @override
  Widget build(BuildContext context) {
    final shown = describeSync(status, elsewhere: elsewhere);
    if (shown == null) return const SizedBox.shrink();
    final (icon, label, tip) = shown;
    final scheme = Theme.of(context).colorScheme;
    final color = status.online ? scheme.primary : scheme.error;
    final tap = onTap;
    Widget tappable(Widget child) => tap == null ? child : InkWell(onTap: tap, child: child);
    if (banner) {
      return tappable(Tooltip(
        message: tip,
        child: Container(
          key: const Key('sync-status'),
          height: 28,
          color: scheme.surfaceContainerHighest,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Row(children: [
            Icon(icon, size: 16, color: color),
            const SizedBox(width: 8),
            Expanded(child: Text(label, overflow: TextOverflow.ellipsis)),
          ]),
        ),
      ));
    }
    return Tooltip(
      message: tip,
      child: Padding(
        key: const Key('sync-status'),
        padding: const EdgeInsets.symmetric(horizontal: 8),
        child: tap == null
            ? Chip(
                avatar: Icon(icon, size: 16, color: color),
                label: Text(label),
                visualDensity: VisualDensity.compact,
              )
            : ActionChip(
                avatar: Icon(icon, size: 16, color: color),
                label: Text(label),
                visualDensity: VisualDensity.compact,
                onPressed: tap,
              ),
      ),
    );
  }
}
