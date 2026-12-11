// The editor for one note: header, edit/preview, autosave and its conflict handling.
// Port of web/src/workspace/NotePane.tsx. One NotePane per open note: the workspace keys it
// by note id, so switching notes disposes this state, which flushes pending text. Every way
// of leaving the note (another note, back, All vaults, closing the app) first runs
// [NotePaneState.confirmLeave] or the exit check, so unsaved text is never dropped silently.
import '../core/prompts.dart';
import 'prompt_panel.dart';
import 'dart:async';
import 'dart:ui' show AppExitResponse;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData, SystemNavigator;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../core/links.dart';
import '../core/notetext.dart';
import '../core/paths.dart';
import '../offline/outbox.dart';
import '../offline/sync_engine.dart';
import '../providers.dart';
import '../theme/app_theme.dart';
import 'autosave.dart';
import 'conflict_dialog.dart';
import 'conflict_policy.dart';
import 'dialogs.dart';
import 'note_actions.dart' show blockedHint;
import 'note_preview.dart';
import 'skeleton.dart';
import 'trail/trail_columns.dart';

/// How long leaving a note (or closing the app) waits for pending text to reach the server
/// before asking.
const leaveFlushTimeout = Duration(seconds: 10);

class NotePane extends ConsumerStatefulWidget {
  const NotePane({
    super.key,
    required this.vault,
    required this.noteId,
    required this.isResolved,
    required this.onWikilink,
    this.onMeta,
    this.onLinksChanged,
    this.onMissing,
    this.headerActions = const [],
    this.onStaleTask,
    this.onRemapped,
    this.columnNumber,
    this.compact = false,
    this.footer,
    this.initialPreview = false,
    this.onPreviewChanged,
    this.guardPop = true,
    this.peek,
  });

  /// M13: the trail column this pane is in (1-based), shown in its header.
  final int? columnNumber;

  /// Phones: a smaller title.
  final bool compact;

  /// Under the body ("Linked from N notes").
  final Widget? footer;

  /// Start in read mode (rendered, read-only); [onPreviewChanged] reports switches.
  final bool initialPreview;
  final void Function(bool preview)? onPreviewChanged;

  /// False when the workspace handles back itself (phones: back goes to the previous
  /// column through [NotePaneState.confirmLeave]).
  final bool guardPop;

  final VaultSummary vault;
  final String noteId;
  final bool Function(String raw) isResolved;
  final void Function(String raw) onWikilink;

  /// A save, rename or restore produced new metadata.
  final void Function(NoteMeta meta)? onMeta;

  /// A save changed which notes this one links to (backlinks elsewhere are stale).
  final VoidCallback? onLinksChanged;

  /// The note does not exist (any more).
  final VoidCallback? onMissing;

  /// Shown at the end of the header (published badge, the note's actions menu).
  final List<Widget> headerActions;

  /// A preview checkbox no longer matched its line (the text moved under it).
  final VoidCallback? onStaleTask;

  /// M10: the note, created offline under [oldId], now has its server id (`note.id`).
  final void Function(String oldId, Note note)? onRemapped;

  /// M13: the start of the note a raw wikilink points at, for link previews.
  final Future<String> Function(String raw)? peek;

  @override
  ConsumerState<NotePane> createState() => NotePaneState();
}

class NotePaneState extends ConsumerState<NotePane> {
  final _text = TextEditingController();
  late final AppLifecycleListener _lifecycle;
  late final NotesApi _api;

  /// M10: the vault's sync engine (null = online only). Reads and saves go through it.
  VaultSync? _sync;
  StreamSubscription<SyncEvent>? _events;

  /// The note's id: a temp id until an offline create reaches the server.
  late String _noteId = widget.noteId;

  Note? _note;
  Object? _loadError;
  Autosaver? _saver;
  AutosaveState? _save;
  String _path = '';
  bool _preview = false;

  /// Link targets of the text the server last confirmed (see [_linkTargets]).
  String _savedLinks = '';

  /// The conflict note already routed to the policy/dialog (identity), so it is asked once.
  Note? _handledConflict;

  bool get readOnly => widget.vault.role == Role.viewer;

  /// The open note's path, once loaded.
  String? get path => _note == null ? null : _path;

  /// The last version the server confirmed for this note.
  int? get version => _saver?.state.version ?? _note?.version;

  @override
  void initState() {
    super.initState();
    _api = ref.read(apiProvider);
    _sync = ref.read(vaultSyncProvider(widget.vault.id));
    _events = _sync?.events.listen(_onSyncEvent);
    _preview = readOnly || widget.initialPreview;
    _lifecycle = AppLifecycleListener(
      onInactive: _flushQuietly,
      onHide: _flushQuietly,
      onPause: _flushQuietly,
      onExitRequested: _onExitRequested,
    );
    _load();
  }

  /// Set in [dispose]: the final flush must not call setState on this state.
  bool _disposing = false;

  @override
  void dispose() {
    _disposing = true;
    _events?.cancel();
    _lifecycle.dispose();
    final saver = _saver;
    _saver = null;
    // Leaving the note: save what's pending, then stop.
    if (saver != null) unawaited(saver.flush().whenComplete(saver.dispose));
    _text.dispose();
    _editorFocus.dispose();
    super.dispose();
  }

  void _flushQuietly() => unawaited(flush());

  /// Text the server hasn't confirmed: pending, saving, failed or in conflict.
  bool get hasUnsavedChanges {
    final s = _saver?.state.status;
    return s != null && s != AutosaveStatus.saved;
  }

  Future<void> _flushBounded() => flush().timeout(leaveFlushTimeout, onTimeout: () {});

  Future<bool>? _leaving;

  /// Before leaving this note (another note, back, All vaults): save what's pending and, if
  /// text would still be lost (failed save, conflict), ask. True when it is fine to leave.
  /// Concurrent calls share one check.
  Future<bool> confirmLeave() => _leaving ??= _confirmLeave().whenComplete(() => _leaving = null);

  Future<bool> _confirmLeave() async {
    await _flushBounded();
    if (!mounted || !hasUnsavedChanges) return true;
    final title = titleFromPath(_path);
    return showConfirmDialog(
      context,
      title: 'Discard unsaved changes to $title?',
      message:
          'Your latest changes to “$title” haven’t reached the server. '
          'Stay to try again or resolve them, or discard them and leave.',
      confirmLabel: 'Discard',
      cancelLabel: 'Stay',
      danger: true,
    );
  }

  /// Back / route pop while text is unsaved: check first, then pop for real.
  Future<void> _onPopBlocked(bool didPop, Object? _) async {
    if (!widget.guardPop) return;
    if (didPop || !await confirmLeave() || !mounted) return;
    final nav = Navigator.of(context);
    if (nav.canPop()) {
      nav.pop();
    } else {
      await SystemNavigator.pop();
    }
  }

  /// The desktop window is closing: save what's pending (bounded), and ask before quitting
  /// if text would still be lost.
  Future<AppExitResponse> _onExitRequested() async {
    await _flushBounded();
    if (!mounted || !hasUnsavedChanges) return AppExitResponse.exit;
    final quit = await showConfirmDialog(
      context,
      title: 'Unsaved changes — quit anyway?',
      message: 'Changes to “${titleFromPath(_path)}” haven’t reached the server and will be lost.',
      confirmLabel: 'Quit',
      danger: true,
    );
    return quit ? AppExitResponse.exit : AppExitResponse.cancel;
  }

  Future<void> _load() async {
    setState(() => _loadError = null);
    try {
      final sync = _sync;
      final note = sync != null ? await sync.readNote(_noteId) : await _api.getNote(widget.vault.id, _noteId);
      if (!mounted) return;
      _start(note);
      // Text saved offline that met a newer version on replay: the conflict flow decides.
      final waiting = sync?.conflictFor(_noteId);
      if (waiting != null) {
        _text.text = waiting.local;
        _saver?.recover(waiting.local, waiting.server);
      }
    } catch (e) {
      if (!mounted) return;
      if (e is NotFoundException) widget.onMissing?.call();
      setState(() => _loadError = e);
    }
  }

  /// Load [note] as the baseline. With [forceSave], its body is saved straight away.
  void _start(Note note, {bool forceSave = false}) {
    _saver?.dispose();
    final vaultId = widget.vault.id;
    final api = _api;
    final sync = _sync;
    final saver = readOnly
        ? null
        : Autosaver(
            body: note.body,
            version: note.version,
            save: (body, version) async {
              // Through the sync engine, the text waits in the outbox while offline.
              final r = sync != null
                  ? await sync.save(_noteId, version, body)
                  : await api.saveNote(vaultId, _noteId, version, body);
              if (r is Saved) {
                widget.onMeta?.call(r.meta);
                final links = _linkTargets(body);
                if (links != _savedLinks) {
                  _savedLinks = links;
                  widget.onLinksChanged?.call();
                }
              }
              return r;
            },
            onChange: _onSaveState,
          );
    _savedLinks = _linkTargets(note.body);
    setState(() {
      _note = note;
      _path = note.path;
      _saver = saver;
      _save = saver?.state;
      _handledConflict = null;
      _text.text = note.body;
    });
    if (forceSave) unawaited(saver?.keepMine(note.version));
  }

  void _onSaveState(AutosaveState s) {
    if (!mounted || _disposing) return;
    setState(() => _save = s);
    final server = s.conflict;
    if (s.status == AutosaveStatus.conflict && server != null && !identical(server, _handledConflict)) {
      _handledConflict = server;
      // Decide after this frame: the dialog needs a settled tree to open over.
      WidgetsBinding.instance.addPostFrameCallback((_) => _handleConflict(server));
    }
  }

  Future<void> _handleConflict(Note server) async {
    final saver = _saver;
    if (!mounted || saver == null || saver.state.status != AutosaveStatus.conflict) return;
    if (saver.text == server.body) {
      saver.adoptServer(server.version, server.body);
      unawaited(_sync?.dropConflict(_noteId));
      return;
    }
    switch (resolveConflict(saver.text, server)) {
      case KeepMineChoice():
        await saver.keepMine(server.version);
      case TakeTheirsChoice():
        _takeTheirs(server);
      case MergeChoice(:final body):
        _start(server.withBody(body), forceSave: true);
      case AskChoice():
        await openConflictDialog();
    }
  }

  /// Show the conflict dialog for the open conflict (also reachable from the status chip).
  Future<void> openConflictDialog() async {
    final saver = _saver;
    final server = saver?.state.conflict;
    if (saver == null || server == null) return;
    final action = await showConflictDialog(context, local: saver.text, server: server);
    if (!mounted || !identical(_saver, saver)) return;
    switch (action) {
      case ConflictAction.keepMine:
        await saver.keepMine(server.version);
      case ConflictAction.takeTheirs:
        _takeTheirs(server);
      case null:
        break; // stays in conflict; the status chip reopens the dialog
    }
  }

  /// Drop the local text for the server's; a waiting offline conflict goes with it.
  void _takeTheirs(Note server) {
    _start(server);
    unawaited(_sync?.dropConflict(_noteId));
  }

  /// M10: what the sync engine reports about this note.
  void _onSyncEvent(SyncEvent e) {
    if (!mounted || _disposing || _discarded) return;
    final saver = _saver;
    switch (e) {
      case NoteRemapped(:final oldId, :final note) when oldId == _noteId:
        _noteId = note.id;
        if (saver != null && note.version > saver.state.version) saver.setVersion(note.version, note.body);
        setState(() {
          _path = note.path;
          _note = note;
        });
        widget.onRemapped?.call(oldId, note);
      case NoteSaved(:final noteId, :final meta, :final body) when noteId == _noteId:
        if (saver != null && meta.version > saver.state.version) saver.setVersion(meta.version, body);
        if (meta.path.isNotEmpty && meta.path != _path) setState(() => _path = meta.path);
        widget.onMeta?.call(meta);
      case NoteConflict(:final noteId, :final server) when noteId == _noteId:
        // The editor's text is at least as new as the waiting entry's.
        if (saver != null && saver.state.status != AutosaveStatus.conflict) saver.recover(saver.text, server);
      case NoteChanged(:final note) when note.id == _noteId:
        // Another device saved: show it in place, unless that would replace local text.
        final current = saver?.state.version ?? _note?.version ?? 0;
        if (note.version > current && !hasUnsavedChanges && !(_sync?.hasPending(_noteId) ?? false)) {
          _start(note);
        }
      case NoteGone(:final noteId) when noteId == _noteId:
        if (!hasUnsavedChanges) widget.onMissing?.call();
      case NoteMoved(:final noteId, :final path) when noteId == _noteId:
        if (path != _path) setState(() => _path = path);
      case NoteKept(:final note) when note.id == _noteId:
        // A delete that met a newer version took its waiting record (and any conflict on
        // it) along: show the kept note unless text here still waits to be sent.
        final waiting = _sync?.hasPending(_noteId) ?? false;
        final inConflict = saver?.state.status == AutosaveStatus.conflict;
        if (!waiting && (inConflict || !hasUnsavedChanges)) _start(note);
      default:
        break;
    }
  }

  /// Save pending text now (note switch, app pause, before structural changes).
  Future<void> flush() => _saver?.flush() ?? Future.value();

  /// Set by [discard]: the note is being closed, its sync events no longer apply.
  bool _discarded = false;

  /// Stop autosaving (the note was deleted).
  void discard() {
    _discarded = true;
    _saver?.dispose();
    _saver = null;
  }

  /// The text being edited (saved or not), once loaded.
  String? get text => _saver?.text ?? _note?.body;

  /// Tick or untick the task on 1-based [line] through the autosaver, so it merges with any
  /// local edits and is saved straight away. With [wantDone], a task already in that state
  /// is left alone. False when that line no longer holds the task [taskText].
  bool toggleTask(int line, String taskText, {bool? wantDone}) {
    final saver = _saver;
    if (saver == null || _disposing) return false;
    final r = toggleTaskLine(saver.text, line, expectedText: taskText);
    if (r == null) return false;
    if (wantDone != null && r.done != wantDone) return true;
    _text.text = r.body;
    saver.edit(r.body);
    unawaited(saver.flush());
    if (mounted) setState(() {});
    return true;
  }

  void _onPreviewToggle(int line, String taskText, bool shownDone) {
    // The box may have been drawn from older text than the autosaver now holds.
    if (!toggleTask(line, taskText, wantDone: !shownDone)) widget.onStaleTask?.call();
  }

  /// M12: the note's folder was moved or renamed on the server; show it at [path] (its
  /// new version arrives with the next sync).
  void followPath(String path) {
    if (mounted && _note != null && path != _path) setState(() => _path = path);
  }

  /// Rename or move this note. Returns an error message to show, or null on success.
  Future<String?> moveTo(String newPath) async {
    final saver = _saver;
    if (saver == null) return _note == null ? 'The note is still loading.' : 'This library is read-only for you.';
    await saver.flush();
    if (saver.state.status == AutosaveStatus.conflict) return 'Resolve the save conflict first.';
    final body = saver.text;
    final sync = _sync;
    try {
      // Through the sync engine: offline the move is queued and shown at once (M11a).
      final r = sync != null
          ? await sync.move(_noteId, saver.state.version, newPath)
          : await _api.saveNote(widget.vault.id, _noteId, saver.state.version, body, path: newPath);
      switch (r) {
        case Saved(:final meta):
          saver.setVersion(meta.version, body);
          if (mounted) setState(() => _path = meta.path);
          widget.onMeta?.call(meta);
          return null;
        case Conflict():
          return 'This note was changed on another device. Reopen it, then try again.';
        case Deleted():
          return 'This note no longer exists.';
      }
    } on PathTakenException {
      return 'That name is taken: there is already a note at “${titleFromPath(newPath)}”.';
    } on InvalidPathException {
      return 'That isn’t a valid name.';
    } on NotFoundException {
      return 'This note no longer exists.';
    } on StateError {
      return blockedHint;
    }
  }

  /// Restore an older [restoreVersion]. Returns an error message to show, or null.
  Future<String?> restore(int restoreVersion) async {
    final saver = _saver;
    if (saver == null) return 'This library is read-only for you.';
    await saver.flush();
    if (saver.state.status == AutosaveStatus.conflict) return 'Resolve the save conflict first.';
    final r = await _api.restore(widget.vault.id, _noteId, saver.state.version, restoreVersion);
    switch (r) {
      case Saved(:final meta):
        widget.onMeta?.call(meta);
        final fresh = await _api.getNote(widget.vault.id, _noteId);
        if (mounted) _start(fresh);
        return null;
      case Conflict(:final current):
        return 'This note changed meanwhile (now version ${current.version}). '
            'Check the latest text, then restore again.';
      case Deleted():
        return 'This note no longer exists.';
    }
  }

  /// Read mode on or off (the header's Read button, Ctrl/Cmd-E). Viewers always read.
  bool get preview => _preview || readOnly;

  void togglePreview() {
    if (readOnly || !mounted) return;
    setState(() => _preview = !_preview);
    widget.onPreviewChanged?.call(_preview);
  }

  /// The headings of the note as written: (level, text, character offset).
  List<({int level, String text, int offset})> headings() {
    final body = text ?? '';
    final out = <({int level, String text, int offset})>[];
    var offset = 0;
    var fenced = false;
    for (final line in body.split('\n')) {
      final trimmed = line.trimLeft();
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) fenced = !fenced;
      final m = fenced ? null : _heading.firstMatch(line);
      if (m != null) out.add((level: m[1]!.length, text: m[2]!.trim(), offset: offset));
      offset += line.length + 1;
    }
    return out;
  }

  final _editorFocus = FocusNode();

  /// Put the cursor on the heading at [offset] (editing; read mode is left) and show it.
  void goToOffset(int offset) {
    if (!mounted || _note == null) return;
    if (_preview && !readOnly) {
      setState(() => _preview = false);
      widget.onPreviewChanged?.call(false);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final at = offset.clamp(0, _text.text.length);
      _text.selection = TextSelection.collapsed(offset: at);
      _editorFocus.requestFocus();
    });
  }

  @override
  Widget build(BuildContext context) => PopScope<Object?>(
    // Saved text leaves freely; anything else goes through confirmLeave first.
    canPop: !widget.guardPop || !hasUnsavedChanges,
    onPopInvokedWithResult: _onPopBlocked,
    child: _body(context),
  );

  /// Saved on this device, not yet on the server (M10 outbox).
  bool get _waiting => _sync?.hasPending(_noteId) ?? false;

  /// M10: offline text of this note the server refused for good (400/403/413...).
  ({SyncFailure failure, String body, bool isCreate})? get _failure => _sync?.failureFor(_noteId);

  Future<void> _copyFailed(String body) async {
    await Clipboard.setData(ClipboardData(text: body));
    if (mounted) ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('Copied')));
  }

  /// Drop the refused text and show the server's copy again (a refused new note is gone).
  Future<void> _discardFailed(bool isCreate) async {
    final sync = _sync;
    if (sync == null) return;
    await sync.discardFailed(_noteId);
    if (!mounted) return;
    if (isCreate) {
      widget.onMissing?.call();
    } else {
      await _load();
    }
  }

  Widget _body(BuildContext context) {
    // Rebuild when the outbox changes, for the "Waiting to sync" label.
    ref.watch(syncStatusProvider(widget.vault.id));
    final note = _note;
    final failure = _failure;
    if (note == null) {
      final err = _loadError;
      if (err == null) return const NoteSkeleton();
      return EmptyState(
        icon: err is NotFoundException ? Icons.search_off : Icons.cloud_off,
        title: err is NotFoundException ? 'This note no longer exists' : 'Couldn’t open this note',
        message: err is NotFoundException ? null : 'Check the connection, then try again.',
        action: err is NotFoundException ? null : FilledButton.tonal(onPressed: _load, child: const Text('Try again')),
      );
    }
    final reading = _preview || readOnly;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ColumnHeader(
          number: widget.columnNumber,
          active: true,
          path: _path,
          trailing: [
            SaveStatusChip(
              state: _save,
              readOnly: readOnly,
              waiting: _waiting && failure == null,
              failed: failure != null,
              onRetry: () => unawaited(_saver?.retry()),
              onResolve: openConflictDialog,
            ),
            if (!readOnly)
              IconButton(
                key: const Key('toggle-preview'),
                tooltip: _preview ? 'Edit' : 'Read',
                isSelected: _preview,
                icon: const Icon(Icons.chrome_reader_mode_outlined),
                selectedIcon: const Icon(Icons.edit_outlined),
                onPressed: togglePreview,
              ),
            ...widget.headerActions,
          ],
        ),
        ColumnTitle(title: titleFromPath(_path), compact: widget.compact),
        // Saved prompts: fill in and use. Open in read mode; folded while editing, where the
        // keyboard needs the room.
        if (isPromptPath(_path))
          PromptPanel(
            key: ValueKey('prompt:$_noteId:$reading'),
            vaultId: widget.vault.id,
            title: titleFromPath(_path),
            body: _saver?.text ?? note.body,
            noteFolder: parentFolder(_path),
            initiallyExpanded: reading,
          ),
        if (failure != null)
          SyncFailedBar(
            status: failure.failure.status,
            code: failure.failure.code,
            isCreate: failure.isCreate,
            onCopy: () => unawaited(_copyFailed(failure.body)),
            onDiscard: () => unawaited(_discardFailed(failure.isCreate)),
          ),
        Expanded(
          child: reading
              ? Padding(
                  // The preview pads itself by 16: line its text up with the title.
                  padding: EdgeInsets.symmetric(horizontal: widget.compact ? 4 : 12),
                  child: NotePreview(
                    vault: widget.vault,
                    noteFolder: parentFolder(_path),
                    body: _saver?.text ?? note.body,
                    isResolved: widget.isResolved,
                    onWikilink: widget.onWikilink,
                    peek: widget.peek,
                    onToggleTask: readOnly || _saver == null ? null : _onPreviewToggle,
                  ),
                )
              : Padding(
                  padding: EdgeInsets.symmetric(horizontal: widget.compact ? 20 : 28),
                  child: TextField(
                    key: const Key('note-editor'),
                    controller: _text,
                    focusNode: _editorFocus,
                    // Refused text takes no more edits until it is copied or discarded.
                    readOnly: failure != null,
                    maxLines: null,
                    expands: true,
                    textAlignVertical: TextAlignVertical.top,
                    keyboardType: TextInputType.multiline,
                    style: noteBodyStyle(context),
                    cursorWidth: 2,
                    decoration: const InputDecoration(
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      filled: false,
                      contentPadding: EdgeInsets.only(top: 8, bottom: 120),
                      hintText: 'Start writing…',
                    ),
                    onChanged: (t) => _saver?.edit(t),
                  ),
                ),
        ),
        ?widget.footer,
      ],
    );
  }
}

final _heading = RegExp(r'^(#{1,6})\s+(.+?)\s*#*\s*$');

final _wikilink = RegExp(r'(?<!!)\[\[([^\]\[\n]*)\]\]');

/// The wikilink targets in [body] (embeds excluded), as one comparable string.
String _linkTargets(String body) {
  final targets = {for (final m in _wikilink.allMatches(body)) parseWikilink(m[1] ?? '').target.toLowerCase()}
    ..remove('');
  return (targets.toList()..sort()).join('\n');
}

/// Saved / Saving… / Unsaved / Conflict / Error-retry.
class SaveStatusChip extends StatelessWidget {
  const SaveStatusChip({
    super.key,
    required this.state,
    required this.readOnly,
    required this.onRetry,
    required this.onResolve,
    this.waiting = false,
    this.failed = false,
  });
  final AutosaveState? state;
  final bool readOnly;

  /// M10: the text is saved on this device and waits for the server.
  final bool waiting;

  /// M10: the server refused this note's offline text for good (see [SyncFailedBar]).
  final bool failed;
  final VoidCallback onRetry;
  final VoidCallback onResolve;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    if (readOnly) return _label(context, Icons.lock_outline, 'Read-only', scheme.outline);
    final s = state;
    if (s == null) return const SizedBox.shrink();
    if (failed) return _label(context, Icons.error_outline, 'Couldn’t sync', scheme.error);
    return switch (s.status) {
      AutosaveStatus.saved when waiting => _label(
        context,
        Icons.cloud_upload_outlined,
        'Waiting to sync',
        scheme.outline,
      ),
      AutosaveStatus.saved => _label(context, Icons.check, 'Saved', scheme.outline),
      AutosaveStatus.dirty => _label(context, Icons.edit_note, 'Unsaved', scheme.outline),
      AutosaveStatus.saving => _label(context, Icons.sync, 'Saving…', scheme.outline),
      AutosaveStatus.conflict => TextButton.icon(
        key: const Key('save-status'),
        onPressed: onResolve,
        icon: Icon(Icons.warning_amber, color: scheme.error),
        label: Text('Conflict', style: TextStyle(color: scheme.error)),
      ),
      AutosaveStatus.error => TextButton.icon(
        key: const Key('save-status'),
        onPressed: onRetry,
        icon: Icon(Icons.error_outline, color: scheme.error),
        label: Text('Not saved — try again', style: TextStyle(color: scheme.error)),
      ),
    };
  }

  Widget _label(BuildContext context, IconData icon, String text, Color color) => Padding(
    key: const Key('save-status'),
    padding: const EdgeInsets.symmetric(horizontal: 8),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 4),
        Text(text, style: TextStyle(color: color)),
      ],
    ),
  );
}

/// M10: this note's offline text was refused by the server for good. It stays on the
/// device until the user copies it somewhere or discards it (back to the server's copy).
class SyncFailedBar extends StatelessWidget {
  const SyncFailedBar({
    super.key,
    required this.status,
    required this.code,
    required this.isCreate,
    required this.onCopy,
    required this.onDiscard,
  });
  final int status;
  final String code;
  final bool isCreate;
  final VoidCallback onCopy;
  final VoidCallback onDiscard;

  String get _why => switch (status) {
    403 => 'you can no longer edit this library',
    413 => 'it is too large',
    404 => 'the library is gone',
    _ => 'the server refused it',
  };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final what = isCreate ? 'This new note' : 'This change';
    return Container(
      key: const Key('sync-failed'),
      color: scheme.errorContainer,
      padding: const EdgeInsets.fromLTRB(20, 8, 8, 8),
      child: Row(
        children: [
          Icon(Icons.error_outline, color: scheme.onErrorContainer),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              '$what couldn’t be saved to the server: $_why. '
              'Copy the text to keep it, or discard it.',
              style: TextStyle(color: scheme.onErrorContainer),
            ),
          ),
          TextButton(onPressed: onCopy, child: const Text('Copy text')),
          TextButton(onPressed: onDiscard, child: const Text('Discard')),
        ],
      ),
    );
  }
}
