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
import 'package:notes_app/offline/offline_store.dart';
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

  setUp(() {
    auth = MockAuth();
    api = MockApi();
    states = StreamController<AuthState>.broadcast();
    when(() => auth.states).thenAnswer((_) => states.stream);
    when(() => auth.restore()).thenAnswer((_) async {});
    when(() => auth.signOut()).thenAnswer((_) async => states.add(const SignedOut()));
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
    when(() => auth.signIn()).thenThrow(Exception('Sign-in timed out.'));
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
    await t.tap(find.text('All vaults'));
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
    await t.tap(find.text('New vault'));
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
    expect(find.text('Retry'), findsOneWidget);
    expect(find.text('Sign out'), findsOneWidget);
    fail = false;
    await t.tap(find.text('Retry'));
    await t.pumpAndSettle();
    expect(find.text('Team'), findsOneWidget);
  });

  testWidgets('UnauthorizedException returns to sign-in', (t) async {
    when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
    when(() => api.me()).thenAnswer((_) async => throw UnauthorizedException());
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    verify(() => auth.signOut()).called(1);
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

    testWidgets('a sign-out wipes it', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(offline.wipes, 0);
      states.add(const SignedOut());
      await t.pumpAndSettle();
      expect(offline.wipes, 1);
    });

    testWidgets('an account deletion wipes it', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      when(() => api.me()).thenAnswer((_) async => me([v1, v2]));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      states.add(const SignedOut(accountDeleted: true));
      await t.pumpAndSettle();
      expect(offline.wipes, 1);
    });

    testWidgets('starting signed out wipes leftovers', (t) async {
      when(() => auth.current).thenReturn(const SignedOut());
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(offline.wipes, 1);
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
      expect(find.text('Could not load your vaults.'), findsOneWidget);
    });

    testWidgets('server errors are not hidden behind the cache', (t) async {
      when(() => auth.current).thenReturn(const SignedIn(email: 'ana@x.y', name: 'Ana'));
      await offline.writeMe(me([v1, v2]));
      when(() => api.me()).thenThrow(ApiException(500, 'boom'));
      await t.pumpWidget(offlineApp());
      await t.pumpAndSettle();
      expect(find.text('Could not load your vaults.'), findsOneWidget);
    });
  });
}
