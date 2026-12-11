import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/app.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/auth/oauth.dart' show AuthException;
import 'package:notes_app/offline/offline_store.dart';
import 'package:notes_app/offline/outbox.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/settings/app_settings.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockAuth extends Mock implements AuthService {}

class MockApi extends Mock implements NotesApi {}

const v1 = VaultSummary(id: 'v1', name: 'Personal', role: Role.owner);
const v2 = VaultSummary(id: 'v2', name: 'Team', role: Role.viewer);

Me me(List<VaultSummary> vaults) => Me(userId: 'u', email: 'ana@x.y', name: 'Ana', vaults: vaults);

void main() {
  late MockAuth auth;
  late MockApi api;
  late StreamController<AuthState> states;

  setUpAll(() => registerFallbackValue(<String>[]));

  setUp(() {
    auth = MockAuth();
    api = MockApi();
    states = StreamController<AuthState>.broadcast();
    when(() => auth.states).thenAnswer((_) => states.stream);
    when(() => auth.restore()).thenAnswer((_) async {});
    when(() => auth.signOut()).thenAnswer((_) async => states.add(const SignedOut()));
    when(() => auth.signOut(reason: SignOutReason.expired))
        .thenAnswer((_) async => states.add(const SignedOut(reason: SignOutReason.expired)));
  });
  tearDown(() => states.close());

  Widget app() => ProviderScope(
        overrides: [authProvider.overrideWithValue(auth), apiProvider.overrideWithValue(api)],
        retry: (_, _) => null,
        child: const NotesApp(),
      );

  testWidgets('signed out shows the Google button; tapping it signs in', (t) async {
    when(() => auth.current).thenReturn(const SignedOut());
    when(() => auth.signIn()).thenAnswer((_) async {});
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('Sign in with Google'), findsOneWidget);
    await t.tap(find.text('Sign in with Google'));
    await t.pump();
    verify(() => auth.signIn()).called(1);
  });

  testWidgets('sign-in failure shows the error', (t) async {
    when(() => auth.current).thenReturn(const SignedOut());
    when(() => auth.signIn()).thenThrow(const AuthException('Sign-in timed out.'));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await t.tap(find.text('Sign in with Google'));
    await t.pumpAndSettle();
    expect(find.textContaining('Sign-in timed out.'), findsOneWidget);
  });

  testWidgets('signed in with two vaults shows the picker with roles', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('Personal'), findsOneWidget);
    expect(find.text('Team'), findsOneWidget);
    expect(find.text('owner'), findsOneWidget);
    expect(find.text('viewer'), findsOneWidget);
    expect(find.byType(WorkspaceScreen), findsNothing);

    await t.tap(find.text('Team'));
    await t.pumpAndSettle();
    expect(find.byType(WorkspaceScreen), findsOneWidget);
    expect(t.widget<WorkspaceScreen>(find.byType(WorkspaceScreen)).vault.id, 'v2');
  });

  testWidgets('exactly one vault opens it directly, with a way back to the picker', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    when(() => api.me()).thenAnswer((_) async => me([v1]));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.byType(WorkspaceScreen), findsOneWidget);

    await t.tap(find.byTooltip('Account'));
    await t.pumpAndSettle();
    await t.tap(find.text('All libraries'));
    await t.pumpAndSettle();
    expect(find.byType(WorkspaceScreen), findsNothing);
    expect(find.text('Personal'), findsOneWidget);
  });

  testWidgets('new vault creates it and reloads', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    var vaults = [v1, v2];
    when(() => api.me()).thenAnswer((_) async => me(vaults));
    when(() => api.createVault('Work')).thenAnswer((_) async {
      const w = VaultSummary(id: 'v3', name: 'Work', role: Role.owner);
      vaults = [...vaults, w];
      return w;
    });
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await t.tap(find.text('New library'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField), 'Work');
    await t.tap(find.text('Create'));
    await t.pumpAndSettle();
    verify(() => api.createVault('Work')).called(1);
    expect(find.text('Work'), findsOneWidget);
  });

  testWidgets('me error shows retry and sign out', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    var fail = true;
    when(() => api.me()).thenAnswer((_) async => fail ? throw ApiException(503, 'busy') : me([v1, v2]));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('Try again'), findsOneWidget);
    expect(find.text('Sign out'), findsOneWidget);
    fail = false;
    await t.tap(find.text('Try again'));
    await t.pumpAndSettle();
    expect(find.text('Team'), findsOneWidget);
  });

  testWidgets('UnauthorizedException returns to sign-in', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    when(() => api.me()).thenAnswer((_) async => throw UnauthorizedException());
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    // Not the user's choice: offline edits are kept.
    verify(() => auth.signOut(reason: SignOutReason.expired)).called(1);
    verifyNever(() => auth.signOut());
    expect(find.text('Sign in with Google'), findsOneWidget);
  });

  testWidgets('signing out from an open vault pops back to sign-in', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await t.tap(find.text('Personal'));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Account'));
    await t.pumpAndSettle();
    await t.tap(find.text('Sign out'));
    await t.pumpAndSettle();
    expect(find.byType(WorkspaceScreen), findsNothing);
    expect(find.text('Sign in with Google'), findsOneWidget);
  });

  group('device settings on sign-out', () {
    const used = AppSettings(
      themeMode: ThemeMode.dark,
      recent: {
        'v1': ['a'],
      },
      lastShareVault: 'v1',
    );

    Future<MemorySettingsStore> signedInThen(WidgetTester t, AuthState next) async {
      final store = MemorySettingsStore(used);
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      await t.pumpWidget(ProviderScope(
        overrides: [
          authProvider.overrideWithValue(auth),
          apiProvider.overrideWithValue(api),
          settingsStoreProvider.overrideWithValue(store),
          initialSettingsProvider.overrideWithValue(used),
        ],
        retry: (_, _) => null,
        child: const NotesApp(),
      ));
      await t.pumpAndSettle();
      states.add(next);
      await t.pumpAndSettle();
      return store;
    }

    testWidgets('a sign-out forgets recents and the share vault, keeps the theme', (t) async {
      final store = await signedInThen(t, const SignedOut());
      expect(store.value.recent, isEmpty);
      expect(store.value.lastShareVault, isNull);
      expect(store.value.themeMode, ThemeMode.dark);
      expect(store.cleared, 0);
    });

    testWidgets('an account deletion deletes the settings', (t) async {
      final store = await signedInThen(t, const SignedOut(accountDeleted: true));
      expect(store.cleared, 1);
      expect(find.text('Your account was deleted.'), findsOneWidget);
    });
  });

  group('offline copy (M10)', () {
    late MemoryOfflineStorage offline;
    setUp(() => offline = MemoryOfflineStorage());

    Widget offlineApp() => ProviderScope(
          overrides: [
            authProvider.overrideWithValue(auth),
            apiProvider.overrideWithValue(api),
            offlineStorageProvider.overrideWithValue(offline),
          ],
          retry: (_, _) => null,
          child: const NotesApp(),
        );

    const unsent = SaveEntry(noteId: 'n1', baseVersion: 1, body: 'written offline');

    Future<void> seedUnsent() async {
      await offline.vault('u', 'v1').writeOutbox(const [unsent]);
      await offline.vault('u', 'v1').writeNotes([
        const Note(id: 'n1', path: 'A.md', title: 'A', tags: [], version: 1, updatedAt: '', updatedBy: '', body: 'a'),
      ]);
    }

    void stubVault({required bool online}) {
      when(() => api.tags(any())).thenAnswer((_) async => const []);
      when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
      if (!online) {
        when(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')))
            .thenThrow(const SocketException('offline'));
        when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')))
            .thenThrow(const SocketException('offline'));
        return;
      }
      const a = NoteMeta(id: 'n1', path: 'A.md', title: 'A', tags: [], version: 2, updatedAt: '', updatedBy: '');
      when(() => api.treeSince(any(), ifNoneMatch: any(named: 'ifNoneMatch')))
          .thenAnswer((_) async => const TreeChanged(Tree(folders: [], notes: [a]), '"e"'));
      when(() => api.notesBatch(any(), any())).thenAnswer((_) async => const NotesBatchRes(
            notes: [Note(id: 'n1', path: 'A.md', title: 'A', tags: [], version: 2, updatedAt: '', updatedBy: '', body: 'x')],
            missing: [],
            deferred: [],
          ));
      when(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')))
          .thenAnswer((_) async => const Saved(a));
    }

    testWidgets('an explicit sign-out wipes that user\'s copy, not another user\'s unsent changes', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      await offline.vault('u', 'v2').writeNotes([
        const Note(id: 'n9', path: 'B.md', title: 'B', tags: [], version: 1, updatedAt: '', updatedBy: '', body: 'b'),
      ]);
      await offline.vault('bob', 'v1').writeOutbox(const [unsent]);
      // M11b: attachments kept offline go with the user's copy.
      await offline.vault('u', 'v2').writeOfflineFolders({''});
      await offline.vault('u', 'v2').writeFile('f1', Stream.value([1]));
      await offline.vault('bob', 'v1').writeFile('f2', Stream.value([2]));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      states.add(const SignedOut());
      await t.pumpAndSettle();
      expect(await offline.vault('u', 'v2').readNote('n9'), isNull);
      expect(await offline.vault('u', 'v2').heldFiles(), isEmpty);
      expect(await offline.vault('u', 'v2').readOfflineFolders(), isEmpty);
      expect(await offline.pendingByVault('bob'), {'v1': 1});
      expect((await offline.vault('bob', 'v1').heldFiles()).keys, ['f2']);
    });

    testWidgets('an account deletion wipes it', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      await seedUnsent();
      await offline.vault('u', 'v1').writeFile('f1', Stream.value([1]));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      states.add(const SignedOut(accountDeleted: true));
      await t.pumpAndSettle();
      expect(await offline.pendingByVault('u'), isEmpty);
      expect(await offline.vault('u', 'v1').heldFiles(), isEmpty);
    });

    testWidgets('an expired session keeps unsent changes; the same user replays them on return', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1]));
      stubVault(online: false);
      await seedUnsent();
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.byType(WorkspaceScreen), findsOneWidget);

      states.add(const SignedOut(reason: SignOutReason.expired));
      await t.pumpAndSettle();
      expect(find.text('Sign in with Google'), findsOneWidget);
      expect(offline.wipes, 0);
      expect(await offline.pendingByVault('u'), {'v1': 1});
      expect(await offline.vault('u', 'v1').readNote('n1'), isNotNull);

      clearInteractions(api);
      stubVault(online: true);
      states.add(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      await t.pumpAndSettle();
      expect(find.byType(WorkspaceScreen), findsOneWidget);
      verify(() => api.saveNote('v1', 'n1', 1, 'written offline')).called(1);
      expect(await offline.pendingByVault('u'), isEmpty);
    });

    testWidgets('another user signing in after an expiry never sees or replays them', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1]));
      stubVault(online: false);
      await seedUnsent();
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      states.add(const SignedOut(reason: SignOutReason.expired));
      await t.pumpAndSettle();

      clearInteractions(api);
      stubVault(online: true);
      when(() => api.me()).thenAnswer((_) async => const Me(userId: 'bob', email: 'bob@x.y', name: 'Bob', vaults: [v1]));
      states.add(const SignedIn(email: 'bob@x.y', name: 'Bob'));
      await t.pumpAndSettle();
      expect(find.byType(WorkspaceScreen), findsOneWidget);
      verifyNever(() => api.saveNote(any(), any(), any(), any(), path: any(named: 'path')));
      expect(await offline.pendingByVault('u'), {'v1': 1});
      expect(await offline.pendingByVault('bob'), isEmpty);
    });

    testWidgets('starting signed out drops leftovers but keeps unsent changes', (t) async {
      when(() => auth.current).thenReturn(const SignedOut());
      await seedUnsent();
      await offline.vault('bob', 'v1').writeNotes([
        const Note(id: 'n9', path: 'B.md', title: 'B', tags: [], version: 1, updatedAt: '', updatedBy: '', body: 'b'),
      ]);
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(await offline.pendingByVault('u'), {'v1': 1});
      expect(await offline.vault('bob', 'v1').readNote('n9'), isNull);
    });

    testWidgets('signing in replays every vault\'s outbox, even with no vault open', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      stubVault(online: true);
      await offline.vault('u', 'v2').writeOutbox(const [unsent]);
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.byType(WorkspaceScreen), findsNothing);
      verify(() => api.saveNote('v2', 'n1', 1, 'written offline')).called(1);
      verifyNever(() => api.treeSince('v2', ifNoneMatch: any(named: 'ifNoneMatch')));
      expect(await offline.pendingByVault('u'), isEmpty);
    });

    testWidgets('changes waiting in other vaults show in the picker and in the open vault\'s status', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      stubVault(online: true);
      when(() => api.saveNote('v2', any(), any(), any(), path: any(named: 'path')))
          .thenThrow(const SocketException('offline'));
      await offline.vault('u', 'v2').writeOutbox(const [unsent]);
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.text('1 waiting to sync'), findsOneWidget);
      await t.tap(find.text('Personal'));
      await t.pumpAndSettle();
      expect(find.text('1 waiting in other libraries'), findsOneWidget);
    });

    group('sign out from the account menu', () {
      Future<void> openSignOut(WidgetTester t) async {
        when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
        when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
        await t.pumpWidget(offlineApp());
        await t.pumpAndSettle();
        await t.tap(find.byTooltip('Account'));
        await t.pumpAndSettle();
        await t.tap(find.text('Sign out'));
        await t.pumpAndSettle();
      }

      testWidgets('with unsent changes asks first; Cancel stays signed in', (t) async {
        await seedUnsent();
        await offline.vault('u', 'v2').writeOutbox(const [CreateEntry(tempId: 'local:1', path: 'N.md', body: '')]);
        await openSignOut(t);
        expect(find.text('2 changes haven’t synced yet. Sign out and discard them?'), findsOneWidget);
        await t.tap(find.text('Cancel'));
        await t.pumpAndSettle();
        verifyNever(() => auth.signOut());
        expect(await offline.pendingByVault('u'), {'v1': 1, 'v2': 1});
      });

      testWidgets('with unsent changes, confirming signs out and discards them', (t) async {
        await seedUnsent();
        await openSignOut(t);
        expect(find.text('1 change hasn’t synced yet. Sign out and discard it?'), findsOneWidget);
        await t.tap(find.text('Sign out').last);
        await t.pumpAndSettle();
        verify(() => auth.signOut()).called(1);
        expect(await offline.pendingByVault('u'), isEmpty);
        expect(find.text('Sign in with Google'), findsOneWidget);
      });

      testWidgets('with nothing unsent signs out at once', (t) async {
        await openSignOut(t);
        verify(() => auth.signOut()).called(1);
        expect(find.text('Sign in with Google'), findsOneWidget);
      });
    });

    testWidgets('/me is cached, and offline the cached vaults open', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      await offline.writeMe(me([v1, v2]));
      when(() => api.me()).thenThrow(const SocketException('offline'));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.text('Personal'), findsOneWidget);
      expect(find.text('Team'), findsOneWidget);
    });

    testWidgets('a successful /me is written to the cache', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1]));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect((await offline.readMe())!.vaults.single.id, 'v1');
    });

    testWidgets('a cached /me of another account is never used', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'bob@x.y', name: 'Bob'));
      await offline.writeMe(me([v1, v2]));
      when(() => api.me()).thenThrow(const SocketException('offline'));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.text('Personal'), findsNothing);
      expect(find.text('Could not load your libraries.'), findsOneWidget);
    });

    testWidgets('server errors are not hidden behind the cache', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      await offline.writeMe(me([v1, v2]));
      when(() => api.me()).thenThrow(ApiException(500, 'boom'));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.text('Could not load your libraries.'), findsOneWidget);
    });
  });
}
