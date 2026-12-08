// Dart port of web/src/autosave.ts: debounced, version-tracking autosave, independent of
// widgets so it can be tested with fakeAsync.
//
// - An edit (re)starts a [delay] timer; when it fires the latest text is saved with
//   If-Match set to the last version the server confirmed.
// - Only one save is in flight. Edits made meanwhile are saved right after it, as one save.
// - A version conflict pauses saving until the caller resolves it ([keepMine],
//   [adoptServer], or replacing this Autosaver with one built from the server's note).
// - Other failures set the error status; the next edit, [retry] or [flush] tries again.
// - Text the server hasn't acknowledged is handed to [DraftSink.stash] on every change, and
//   [DraftSink.clear] runs once the server holds exactly the local text.
import 'dart:async';

import '../api/api.dart';
import '../api/models.dart';

/// Performs the PUT: returns [Saved] or [Conflict]; throws on network or server errors.
typedef SaveFn = Future<WriteResult> Function(String body, int version);

enum AutosaveStatus { saved, dirty, saving, error, conflict }

class AutosaveState {
  const AutosaveState({required this.status, required this.version, this.error, this.conflict});
  final AutosaveStatus status;

  /// The last version the server confirmed (sent as If-Match next).
  final int version;
  final Object? error;

  /// The server's note while [status] is [AutosaveStatus.conflict].
  final Note? conflict;
}

/// Where unacknowledged text is kept. Not called after [Autosaver.dispose].
class DraftSink {
  const DraftSink({required this.stash, required this.clear});
  final void Function(String body, int baseVersion) stash;
  final void Function() clear;
}

class Autosaver {
  Autosaver({
    required String body,
    required this._version,
    required this._save,
    this.delay = const Duration(seconds: 1),
    this.onChange,
    this.draft,
  })  : _body = body,
        _savedBody = body;

  final SaveFn _save;
  final Duration delay;
  final void Function(AutosaveState state)? onChange;
  final DraftSink? draft;

  String _body;
  String _savedBody;
  int _version;
  AutosaveStatus _status = AutosaveStatus.saved;
  Object? _error;
  Note? _conflict;
  Timer? _timer;
  Future<void>? _inFlight;
  bool _disposed = false;

  /// Save even if the text equals the last saved text (keep-mine after a conflict).
  bool _force = false;

  AutosaveState get state =>
      AutosaveState(status: _status, version: _version, error: _error, conflict: _conflict);

  /// The latest local text, saved or not.
  String get text => _body;

  bool get disposed => _disposed;

  void edit(String body) {
    if (_disposed) return;
    _body = body;
    _syncDraft();
    if (_status == AutosaveStatus.conflict) return;
    _clearTimer();
    if (_inFlight != null) return; // the running save picks this up when it finishes
    if (body == _savedBody) {
      _set(_status == AutosaveStatus.error ? AutosaveStatus.error : AutosaveStatus.saved);
      return;
    }
    _set(AutosaveStatus.dirty);
    _timer = Timer(delay, _run);
  }

  /// Save any pending text now; completes once nothing is left to save (or a conflict or an
  /// error stops it).
  Future<void> flush() async {
    _clearTimer();
    while (!_disposed) {
      final running = _inFlight;
      if (running != null) {
        await running;
        continue;
      }
      if (_status == AutosaveStatus.conflict || !_needsSave) return;
      await _run();
      if (_status == AutosaveStatus.error) return;
    }
  }

  /// Try again after an error.
  Future<void> retry() => flush();

  /// Overwrite the server copy with the local text, using the server's version.
  Future<void> keepMine(int serverVersion) {
    _version = serverVersion;
    _conflict = null;
    _force = true;
    _syncDraft();
    _set(AutosaveStatus.dirty);
    return flush();
  }

  /// Adopt a version produced elsewhere (rename, restore) without saving.
  void setVersion(int version, [String? body]) {
    final b = body ?? _body;
    _version = version;
    _savedBody = b;
    _syncDraft();
    if (_body == b && _status != AutosaveStatus.conflict) _set(AutosaveStatus.saved);
  }

  /// Offer [body] (a recovered draft) against the server's note as a conflict.
  void recover(String body, Note server) {
    if (_disposed) return;
    _clearTimer();
    _body = body;
    _version = server.version;
    _savedBody = server.body;
    _conflict = server;
    _force = false;
    _syncDraft();
    _set(AutosaveStatus.conflict);
  }

  /// Close a conflict by adopting the server's version and text as the saved baseline.
  /// Local differences, if any, get saved next.
  void adoptServer(int version, String serverBody) {
    _conflict = null;
    _version = version;
    _savedBody = serverBody;
    _force = false;
    _status = AutosaveStatus.saved;
    edit(_body);
  }

  void dispose() {
    _disposed = true;
    _clearTimer();
  }

  bool get _needsSave => _force || _body != _savedBody;

  void _syncDraft() {
    final d = draft;
    if (_disposed || d == null) return;
    if (_needsSave) {
      d.stash(_body, _version);
    } else {
      d.clear();
    }
  }

  void _clearTimer() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> _run() {
    _timer = null;
    if (_disposed || _inFlight != null || _status == AutosaveStatus.conflict) {
      return _inFlight ?? Future.value();
    }
    final body = _body;
    if (!_needsSave) {
      _set(AutosaveStatus.saved);
      return Future.value();
    }
    _set(AutosaveStatus.saving);
    late final Future<void> f;
    f = _attempt(body).whenComplete(() {
      if (identical(_inFlight, f)) _inFlight = null;
      // Typing continued while saving: save the rest straight away.
      if (!_disposed && _status == AutosaveStatus.dirty) _run();
    });
    _inFlight = f;
    return f;
  }

  Future<void> _attempt(String body) async {
    try {
      final out = await _save(body, _version);
      switch (out) {
        case Saved(:final meta):
          _version = meta.version;
          _savedBody = body;
          _force = false;
          _error = null;
          _syncDraft();
          _set(_body == body ? AutosaveStatus.saved : AutosaveStatus.dirty);
        case Conflict(:final current):
          _conflict = current;
          _set(AutosaveStatus.conflict);
        case Deleted():
          throw StateError('save answered Deleted');
      }
    } catch (e) {
      _error = e;
      _set(AutosaveStatus.error);
    }
  }

  void _set(AutosaveStatus status) {
    _status = status;
    if (status != AutosaveStatus.error) _error = null;
    if (!_disposed) onChange?.call(state);
  }
}
