// App-wide Riverpod providers. main.dart overrides authProvider and apiProvider with the
// real implementations; tests override them with mocks.
import 'dart:async';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api/api.dart';
import 'api/models.dart';
import 'auth/auth.dart';
import 'offline/attachment_sync.dart';
import 'offline/offline_store.dart';
import 'offline/sync_engine.dart';
import 'offline/sync_hub.dart';

/// Build-time config; main.dart overrides it with AppConfig.fromEnvironment explicitly.
final configProvider = Provider<AppConfig>((ref) => AppConfig.fromEnvironment);

final authProvider = Provider<AuthService>((ref) => throw UnimplementedError('override authProvider'));
final apiProvider = Provider<NotesApi>((ref) => throw UnimplementedError('override apiProvider'));

/// The device's offline copies (M10); main.dart overrides it with the file store. Null
/// (tests that don't care) means online-only: no local copy, no outbox, no sync engine.
final offlineStorageProvider = Provider<OfflineStorage?>((ref) => null);

/// /me. Each answer is kept on the device, so without a network the app still opens the
/// signed-in user's vaults from the copy (only that user's: the email must match).
final meProvider = FutureProvider<Me>((ref) async {
  final api = ref.watch(apiProvider);
  final offline = ref.watch(offlineStorageProvider);
  try {
    final me = await api.me();
    if (offline != null) {
      unawaited(offline.writeMe(me).catchError((Object e) => debugPrint('could not cache /me: $e')));
    }
    return me;
  } catch (e) {
    if (offline == null || !isNetworkError(e)) rethrow;
    final cached = await offline.readMe();
    final who = ref.read(authProvider).current;
    if (cached != null && who is SignedIn && who.email.toLowerCase() == cached.email.toLowerCase()) return cached;
    rethrow;
  }
});

/// Whether a session is open and for whom; the AuthGate sets it. The default (open, any
/// user) serves screens used without an AuthGate (tests).
class SyncSession {
  const SyncSession({this.open = true, this.email});
  final bool open;

  /// The signed-in user's email; /me must name the same user before an engine starts.
  final String? email;
}

class SyncSessionNotifier extends Notifier<SyncSession> {
  @override
  SyncSession build() => const SyncSession();

  void signedIn(String email) => state = SyncSession(email: email.toLowerCase());
  void signedOut() => state = const SyncSession(open: false);
}

final syncSessionProvider = NotifierProvider<SyncSessionNotifier, SyncSession>(SyncSessionNotifier.new);

/// How the sync engines fetch attachments kept offline (M11b); overridden in tests.
final openDownloadProvider = Provider<OpenDownload>((ref) => httpDownload);

/// The signed-in user's sync engines, one per vault for the whole session; disposed when
/// the session ends. Null without offline storage, while signed out, and until /me names
/// the signed-in user.
final syncHubProvider = Provider<SyncHub?>((ref) {
  final offline = ref.watch(offlineStorageProvider);
  if (offline == null) return null;
  final session = ref.watch(syncSessionProvider);
  if (!session.open) return null;
  final email = session.email;
  final userId = ref.watch(meProvider.select((m) {
    final me = m.value;
    if (me == null || (email != null && me.email.toLowerCase() != email)) return null;
    return me.userId;
  }));
  if (userId == null) return null;
  final hub = SyncHub(
    api: ref.watch(apiProvider),
    storage: offline,
    userId: userId,
    openDownload: ref.watch(openDownloadProvider),
  );
  ref.onDispose(hub.dispose);
  // Signed in: what other vaults kept from before goes out now (HomeScreen adds resume).
  unawaited(hub.replayAll());
  return hub;
});

/// vaultId -> offline changes still waiting to be sent, for every vault of the session.
final pendingByVaultProvider = StreamProvider<Map<String, int>>((ref) async* {
  final hub = ref.watch(syncHubProvider);
  if (hub == null) {
    yield const {};
    return;
  }
  yield hub.pending;
  yield* hub.pendingCounts;
});

/// The sync engine of one vault, for the signed-in user; null without offline storage.
/// The engine itself lives for the session (see [syncHubProvider]).
final vaultSyncProvider = Provider.autoDispose.family<VaultSync?, String>(
  (ref, vaultId) => ref.watch(syncHubProvider)?.engine(vaultId),
);

/// Online / syncing / waiting count of one vault (always online without a sync engine).
final syncStatusProvider = StreamProvider.autoDispose.family<SyncStatus, String>((ref, vaultId) async* {
  final sync = ref.watch(vaultSyncProvider(vaultId));
  if (sync == null) {
    yield const SyncStatus();
    return;
  }
  yield sync.status;
  yield* sync.statuses;
});

/// Shown on actions that need the server while offline.
const onlineOnlyHint = 'available when online';

extension SyncLive on WidgetRef {
  /// False while the vault's sync engine can't reach the server.
  bool isOnline(String vaultId) => watch(syncStatusProvider(vaultId)).value?.online ?? true;
}

/// Vault tree; invalidate after any create/rename/move/delete. Auto-disposed, so opening a
/// vault again fetches it fresh; the workspace also refreshes it on app resume.
///
/// With a sync engine (M10) it is local first: the held tree at once (plus notes created
/// offline) while a sync runs in the background, whose results arrive as new states.
/// Invalidating it starts another sync.
final treeProvider = AsyncNotifierProvider.autoDispose.family<TreeNotifier, Tree, String>(TreeNotifier.new);

class TreeNotifier extends AsyncNotifier<Tree> {
  TreeNotifier(this.vaultId);
  final String vaultId;

  @override
  Future<Tree> build() async {
    final sync = ref.watch(vaultSyncProvider(vaultId));
    if (sync == null) return ref.watch(apiProvider).tree(vaultId);
    final sub = sync.trees.listen((t) => state = AsyncData(t));
    ref.onDispose(sub.cancel);
    await sync.open();
    final held = sync.tree;
    if (held == null) return sync.localTree();
    // Offline, the engine's retry timer finds the way back; don't add failing requests.
    if (sync.status.online) unawaited(sync.syncNow());
    return held;
  }
}

/// A vault's attachments, shared by the tree, uploads and note embeds (`![[name]]`), so an
/// upload or delete refreshes both; invalidate after either.
final filesProvider = FutureProvider.autoDispose.family<List<FileMeta>, String>(
  (ref, vaultId) => ref.watch(apiProvider).listFiles(vaultId),
);

/// M11b: the files embeds resolve against: the tree's (local first, offline too) when it
/// lists them, else the files list (a server before M11b). Offline without either: none.
final embedFilesProvider = FutureProvider.autoDispose.family<List<FileMeta>, String>((ref, vaultId) async {
  Tree? tree;
  try {
    tree = await ref.watch(treeProvider(vaultId).future);
  } catch (_) {
    // no tree: the files list may still answer
  }
  if (tree != null && tree.filesListed) return [for (final f in tree.files) FileMeta.fromTree(f)];
  return ref.watch(filesProvider(vaultId).future);
});

/// M11b: the attachments this device keeps offline in a vault (none without a sync engine).
final attachmentStateProvider = StreamProvider.autoDispose.family<AttachmentState, String>((ref, vaultId) async* {
  final sync = ref.watch(vaultSyncProvider(vaultId));
  if (sync == null) {
    yield const AttachmentState();
    return;
  }
  await sync.attachments.open();
  yield sync.attachments.state;
  yield* sync.attachments.states;
});
/// A value changed locally since /me was loaded; null = use the VaultSummary's.
class LocalOverride<T> extends Notifier<T?> {
  LocalOverride(this.vaultId);
  final String vaultId;

  @override
  T? build() => null;

  void set(T value) => state = value;
}

/// Vault settings saved from this device (owner) since /me. Screens hold a VaultSummary
/// captured when the vault was opened, so they read this first. Reset on sign-in.
final vaultSettingsOverrideProvider =
    NotifierProvider.family<LocalOverride<VaultSettings>, VaultSettings?, String>(LocalOverride.new);

/// The caller's pins as last set from this device since /me. Reset on sign-in.
final pinsOverrideProvider =
    NotifierProvider.family<LocalOverride<List<String>>, List<String>?, String>(LocalOverride.new);

extension VaultLive on WidgetRef {
  VaultSettings vaultSettings(VaultSummary v) => watch(vaultSettingsOverrideProvider(v.id)) ?? v.settings;
  List<String> pins(VaultSummary v) => watch(pinsOverrideProvider(v.id)) ?? v.pins;
}
