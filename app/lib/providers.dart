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
