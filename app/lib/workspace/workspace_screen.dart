// The workspace for one vault (M13 "Trail"): following a [[link]] opens the note as a new
// column to the right, so the path of thought stays visible. Desktop (>= 1200): rail, folder
// panel, spines and two open columns; tablet (700-1199): one open column; phone: a trail strip
// and one column. Port of web/src/workspace/Workspace.tsx; trail rules in core/trail.dart.
import '../core/prompts.dart';
import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData, LogicalKeyboardKey;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../auth/auth.dart' show AppConfig;
import '../core/links.dart';
import '../core/notetext.dart';
import '../core/paths.dart';
import '../core/trail.dart';
import '../core/tree.dart';
import '../features/download/download.dart' show embedsFiles;
import '../features/download/note_download.dart';
import '../features/files/attachment_open.dart' show canOpenAttachment, openAttachment, shareAttachment;
import '../features/files/file_utils.dart';
import '../offline/attachment_sync.dart' show AttachmentState, folderSize;
import '../features/links/backlinks_panel.dart';
import '../features/links/tags_panel.dart';
import '../features/prompts/prompt_library.dart';
import '../core/skills.dart';
import '../features/search/search_screen.dart';
import '../features/skills/skill_library.dart';
import '../features/share/share_out.dart';
import '../features/sharing/members_screen.dart';
import '../features/tasks/tasks_screen.dart';
import '../features/transfer/transfer.dart';
import '../features/trash/trash_screen.dart';
import '../offline/outbox.dart' show FolderOp, isTempId;
import '../offline/sync_engine.dart';
import '../providers.dart';
import '../settings/app_settings.dart';
import '../settings/settings_screen.dart' show openSettings;
import '../theme/app_theme.dart';
import 'dialogs.dart';
import 'folder_move.dart';
import 'folder_picker.dart';
import 'history_screen.dart';
import 'note_actions.dart';
import 'note_pane.dart';
import 'note_tree.dart';
import 'command_sheet.dart';
import 'folder_delete.dart';
import 'commands.dart';
import 'error_text.dart';
import 'peek_sheet.dart' show peekExcerpt;
import 'skeleton.dart';
import 'trail/rail.dart';
import 'trail/spine.dart';
import 'trail/trail_columns.dart';
import 'trail/trail_state.dart';
import 'trail/trail_strip.dart';

/// Below this, an open column gets no narrower: extra spines fold away.
const _minColumnWidth = 380.0;

/// Recent notes shown above the tree.
const _recentShown = 5;

enum _VaultAction { prompts, skills, members, tasks, trash, export, import }

/// The page a published note is read at: `https://<domain>/p/<token>` (the API's domain).
String publicNoteUrl(AppConfig config, String token) {
  final base = config.apiBase.endsWith('/') ? config.apiBase.substring(0, config.apiBase.length - 1) : config.apiBase;
  return '$base/p/$token';
}

/// The trail workspace for one vault: rail, folder panel, spines and columns.
class WorkspaceScreen extends ConsumerStatefulWidget {
  const WorkspaceScreen({
    super.key,
    required this.vault,
    this.trailingActions = const [],
    this.onSwitchVault,
    this.onOpenCommands,
  });
  final VaultSummary vault;

  /// The shell's account menu: at the bottom of the rail, or in the phone's app bar.
  final List<Widget> trailingActions;

  /// The vault switcher in the rail (back to the vault list); null hides it. The open
  /// note is left through its guard first.
  final VoidCallback? onSwitchVault;

  /// Opens the command palette (rail search button, phone search button, Ctrl/Cmd-K).
  /// Until one is supplied, the search screen opens instead.
  final void Function(BuildContext context, TrailCommands commands)? onOpenCommands;

  /// The workspace's commands around [context] (toggleFocus, toggleRead, openBeside,
  /// closeColumn, goToHeading...), or null outside a workspace.
  static TrailCommands? commandsOf(BuildContext context) => context.findAncestorStateOfType<_WorkspaceScreenState>();

  /// Before leaving the workspace around [context] without a route pop (route pops are
  /// guarded already): saves the open note and asks if text would be lost. True to go on.
  static Future<bool> confirmLeave(BuildContext context) =>
      context.findAncestorStateOfType<_WorkspaceScreenState>()?._confirmLeaveNote() ?? Future.value(true);

  @override
  ConsumerState<WorkspaceScreen> createState() => _WorkspaceScreenState();
}

class _WorkspaceScreenState extends ConsumerState<WorkspaceScreen> implements TrailCommands {
  final _scaffoldKey = GlobalKey<ScaffoldState>();

  /// Others may have changed the vault while the app was in the background.
  late final AppLifecycleListener _lifecycle;

  /// The active column's editor. A new key whenever another note becomes active, so the
  /// editor state never moves from one note to the next.
  GlobalKey<NotePaneState> _paneKey = GlobalKey();
  String? _tag;

  /// Focus mode: only the active column, centred.
  bool _focus = false;

  /// Tablets: the folder panel shown over the columns.
  bool _overlay = false;

  /// The layout tier of the last build.
  TrailLayout _layout = TrailLayout.desktop;

  Trail get _trail => ref.read(trailProvider(_vault.id));
  String? get _openId => _trail.activeId;

  @override
  String get vaultId => _vault.id;

  @override
  String? get activeNoteId => _openId;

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
              child: ListView(
                shrinkWrap: true,
                children: [
                  for (final f in failed)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(
                        f.op == FolderOp.mkdir ? Icons.create_new_folder_outlined : Icons.folder_delete_outlined,
                      ),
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
                ],
              ),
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
    final fresh = [
      for (final p in failed)
        if (_toldFolders.add(pathKey(p))) p,
    ];
    if (fresh.isEmpty) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      SnackBar(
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
      ),
    );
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

  /// A note created offline reached the server under its real id: it keeps its column
  /// (and its editor).
  void _onRemapped(String oldId, Note note) {
    if (!mounted) return;
    ref.read(trailProvider(_vault.id).notifier).set(trailSwapId(_trail, oldId, note.id));
    setState(() {});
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

  /// Adopt [next] as the trail. A new active note gets a fresh editor and goes on the recent
  /// list. No checks: see [_go].
  void _setTrail(Trail next) {
    final before = _openId;
    ref.read(trailProvider(_vault.id).notifier).set(next);
    final now = next.activeId;
    if (now != before) {
      _paneKey = GlobalKey();
      if (now != null) {
        ref.read(settingsProvider.notifier).recordRecent(_vault.id, now);
        _overlay = false;
      }
    }
    if (next.isEmpty) _focus = false;
    if (mounted) setState(() {});
  }

  /// Change the trail with [change]. When the active note would change, the open editor is
  /// left through its guard first (saves pending text, asks before losing any).
  Future<void> _go(Trail Function(Trail t) change) async {
    _goes++;
    _closeDrawers();
    if (change(_trail).activeId != _openId) {
      if (!await _confirmLeaveNote() || !mounted) return;
    }
    _setTrail(change(_trail));
  }

  /// Counts trail changes started, so a tap that also followed a link doesn't activate.
  int _goes = 0;

  /// A tap in column [index] that isn't active: activate it, unless the same tap already
  /// did something to the trail (a link in it was followed).
  void _tapColumn(int index) {
    final seen = _goes;
    scheduleMicrotask(() {
      if (mounted && _goes == seen) _activate(index);
    });
  }

  /// From outside a column (tree, search, tasks, daily note, new note): a fresh trail.
  Future<void> _open(String noteId) => _go((_) => trailFresh(noteId));

  @override
  Future<void> openNote(String noteId) => _open(noteId);

  @override
  Future<void> openBeside(String noteId) => _go((t) => trailAppend(t, noteId));

  @override
  Future<void> closeColumn([int? index]) {
    final i = index ?? _trail.active;
    if (i < 0) return Future.value();
    return _go((t) => trailClose(t, i));
  }

  Future<void> _activate(int index) => _go((t) => trailActivate(t, index));

  /// Phones: back goes to the previous column, then from the first to the tree.
  Future<void> _back() {
    final t = _trail;
    if (t.active > 0) return _activate(t.active - 1);
    return _go((_) => Trail.empty);
  }

  /// [id] left the vault (trashed, gone): its column closes, no questions asked.
  void _closeNote([String? id]) {
    final gone = id ?? _openId;
    if (gone == null) return;
    _setTrail(trailRemove(_trail, gone));
  }

  @override
  void toggleFocus() {
    if (_trail.isEmpty && !_focus) return;
    setState(() => _focus = !_focus);
  }

  @override
  void toggleRead() => _pane?.togglePreview();

  @override
  Future<void> goToHeading([String? heading]) async {
    final pane = _pane;
    if (pane == null) return;
    final all = pane.headings();
    if (all.isEmpty) return _toast('This note has no headings.');
    if (heading != null) {
      final hit = all.where((h) => h.text.toLowerCase() == heading.toLowerCase()).firstOrNull;
      if (hit != null) pane.goToOffset(hit.offset);
      return;
    }
    final picked = await showDialog<int>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('Go to heading'),
        children: [
          for (final h in all)
            SimpleDialogOption(
              key: ValueKey('heading:${h.offset}'),
              onPressed: () => Navigator.of(context).pop(h.offset),
              child: Padding(
                padding: EdgeInsets.only(left: (h.level - 1) * 14.0),
                child: Text(h.text, overflow: TextOverflow.ellipsis),
              ),
            ),
        ],
      ),
    );
    if (picked != null && mounted) _pane?.goToOffset(picked);
  }

  /// Where the note in column [i] lives (links resolve from there).
  String _pathOfColumn(int i) {
    final t = _trail;
    if (i < 0 || i >= t.ids.length) return _pane?.path ?? '';
    final id = t.ids[i];
    return (i == t.active ? _pane?.path : null) ?? _metaOf(id)?.path ?? '';
  }

  bool _isResolvedFrom(int i, String raw) => resolveNoteLink(raw, _notes, _pathOfColumn(i)) != null;

  /// Follow a wikilink in the active column.
  Future<void> _openTarget(String raw) => _followLink(_trail.active, raw);

  /// Follow a wikilink in column [from]: the note opens as the column after it (created
  /// first when it doesn't exist yet, editor+).
  Future<void> _followLink(int from, String raw) async {
    final fromPath = _pathOfColumn(from);
    final hit = resolveNoteLink(raw, _notes, fromPath);
    if (hit != null) return _go((t) => trailFollow(t, from, hit.id));
    if (!_canEdit) return _toast('That note doesn’t exist, and this library is read-only for you.');
    try {
      final note = await _createNote(newNotePathFor(raw));
      _refreshTree();
      await _go((t) => trailFollow(t, from, note.id));
    } on PathTakenException {
      // The tree was stale: the note exists now. Look again.
      final tree = await _freshTree();
      final again = resolveNoteLink(raw, tree.notes, fromPath);
      if (again != null) {
        await _go((t) => trailFollow(t, from, again.id));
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

  /// A column that isn't active could not load its note: it closes.
  void _onColumnGone(String id) {
    if (!mounted || !_trail.ids.contains(id) || id == _openId) return;
    _closeNote(id);
  }

  /* ── tree actions (editor+) ── */

  /// With [template], its body goes through applyTemplate (title = the new note's name).
  Future<void> _newNote(String folder, {Note? template}) async {
    String? createdId;
    await showPromptDialog(
      context,
      title: template != null
          ? 'New note from “${template.title}”'
          : isPromptPath('$folder/x')
              ? 'New prompt'
              : 'New note',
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
        final body = template != null
            ? applyTemplate(template.body, now: DateTime.now(), title: name)
            : isPromptPath(path)
                ? newPromptBody
                : null;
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
      label: 'Path in the library',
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
    final to = await showFolderPicker(
      context,
      allFolders(_tree),
      title: 'Move “${meta.title}” to',
      current: parentFolder(meta.path),
    );
    if (to != null && mounted) await _moveNoteInto(meta, to);
  }

  Future<void> _moveNoteInto(NoteMeta meta, String folder) async {
    final err = await _moveNote(meta, _join(folder, _name(meta.path)));
    _toast(err ?? 'Moved “${meta.title}” to ${folderLabel(folder)}.');
  }

  /// An attachment dropped on a folder (online only).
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
    final to = await showFolderPicker(
      context,
      allFolders(_tree),
      title: 'Move “${_name(folder)}” to',
      excludeSubtreeOf: folder,
      current: parentFolder(folder),
    );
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
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          SnackBar(
            content: Text(folderMoveErrorText(job.error, to)),
            persist: false,
            action: SnackBarAction(label: 'Try again', onPressed: () => _moveFolder(from, to, resume: true)),
          ),
        );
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
      _toast(
        isNetworkError(e)
            ? 'The connection dropped. If the move had started, it finishes on the server.'
            : couldnt('move the folder', e),
      );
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
          message:
              'A newer version (v${current.version}) exists. Move “${meta.title}” to the trash anyway? '
              'It goes with the newer text, for everyone in this library.',
          confirmLabel: 'Move to trash anyway',
          danger: true,
        );
        if (!anyway) return;
        // Only an explicit "anyway" goes over the newer version (no If-Match without the engine).
        r = await send(sync != null ? current.version : null);
      }
      // Close the note's column here: its NoteGone (if any) was ours, not news.
      if (meta.id == _openId) _pane?.discard();
      if (_trail.ids.contains(meta.id)) _closeNote(meta.id);
      ref.read(settingsProvider.notifier).forgetRecent(_vault.id, meta.id);
      _refreshTree();
      if (!mounted) return;
      final api = _api;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text('Moved “${meta.title}” to the trash.'),
            // Times out, so what replay tells later (kept, renamed) shows; inside the grace
            // period a note made offline stays undoable (R11).
            persist: false,
            duration: const Duration(milliseconds: undoGraceMs - 2000),
            action: SnackBarAction(label: 'Undo', onPressed: () => _undoTrash(sync, api, meta)),
          ),
        );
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
      case NoteAction.openBeside:
        openBeside(meta.id);
      case NoteAction.history:
        _openHistory();
      case NoteAction.goToHeading:
        goToHeading();
      case NoteAction.focus:
        toggleFocus();
      case NoteAction.closeColumn:
        final i = _trail.ids.indexOf(meta.id);
        if (i >= 0) closeColumn(i);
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
    final next = [...before.where((id) => id != meta.id), if (pin) meta.id];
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
        await saveNoteZip(
          context,
          ref,
          vaultId: _vault.id,
          title: meta.title,
          body: body,
          noteFolder: parentFolder(meta.path),
        );
    }
  }

  /// Pin and publish are off while offline, and for notes made offline until they reach
  /// the server. Rename, move and trash work offline (M11a), not while the note waits on a
  /// refused or conflicting change.
  ///
  /// [column]: the menu in an active column's header (History, Go to heading; on phones
  /// Focus and Close column too).
  NoteActionsMenu _noteMenu(
    NoteMeta meta,
    List<String> pins, {
    bool column = false,
    bool tree = false,
    bool icon = false,
  }) {
    final free = !(_sync?.isBlocked(meta.id) ?? false);
    final online = _online && !isTempId(meta.id);
    return NoteActionsMenu(
      note: meta,
      canEdit: _canEdit,
      pinned: pins.contains(meta.id),
      online: online,
      canMove: free,
      canTrash: free,
      // From the tree, a note not in the trail can open beside it.
      openBeside: tree && !_trail.isEmpty && !_trail.ids.contains(meta.id),
      column: column,
      history: online,
      focusAndClose: column && _layout == TrailLayout.phone,
      icon: column || icon ? const Icon(Icons.more_horiz) : null,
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

  /// The vault's menu: prompts, members, tasks, trash, export and import. Attachments live
  /// in the tree (the folder menu uploads).
  Widget _vaultMenu(bool online, {bool rail = false}) {
    // Everything here needs the server, except Prompts.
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
      tooltip: 'Library menu',
      icon: Icon(rail ? Icons.more_horiz : Icons.more_vert),
      style: rail
          ? IconButton.styleFrom(fixedSize: const Size(44, 44), foregroundColor: NotesTokens.of(context).muted)
          : null,
      onSelected: _onVaultAction,
      itemBuilder: (_) => [
        item(_VaultAction.prompts, Icons.data_object, 'Prompts', offline: true),
        item(_VaultAction.skills, Icons.auto_awesome_outlined, 'Skills', offline: true),
        item(_VaultAction.members, Icons.group_outlined, 'Members'),
        const PopupMenuDivider(),
        item(_VaultAction.tasks, Icons.checklist, 'Tasks'),
        item(_VaultAction.trash, Icons.delete_outline, 'Trash'),
        const PopupMenuDivider(),
        item(_VaultAction.export, Icons.download_outlined, 'Export library'),
        if (_canEdit) item(_VaultAction.import, Icons.upload_outlined, 'Import zip…'),
      ],
    );
  }

  void _onVaultAction(_VaultAction a) {
    switch (a) {
      case _VaultAction.prompts:
        _openPrompts();
      case _VaultAction.skills:
        _openSkills();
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

  /// Deletes a folder with what it holds: notes and attachments go to the trash (Undo puts
  /// them back), then the folders. A note changed meanwhile, or with edits not yet sent,
  /// stays, and so does the folder holding it.
  Future<void> _deleteFolder(String path) async {
    final tree = ref.read(treeProvider(_vault.id)).value;
    final contents = folderContents(tree ?? const Tree(folders: [], notes: []), path);
    final ok = await showConfirmDialog(
      context,
      title: 'Delete folder?',
      message: folderDeleteSummary(contents),
      confirmLabel: 'Delete folder',
      danger: true,
    );
    if (!ok) return;
    final sync = _sync;
    final api = _api;
    final vaultId = _vault.id;
    await _pane?.flush();
    final FolderTrashResult r;
    try {
      r = await trashFolder(
        contents,
        trashNote: (n) async {
          final isOpen = n.id == _openId;
          final version = isOpen ? (_pane?.version ?? n.version) : n.version;
          if (!isOpen && (sync?.hasUnsentText(n.id) ?? false)) return false;
          _trashing = n.id;
          try {
            final w = sync != null ? await sync.trash(n.id, version) : await api.deleteNote(vaultId, n.id, version: version);
            if (w is Conflict) return false;
          } finally {
            if (_trashing == n.id) _trashing = null;
          }
          if (isOpen) _pane?.discard();
          if (_trail.ids.contains(n.id)) _closeNote(n.id);
          ref.read(settingsProvider.notifier).forgetRecent(vaultId, n.id);
          return true;
        },
        trashFile: (f) => api.deleteFile(vaultId, f.id),
        deleteFolder: (p) async {
          if (sync != null) {
            await sync.deleteFolder(p);
          } else {
            await api.deleteFolder(vaultId, p);
          }
        },
      );
    } catch (e) {
      _refreshTree();
      if (mounted) _toast(couldnt('delete the folder', e));
      return;
    }
    _refreshTree();
    ref.invalidate(filesProvider(vaultId));
    if (!mounted) return;
    final name = path.split('/').last;
    if (r.kept.isNotEmpty) {
      final what = r.kept.length == 1 ? '“${r.kept.first.title}”' : '${r.kept.length} notes';
      _toast('Kept $what in “$name”: changed meanwhile or not yet synced. The rest went to the trash.');
    }
    if (r.notes.isEmpty && r.files.isEmpty) {
      if (r.folderGone && r.kept.isEmpty) _toast('Deleted “$name”.');
      return;
    }
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text('Moved “$name” to the trash.'),
          action: SnackBarAction(
            label: 'Undo',
            onPressed: () async {
              try {
                await restoreFolderContents(
                  notes: r.notes,
                  files: r.files,
                  folders: contents.folders,
                  restoreNote: (n) => api.restoreNote(vaultId, n.id),
                  createFolder: (p) async {
                    if (sync != null) {
                      await sync.createFolder(p);
                    } else {
                      await api.createFolder(vaultId, p);
                    }
                  },
                  restoreFile: (f) => api.restoreFile(vaultId, f.id),
                );
              } catch (e) {
                if (mounted) _toast(couldnt('restore the folder', e));
              }
              _refreshTree();
              ref.invalidate(filesProvider(vaultId));
            },
          ),
        ),
      );
  }

  /* ── navigation ── */

  /// The feature screens are full Scaffolds with their own app bars.
  void _push(Widget Function(BuildContext context) screen) {
    Navigator.of(context).push(MaterialPageRoute<void>(builder: screen));
  }

  /// Desktop: a dialog ([side]: a side sheet) over the trail; smaller screens: a full page.
  void _present(Widget Function(BuildContext context) screen, {bool side = false}) {
    if (_layout != TrailLayout.desktop) return _push(screen);
    final t = NotesTokens.of(context);
    if (!side) {
      showDialog<void>(
        context: context,
        builder: (context) => Dialog(
          clipBehavior: Clip.antiAlias,
          insetPadding: const EdgeInsets.all(48),
          child: SizedBox(width: 680, height: 760, child: screen(context)),
        ),
      );
      return;
    }
    showGeneralDialog<void>(
      context: context,
      barrierDismissible: true,
      barrierLabel: 'Close',
      barrierColor: Colors.black.withValues(alpha: 0.24),
      transitionDuration: NotesTokens.motion(context, NotesTokens.motionOpen),
      pageBuilder: (context, _, _) => Align(
        alignment: Alignment.centerRight,
        child: Container(
          width: 520,
          margin: const EdgeInsets.all(12),
          decoration: BoxDecoration(borderRadius: BorderRadius.circular(NotesTokens.radiusSheet), boxShadow: t.shadow),
          clipBehavior: Clip.antiAlias,
          child: screen(context),
        ),
      ),
      transitionBuilder: (context, a, _, child) => SlideTransition(
        position: Tween(
          begin: const Offset(0.08, 0),
          end: Offset.zero,
        ).animate(CurvedAnimation(parent: a, curve: Curves.easeOutCubic)),
        child: FadeTransition(opacity: a, child: child),
      ),
    );
  }

  /// The prompt library: the page itself when no note is open, else a screen over the trail.
  void _openPrompts() {
    _closeDrawers();
    if (_trail.isEmpty) return;
    _present(
      (_) => PromptLibraryScreen(
        vault: _vault,
        onOpen: _open,
        onNewPrompt: _newPrompt,
        onGoToNote: _openCommands,
      ),
    );
  }

  void _newPrompt() => unawaited(_newNote(promptsFolder));

  /// The vault's skills, as a screen over whatever is open.
  void _openSkills() {
    _closeDrawers();
    _present((_) => SkillLibraryScreen(vault: _vault, onOpen: _open, onNewSkill: _newSkill));
  }

  void _newSkill() => unawaited(_createSkill());

  /// Asks for a skill's name (made a valid one) and creates `Skills/<name>/SKILL.md` from the
  /// starter text, then opens it.
  Future<void> _createSkill() async {
    String? createdId;
    await showPromptDialog(
      context,
      title: 'New skill',
      label: 'Skill name',
      hint: 'Lowercase letters, digits and hyphens, like cover-letters: Claude knows the skill by it.',
      submitLabel: 'Create skill',
      onSubmit: (raw) async {
        final name = skillName(raw);
        if (name.isEmpty) return 'Use letters or digits in the name.';
        final folders = ref.read(treeProvider(_vault.id)).value?.folders ?? const [];
        if (folders.any((f) => pathKey(f) == pathKey('$skillsFolder/$name'))) {
          return 'There is already a skill folder “$name”.';
        }
        try {
          final note = await _createNote(
            '$skillsFolder/$name/$skillFile',
            body: skillNote(name, newSkillDescription, newSkillBody),
          );
          _refreshTree();
          createdId = note.id;
          return null;
        } on PathTakenException {
          return 'There is already a skill “$name”.';
        }
      },
    );
    final id = createdId;
    if (id != null && mounted) await _open(id);
  }

  // SearchScreen pops itself, then calls onOpen.
  void _openSearch() => _present((_) => SearchScreen(vault: _vault, onOpen: _open));

  /// The command palette when the shell supplies one, else search.
  void _openCommands() {
    _closeDrawers();
    final open = widget.onOpenCommands;
    if (open != null) return open(context, this);
    _openCommandSheet();
  }

  /// An attachment tapped in the tree: the device's copy first.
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

  /// An attachment row's menu (web fileMenuItems, plus Copy embed).
  Future<void> _onFileAction(TreeFile f, FileAction a) async {
    final meta = FileMeta.fromTree(f);
    switch (a) {
      case FileAction.open:
        return _openFile(f);
      case FileAction.download:
        try {
          await openAttachment(ref, _vault.id, meta, download: true);
        } catch (e) {
          _toast(couldnt('download “${f.name}”', e));
        }
      case FileAction.share:
        try {
          await shareAttachment(ref, _vault.id, meta);
        } catch (e) {
          _toast(couldnt('share “${f.name}”', e));
        }
      case FileAction.copyEmbed:
        final embed = embedFor(f, _tree.files);
        await Clipboard.setData(ClipboardData(text: embed));
        _toast('Copied $embed');
      case FileAction.move:
        final folders = allFolders(_tree);
        if (!folders.any((d) => d.isNotEmpty && pathKey(d) != pathKey(f.folder))) {
          return _toast('There is no other folder to move “${f.name}” to.');
        }
        final to = await showFolderPicker(
          context,
          folders,
          title: 'Move “${f.name}” to',
          current: f.folder,
          root: false,
        );
        if (to != null && mounted) await _moveFileInto(f, to);
      case FileAction.trash:
        await _trashFile(f);
    }
  }

  /// Moves an attachment to the trash (restorable for 30 days); the snack bar offers Undo.
  Future<void> _trashFile(TreeFile f) async {
    final api = _api;
    final vaultId = _vault.id;
    void refresh() {
      if (!mounted) return;
      _refreshTree();
      ref.invalidate(filesProvider(vaultId));
    }

    try {
      await api.deleteFile(vaultId, f.id);
    } catch (e) {
      return _toast(couldnt('move “${f.name}” to the trash', e));
    }
    refresh();
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text('Moved “${f.name}” to the trash.'),
          action: SnackBarAction(
            label: 'Undo',
            onPressed: () async {
              try {
                final restored = await api.restoreFile(vaultId, f.id);
                if (restored.name != f.name || restored.folder != f.folder) {
                  _toast('Restored as “${restored.path}”.');
                }
              } catch (e) {
                _toast(couldnt('restore “${f.name}”', e));
              }
              refresh();
            },
          ),
        ),
      );
  }

  /// "Keep attachments offline" for [folder] ('' = the whole vault) on this device.
  Future<void> _keepOffline(String folder, bool on) async {
    final sync = _sync;
    if (sync == null) return;
    final files = ref.read(treeProvider(_vault.id)).value?.files ?? const <TreeFile>[];
    final where = folder.isEmpty ? 'this library' : folder;
    final size = formatBytes(folderSize(files, folder));
    try {
      await sync.setOfflineFolder(folder, on);
      _toast(
        on
            ? 'Attachments in $where ($size) are kept on this device.'
            : 'Attachments in $where are no longer kept on this device.',
      );
    } catch (e) {
      _toast(couldnt('change what is kept offline', e));
    }
  }

  /// The folder menu's "Upload here…": pick a file and upload it into [folder].
  Future<void> _uploadTo(String folder, {bool camera = false}) async {
    // The upload may outlive this screen; note previews still watch the files list.
    final container = ProviderScope.containerOf(context, listen: false);
    final message = await pickAndUpload(container, _vault.id, folder, camera: camera);
    if (message != null && mounted) _toast(message);
  }

  /// "Take a photo…": the camera's picture goes into [folder].
  Future<void> _photoTo(String folder) => _uploadTo(folder, camera: true);

  void _openHistory() {
    final id = _openId;
    if (id == null) return;
    final title = titleFromPath(_pane?.path ?? _notes.where((n) => n.id == id).firstOrNull?.path ?? '');
    Navigator.of(context).push(
      MaterialPageRoute<void>(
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
      ),
    );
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
      newPrompt: _newPrompt,
      newSkill: _newSkill,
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
      prompts: _openPrompts,
      skills: _openSkills,
      tasks: () => _onVaultAction(_VaultAction.tasks),
      openTrash: () => _onVaultAction(_VaultAction.trash),
      shareVault: () => _onVaultAction(_VaultAction.members),
      exportVault: () => _onVaultAction(_VaultAction.export),
      importVault: () => _onVaultAction(_VaultAction.import),
      setTheme: settings.setThemeMode,
      settings: () => openSettings(context, vault: _vault),
      toggleFocus: id == null ? null : toggleFocus,
      toggleRead: id == null ? null : toggleRead,
      openBeside: id == null ? null : _pickNoteBeside,
      closeColumn: id == null ? null : () => closeColumn(),
      goToHeading: id == null ? null : () => goToHeading(),
      showShortcuts: () => showShortcutsDialog(context, commands: buildCommands(_commandCtx()), apple: isApplePlatform),
    );
  }

  /// "Open link beside…": pick a note; it opens as a new column after the trail.
  Future<void> _pickNoteBeside() {
    final ctx = _commandCtx();
    return showCommandSheet(
      context,
      notes: _notes,
      recent: ref.read(settingsProvider).recentIn(_vault.id),
      commands: const [],
      ctx: ctx,
      onOpen: openBeside,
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
        onPalette: _openCommands,
        enabled: isDesktopPlatform,
        child: child,
      );

  /// Link previews read the local copy first (offline too), then the server.
  Future<String> _peekExcerpt(String raw) async {
    final hit = resolveNoteLink(raw, _notes, _pathOfColumn(_trail.active));
    return hit == null ? '' : peekExcerpt(_readNote(hit.id));
  }

  /* ── layout ── */

  /// The folder panel: vault name, new note, pins and recent, the tree (M12 drag and drop,
  /// row menus) and tags. [newNoteButton]: phones show the floating button instead.
  Widget _sidebar(bool online, {bool newNoteButton = true, bool showName = true, List<Widget> top = const []}) {
    final treeAsync = ref.watch(treeProvider(_vault.id));
    final pins = ref.pins(_vault);
    final recentIds = ref.watch(settingsProvider.select((s) => s.recentIn(_vault.id)));
    final menuButtons = ref.watch(rowMenuButtonsProvider);
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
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
          onFileAction: _onFileAction,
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
          onUploadTo: _uploadTo,
          // The camera only on phones and tablets (no camera intent on desktop).
          onTakePhoto: isDesktopPlatform ? null : _photoTo,
          // No dragging under a tag filter: the tree shows only part of each folder.
          onDrop: tag == null ? _onDrop : null,
          onDownloadFolder: (folder) => exportFolder(context, _vault, folder),
          online: online,
          menuButtons: menuButtons,
          noteMenu: (n) => _noteMenu(n, pins, tree: true),
          onNoteMenuAt: (n, at) => _noteMenu(n, pins, tree: true).showAt(context, at),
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
      AsyncError() => EmptyState(
        icon: Icons.cloud_off,
        title: 'Couldn’t load the notes',
        message: 'Check the connection, then try again.',
        action: FilledButton.tonal(onPressed: _refreshTree, child: const Text('Try again')),
      ),
      _ => const TreeSkeleton(),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ...top,
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 4, 0),
          child: Row(
            children: [
              Expanded(
                child: showName
                    ? Text(
                        _vault.name,
                        style: display(theme.textTheme.titleLarge, size: 20, weight: 700).copyWith(color: t.ink),
                        overflow: TextOverflow.ellipsis,
                      )
                    // Phones: the app bar names the vault already.
                    : Text('Notes and folders', style: theme.textTheme.labelLarge?.copyWith(color: t.muted)),
              ),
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
            ],
          ),
        ),
        if (_canEdit && newNoteButton)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 8, 6),
            child: Row(
              children: [
                Expanded(
                  child: FilledButton.icon(
                    key: const Key('new-prompt'),
                    style: FilledButton.styleFrom(alignment: Alignment.centerLeft),
                    onPressed: _newPrompt,
                    icon: const Icon(Icons.data_object),
                    label: const Text('New prompt'),
                  ),
                ),
                IconButton(
                  key: const Key('new-note'),
                  tooltip: 'New note',
                  onPressed: () => _newNote(''),
                  icon: const Icon(Icons.edit_note),
                ),
              ],
            ),
          )
        else
          const SizedBox(height: 6),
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
        Expanded(
          child: RefreshIndicator(onRefresh: _pullToRefresh, child: tree),
        ),
        if (ref.watch(tagsProvider(_vault.id)).value?.isEmpty != true) ...[
          const Divider(height: 1),
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 180),
            child: TagsPanel(vault: _vault, onTag: (t) => setState(() => _tag = t)),
          ),
        ],
      ],
    );
  }

  /// No column open: the vault's home, its prompt library. [newButton]: false on phones,
  /// where the floating button is New prompt.
  Widget _emptyColumns({bool newButton = true}) => KeyedSubtree(
    key: const Key('trail-empty'),
    child: PromptLibrary(
      vault: _vault,
      onOpen: _open,
      onNewPrompt: _newPrompt,
      onGoToNote: _openCommands,
      newButton: newButton,
    ),
  );

  /// Column [i] of [trail]: the editor when it is the active one, else the note read-only.
  Widget _column(Trail trail, int i, {required bool compact, required bool online}) {
    final id = trail.ids[i];
    final active = i == trail.active;
    final meta = _metaOf(id);
    final pins = ref.pins(_vault);
    final reads = ref.watch(readModeProvider);
    final footer = LinkedFrom(
      key: ValueKey('linked:$id'),
      vault: _vault,
      noteId: id,
      onOpen: (target) => _go((t) => trailFollow(t, i, target)),
    );
    final close = IconButton(
      key: ValueKey('close-column:${i + 1}'),
      tooltip: 'Close column',
      icon: const Icon(Icons.close, size: 20),
      onPressed: () => closeColumn(i),
    );
    if (active) {
      return ColumnFrame(
        key: ValueKey('column:$id'),
        active: true,
        flat: compact,
        child: NotePane(
          key: _paneKey,
          vault: _vault,
          noteId: id,
          columnNumber: compact ? null : i + 1,
          compact: compact,
          guardPop: !compact,
          initialPreview: reads.contains(id),
          onPreviewChanged: (on) => ref.read(readModeProvider.notifier).set(id, on),
          isResolved: (raw) => _isResolvedFrom(i, raw),
          onWikilink: _openTarget,
          peek: _peekExcerpt,
          onMeta: _onMeta,
          onLinksChanged: _onLinksChanged,
          onMissing: _onMissing,
          onStaleTask: () => _toast('That task moved while you were editing. Try again.'),
          onRemapped: _onRemapped,
          footer: footer,
          headerActions: [
            if (meta?.publicToken != null) const Padding(padding: EdgeInsets.all(8), child: PublishedBadge()),
            if (!compact)
              IconButton(
                key: const Key('toggle-focus'),
                tooltip: _focus ? 'Leave focus' : 'Focus',
                isSelected: _focus,
                icon: const Icon(Icons.center_focus_weak),
                selectedIcon: const Icon(Icons.close_fullscreen),
                onPressed: toggleFocus,
              ),
            if (meta != null)
              KeyedSubtree(key: const Key('open-note-menu'), child: _noteMenu(meta, pins, column: true)),
            if (!compact && !_focus) close,
          ],
        ),
      );
    }
    return ColumnFrame(
      key: ValueKey('column:$id'),
      active: false,
      flat: compact,
      onActivate: () => _tapColumn(i),
      child: ReadColumn(
        vault: _vault,
        number: i + 1,
        noteId: id,
        path: meta?.path,
        compact: compact,
        load: (id) async {
          try {
            return await _readNote(id);
          } on NotFoundException {
            WidgetsBinding.instance.addPostFrameCallback((_) => _onColumnGone(id));
            rethrow;
          }
        },
        isResolved: (raw) => _isResolvedFrom(i, raw),
        onWikilink: (raw) => _followLink(i, raw),
        onActivate: () => _activate(i),
        footer: footer,
        headerActions: [
          IconButton(
            key: ValueKey('activate-column:${i + 1}'),
            tooltip: 'Edit here',
            icon: const Icon(Icons.edit_outlined, size: 20),
            onPressed: () => _activate(i),
          ),
          if (meta != null) _noteMenu(meta, pins, icon: true),
          close,
        ],
      ),
    );
  }

  /// Spines and open columns, left to right in trail order.
  Widget _columns(Trail trail, TrailLayout layout, double width, bool online) {
    if (trail.isEmpty) return _emptyColumns();
    if (_focus) {
      return Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: NotesTokens.focusMeasure),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 16),
            child: _column(trail, trail.active, compact: false, online: online),
          ),
        ),
      );
    }
    final open = trailOpen(trail, layout);
    final first = open.first;
    final last = open.last;
    const gap = NotesTokens.space2;
    // Spines nearest the open window first; what doesn't fit folds into a "+N" spine.
    final room = math.max(0, ((width - open.length * _minColumnWidth) / (NotesTokens.spineWidth + gap)).floor());
    final before = [for (var i = first - 1; i >= 0; i--) i];
    final after = [for (var i = last + 1; i < trail.ids.length; i++) i];
    final shownBefore = <int>[];
    final shownAfter = <int>[];
    var left = room;
    var b = 0, a = 0;
    while (left > 0 && (b < before.length || a < after.length)) {
      if (b < before.length) {
        shownBefore.add(before[b++]);
        left--;
      }
      if (left > 0 && a < after.length) {
        shownAfter.add(after[a++]);
        left--;
      }
    }
    final hiddenBefore = before.length - shownBefore.length;
    final hiddenAfter = after.length - shownAfter.length;
    Widget spine(int i) => Padding(
      padding: const EdgeInsets.symmetric(horizontal: gap / 2),
      child: TrailSpine(number: i + 1, title: _titleOf(trail.ids[i]), onTap: () => _activate(i)),
    );
    Widget more(int count, int target) => Padding(
      padding: const EdgeInsets.symmetric(horizontal: gap / 2),
      child: TrailSpine(number: target + 1, title: '$count more', onTap: () => _activate(target)),
    );
    return Padding(
      padding: const EdgeInsets.all(NotesTokens.space3 - gap / 2),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (hiddenBefore > 0) more(hiddenBefore, before.last),
          for (final i in shownBefore.reversed) spine(i),
          for (final i in open)
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: gap / 2),
                child: _column(trail, i, compact: false, online: online),
              ),
            ),
          for (final i in shownAfter) spine(i),
          if (hiddenAfter > 0) more(hiddenAfter, after.last),
        ],
      ),
    );
  }

  String _titleOf(String id) {
    if (id == _openId) {
      final p = _pane?.path;
      if (p != null) return titleFromPath(p);
    }
    return _metaOf(id)?.title ?? 'Note';
  }

  Map<ShortcutActivator, VoidCallback> _shortcuts() {
    SingleActivator ctrl(LogicalKeyboardKey k) => SingleActivator(k, control: true);
    SingleActivator cmd(LogicalKeyboardKey k) => SingleActivator(k, meta: true);
    return {
      for (final mod in [ctrl, cmd]) ...{
        mod(LogicalKeyboardKey.period): toggleFocus,
        mod(LogicalKeyboardKey.keyE): toggleRead,
        mod(LogicalKeyboardKey.keyW): () => closeColumn(),
        mod(LogicalKeyboardKey.keyK): _openCommands,
      },
      if (_focus) const SingleActivator(LogicalKeyboardKey.escape): toggleFocus,
    };
  }

  @override
  Widget build(BuildContext context) {
    // Keep the (auto-disposed) tree alive while the workspace is open, even when the folder
    // panel isn't built: wikilink resolution reads it.
    ref.watch(treeProvider(_vault.id));
    final trail = ref.watch(trailProvider(_vault.id));
    final sync = ref.watch(syncStatusProvider(_vault.id)).value;
    final online = sync?.online ?? true;
    final size = MediaQuery.sizeOf(context);
    final layout = trailLayout(size.width);
    _layout = layout;
    // Changes from offline still waiting in the other vaults (replayed in the background).
    final elsewhere = (ref.watch(pendingByVaultProvider).value ?? const {}).entries
        .where((e) => e.key != _vault.id)
        .fold<int>(0, (a, e) => a + e.value);
    final said = sync == null ? null : describeSync(sync, elsewhere: elsewhere);
    // Refused folder changes are discarded from the chip (M11a).
    final folderFix = (_sync?.failedFolders().isNotEmpty ?? false) ? _showFailedFolders : null;
    final banner = sync != null && said != null && !_focus
        ? SyncStatusChip(status: sync, elsewhere: elsewhere, banner: true, onTap: folderFix)
        : null;
    final body = layout == TrailLayout.phone
        ? _phone(trail, online, banner)
        : _wide(
            trail,
            layout,
            size.width,
            online,
            banner,
            sync == null || said == null ? null : SyncDot(status: sync, label: said.$2, tip: said.$3, onTap: folderFix),
          );
    return CallbackShortcuts(
      bindings: _shortcuts(),
      child: Focus(autofocus: true, child: body),
    );
  }

  Widget _wide(Trail trail, TrailLayout layout, double width, bool online, Widget? banner, Widget? dot) {
    final t = NotesTokens.of(context);
    final desktop = layout == TrailLayout.desktop;
    final foldersOpen = ref.watch(settingsProvider.select((s) => s.foldersOpen));
    // Desktop: the panel pushes the columns. Tablet: inline while nothing is open, else over
    // the column with a scrim.
    final inline = !_focus && (desktop ? foldersOpen : trail.isEmpty);
    final overlay = !_focus && !desktop && !trail.isEmpty && _overlay;
    final navigator = Navigator.of(context);
    var columnsWidth = width - NotesTokens.railWidth - (inline ? NotesTokens.folderPanelWidth : 0);
    if (_focus) columnsWidth = width;
    final panel = SizedBox(
      key: const Key('folder-panel'),
      width: NotesTokens.folderPanelWidth,
      child: Material(
        color: t.pane,
        shape: Border(right: BorderSide(color: t.rule)),
        child: _sidebar(online),
      ),
    );
    return _withCommands(Scaffold(
      key: _scaffoldKey,
      backgroundColor: t.bg,
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!_focus)
            TrailRail(
              foldersOpen: desktop ? foldersOpen : (trail.isEmpty || _overlay),
              onToggleFolders: () {
                if (desktop) {
                  ref.read(settingsProvider.notifier).setFoldersOpen(!foldersOpen);
                } else if (!trail.isEmpty) {
                  setState(() => _overlay = !_overlay);
                }
              },
              onSearch: _openCommands,
              onPrompts: _openPrompts,
              promptsShown: trail.isEmpty,
              onDaily: _canEdit ? _openDaily : null,
              onTasks: online
                  ? () => _push((_) => TasksScreen(vault: _vault, onOpen: _open, onToggle: _toggleTask))
                  : null,
              onTrash: online ? () => _push((_) => TrashScreen(vault: _vault)) : null,
              offlineHint: onlineOnlyHint,
              onBack: navigator.canPop() ? () => navigator.maybePop() : null,
              onSwitchVault: widget.onSwitchVault == null
                  ? null
                  : () async {
                      if (await _confirmLeaveNote() && mounted) widget.onSwitchVault?.call();
                    },
              vaultMenu: _vaultMenu(online, rail: true),
              syncDot: dot,
              trailing: widget.trailingActions,
            ),
          if (inline) panel,
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: SafeArea(
                    left: false,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        ?banner,
                        Expanded(child: _columns(trail, layout, columnsWidth, online)),
                      ],
                    ),
                  ),
                ),
                if (overlay) ...[
                  Positioned.fill(
                    child: Semantics(
                      label: 'Close folders',
                      button: true,
                      child: GestureDetector(
                        key: const Key('folder-scrim'),
                        onTap: () => setState(() => _overlay = false),
                        child: ColoredBox(color: Colors.black.withValues(alpha: 0.28)),
                      ),
                    ),
                  ),
                  Positioned(
                    left: 0,
                    top: 0,
                    bottom: 0,
                    child: DecoratedBox(
                      decoration: BoxDecoration(boxShadow: t.shadow),
                      child: panel,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    ));
  }

  Widget _phone(Trail trail, bool online, Widget? banner) {
    final t = NotesTokens.of(context);
    final empty = trail.isEmpty;
    final daily = _canEdit
        ? IconButton(tooltip: 'Today’s note', icon: const Icon(Icons.today), onPressed: _openDaily)
        : null;
    return PopScope<Object?>(
      // Back walks the trail: the previous column, then the prompt library, then out.
      canPop: empty,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_back());
      },
      child: Scaffold(
        key: _scaffoldKey,
        backgroundColor: t.pane,
        appBar: empty || _focus
            ? (empty
                  ? AppBar(
                      titleSpacing: 16,
                      title: Text(_vault.name),
                      actions: [
                        IconButton(tooltip: 'Search', icon: const Icon(Icons.search), onPressed: _openCommands),
                        ?daily,
                        _vaultMenu(online),
                        ...widget.trailingActions,
                      ],
                    )
                  : null)
            : null,
        drawer: Drawer(
                child: SafeArea(
                  child: _sidebar(
                    online,
                    top: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(8, 4, 4, 0),
                        child: Row(children: [const Spacer(), ?daily, _vaultMenu(online), ...widget.trailingActions]),
                      ),
                    ],
                  ),
                ),
              ),
        body: SafeArea(
          bottom: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (!empty && !_focus)
                TrailStrip(
                  titles: [for (final id in trail.ids) _titleOf(id)],
                  active: trail.active,
                  onSelect: _activate,
                  onMenu: () => _scaffoldKey.currentState?.openDrawer(),
                  onSearch: _openCommands,
                  onBack: () => unawaited(_back()),
                ),
              ?banner,
              Expanded(
                child: empty
                    ? _emptyColumns(newButton: false)
                    : _column(trail, trail.active, compact: true, online: online),
              ),
            ],
          ),
        ),
        floatingActionButton: empty && _canEdit
            ? FloatingActionButton.extended(
                key: const Key('new-prompt-fab'),
                onPressed: _newPrompt,
                icon: const Icon(Icons.add),
                label: const Text('New prompt'),
              )
            : null,
      ),
    );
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
            '$elsewhere waiting in other libraries',
            'Changes made offline in other libraries are sent in the background.',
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
      return tappable(
        Tooltip(
          message: tip,
          child: Container(
            key: const Key('sync-status'),
            height: 28,
            color: scheme.surfaceContainerHighest,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              children: [
                Icon(icon, size: 16, color: color),
                const SizedBox(width: 8),
                Expanded(child: Text(label, overflow: TextOverflow.ellipsis)),
              ],
            ),
          ),
        ),
      );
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
