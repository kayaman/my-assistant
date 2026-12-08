// One sync engine per (user, vault) for the session: the engine outlives the workspace
// that opened it and goes away on sign-out.
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/providers.dart';

class MockApi extends Mock implements NotesApi {}

const v1 = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

void main() {
  late MockApi api;
  late MemoryOfflineStorage storage;
  late ProviderContainer container;

  setUp(() {
    api = MockApi();
    storage = MemoryOfflineStorage();
    when(() => api.me()).thenAnswer((_) async => const Me(userId: 'u1', email: 'a@b', name: 'A', vaults: [v1]));
    container = ProviderContainer(
      overrides: [apiProvider.overrideWithValue(api), offlineStorageProvider.overrideWithValue(storage)],
      retry: (_, _) => null,
    );
  });
  tearDown(() => container.dispose());

  Future<VaultSync?> engineOnce(String vaultId) async {
    final sub = container.listen(vaultSyncProvider(vaultId), (_, _) {});
    final e = sub.read();
    sub.close();
    await Future<void>.delayed(Duration.zero); // let auto-dispose run
    return e;
  }

  test('the engine of a vault stays the same after the workspace lets go of it', () async {
    await container.read(meProvider.future);
    final first = await engineOnce('v1');
    final second = await engineOnce('v1');
    expect(first, isNotNull);
    expect(identical(first, second), isTrue);
    expect(first!.isDisposed, isFalse);
    expect(identical(await engineOnce('v2'), first), isFalse);
  });

  test('ending the session disposes the engines; a new session gets new ones', () async {
    await container.read(meProvider.future);
    final first = (await engineOnce('v1'))!;
    container.read(syncSessionProvider.notifier).signedOut();
    expect(await engineOnce('v1'), isNull);
    expect(first.isDisposed, isTrue);
    container.read(syncSessionProvider.notifier).signedIn('a@b');
    final next = await engineOnce('v1');
    expect(next, isNotNull);
    expect(identical(next, first), isFalse);
  });

  test('a signed-in user other than the one /me (still) names gets no engine', () async {
    await container.read(meProvider.future);
    container.read(syncSessionProvider.notifier).signedOut();
    container.read(syncSessionProvider.notifier).signedIn('bob@b');
    expect(await engineOnce('v1'), isNull);
  });
}
