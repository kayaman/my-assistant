// The sync engines of one signed-in user's session (M10): one [VaultSync] per vault, made
// on first use and kept until the session ends (sign-out), so leaving and reopening a
// vault never runs two engines over one outbox.
import 'dart:async';

import '../api/api.dart';
import 'offline_store.dart';
import 'sync_engine.dart';

class SyncHub {
  SyncHub({required this.api, required this.storage, required this.userId});

  final NotesApi api;
  final OfflineStorage storage;
  final String userId;

  final _engines = <String, VaultSync>{};
  bool _disposed = false;

  bool get isDisposed => _disposed;

  /// The vault's engine, the same one for the whole session.
  VaultSync engine(String vaultId) {
    if (_disposed) throw StateError('SyncHub disposed');
    return _engines.putIfAbsent(vaultId, () {
      final e = VaultSync(api: api, store: storage.vault(userId, vaultId), vaultId: vaultId);
      unawaited(e.open());
      return e;
    });
  }

  void dispose() {
    _disposed = true;
    for (final e in _engines.values) {
      e.dispose();
    }
    _engines.clear();
  }
}
