// The sync engines of one signed-in user's session (M10): one [VaultSync] per vault, made
// on first use and kept until the session ends (sign-out), so leaving and reopening a
// vault never runs two engines over one outbox.
//
// Only the open vault follows the server (its engine is active: it pulls the tree and
// polls). Every other vault with an outbox is replayed, without pulling or polling: on
// sign-in (the hub is made), when the app comes back to the foreground, and when an
// engine gets through to the server again; while one still can't, it is retried with
// backoff (5 s doubling to a minute) as long as the app is in the foreground.
import 'dart:async';
import 'dart:math';

import '../api/api.dart';
import 'attachment_sync.dart' show OpenDownload;
import 'offline_store.dart';
import 'sync_engine.dart';

const _retryBase = Duration(seconds: 5);
const _retryMax = Duration(minutes: 1);

class SyncHub {
  SyncHub({required this.api, required this.storage, required this.userId, this.openDownload});

  /// How attachments kept offline are fetched (M11b); null = over HTTP.
  final OpenDownload? openDownload;

  final NotesApi api;
  final OfflineStorage storage;
  final String userId;

  final _engines = <String, VaultSync>{};
  final _subs = <StreamSubscription<SyncStatus>>[];
  final _online = <String, bool>{};
  final _pending = <String, int>{};
  final _counts = StreamController<Map<String, int>>.broadcast();
  bool _disposed = false;
  bool _resumed = true;
  Timer? _retry;
  int _retryFailures = 0;
  Future<void>? _replaying;
  bool _replayAgain = false;

  bool get isDisposed => _disposed;

  /// vaultId -> changes waiting to be sent (conflicts waiting for the user and changes the
  /// server refused for good not counted),
  /// for the vaults that have any.
  Map<String, int> get pending => Map.unmodifiable(_pending);

  /// [pending], on every change.
  Stream<Map<String, int>> get pendingCounts => _counts.stream;

  /// The vault's engine, the same one for the whole session.
  VaultSync engine(String vaultId) {
    if (_disposed) throw StateError('SyncHub disposed');
    return _engines.putIfAbsent(vaultId, () {
      final e = VaultSync(
        api: api,
        store: storage.vault(userId, vaultId),
        vaultId: vaultId,
        openDownload: openDownload,
      );
      _subs.add(e.statuses.listen((s) => _onStatus(vaultId, s)));
      unawaited(e.open());
      return e;
    });
  }

  static int _waiting(SyncStatus s) => s.pending - s.conflicts - s.failed;

  void _onStatus(String vaultId, SyncStatus s) {
    if (_disposed) return;
    final n = _waiting(s);
    final before = _pending[vaultId] ?? 0;
    if (n > 0) {
      _pending[vaultId] = n;
    } else {
      _pending.remove(vaultId);
    }
    if (n != before) _counts.add(pending);
    final was = _online[vaultId] ?? true;
    _online[vaultId] = s.online;
    // Back in touch with the server: the other vaults' outboxes can go now.
    if (!was && s.online) unawaited(replayAll());
  }

  /// The app came to the foreground (true) or left it (false).
  void setResumed(bool resumed) {
    if (_disposed) return;
    _resumed = resumed;
    if (resumed) {
      unawaited(replayAll());
    } else {
      _retry?.cancel();
      _retry = null;
    }
  }

  /// Send the outbox of every vault that has one, except the open vault (its engine
  /// syncs itself). Calls during a run share it (plus one follow-up run).
  Future<void> replayAll() {
    if (_disposed) return Future.value();
    final running = _replaying;
    if (running != null) {
      _replayAgain = true;
      return running;
    }
    final f = _replayAll().whenComplete(() => _replaying = null);
    _replaying = f;
    return f;
  }

  Future<void> _replayAll() async {
    do {
      _replayAgain = false;
      _retry?.cancel();
      _retry = null;
      final stored = await storage.pendingByVault(userId);
      if (_disposed) return;
      final ids = {...stored.keys, ..._pending.keys};
      final runs = <Future<void>>[];
      for (final id in ids) {
        final e = engine(id);
        await e.open();
        if (_disposed) return;
        if (e.isActive || _waiting(e.status) == 0) continue;
        runs.add(e.replayNow());
      }
      await Future.wait(runs);
      if (_disposed) return;
      final stuck = _engines.values.any((e) => !e.isActive && _waiting(e.status) > 0 && !e.status.online);
      if (!stuck) {
        _retryFailures = 0;
      } else if (_resumed && !_replayAgain) {
        final backoff = _retryBase * (1 << min(_retryFailures, 10));
        _retryFailures++;
        _retry = Timer(backoff > _retryMax ? _retryMax : backoff, () => unawaited(replayAll()));
      }
    } while (_replayAgain && !_disposed);
  }

  void dispose() {
    _disposed = true;
    _retry?.cancel();
    for (final s in _subs) {
      unawaited(s.cancel());
    }
    _subs.clear();
    for (final e in _engines.values) {
      e.dispose();
    }
    _engines.clear();
    unawaited(_counts.close());
  }
}
