// App-wide Riverpod providers. main.dart overrides authProvider and apiProvider with the
// real implementations; tests override them with mocks.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api/api.dart';
import 'api/models.dart';
import 'auth/auth.dart';

/// Build-time config; main.dart overrides it with AppConfig.fromEnvironment explicitly.
final configProvider = Provider<AppConfig>((ref) => AppConfig.fromEnvironment);

final authProvider = Provider<AuthService>((ref) => throw UnimplementedError('override authProvider'));
final apiProvider = Provider<NotesApi>((ref) => throw UnimplementedError('override apiProvider'));

final meProvider = FutureProvider<Me>((ref) => ref.watch(apiProvider).me());

/// Vault tree; invalidate after any create/rename/move/delete. Auto-disposed, so opening a
/// vault again fetches it fresh; the workspace also refreshes it on app resume.
final treeProvider =
    FutureProvider.autoDispose.family<Tree, String>((ref, vaultId) => ref.watch(apiProvider).tree(vaultId));

/// A vault's attachments, shared by the Files screen and note embeds (`![[name]]`), so an
/// upload or delete refreshes both; invalidate after either.
final filesProvider = FutureProvider.autoDispose.family<List<FileMeta>, String>(
  (ref, vaultId) => ref.watch(apiProvider).listFiles(vaultId),
);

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
