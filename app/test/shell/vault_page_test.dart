import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/trail/trail_state.dart';
import 'package:notes_app/shell/home.dart';

class MockAuth extends Mock implements AuthService {}

class MockApi extends Mock implements NotesApi {}

const vault = VaultSummary(id: 'v1', name: 'Personal', role: Role.owner);
const other = VaultSummary(id: 'v2', name: 'Team', role: Role.editor);
const ideas = NoteMeta(id: 'n1', path: 'Ideas.md', title: 'Ideas', tags: [], version: 3, updatedAt: '', updatedBy: '');

void main() {
  late MockAuth auth;
  late MockApi api;

  setUp(() {
    auth = MockAuth();
    api = MockApi();
    when(() => auth.current).thenReturn(const SignedOut());
    when(() => api.tree(any())).thenAnswer((_) async => const Tree(folders: [], notes: [ideas]));
    when(() => api.tags(any())).thenAnswer((_) async => const []);
    when(() => api.backlinks(any(), any())).thenAnswer((_) async => const []);
    when(() => api.getNote('v1', 'n1')).thenAnswer((_) async => const Note(
          id: 'n1',
          path: 'Ideas.md',
          title: 'Ideas',
          tags: [],
          version: 3,
          updatedAt: '',
          updatedBy: '',
          body: 'hi',
        ));
    when(() => api.saveNote('v1', 'n1', 3, 'x')).thenThrow(ApiException(503, 'busy'));
  });

  Future<void> pump(WidgetTester tester, Widget home) async {
    tester.view.physicalSize = const Size(1400, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [authProvider.overrideWithValue(auth), apiProvider.overrideWithValue(api), rowMenuButtonsProvider.overrideWithValue(true)],
      retry: (_, _) => null,
      child: MaterialApp(home: home),
    ));
    await tester.pumpAndSettle();
  }

  Future<void> failSave(WidgetTester tester) async {
    await tester.tap(find.text('Ideas').first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('note-editor')), 'x');
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(find.text('Not saved — try again'), findsOneWidget);
  }

  Future<void> allVaults(WidgetTester tester) async {
    await tester.tap(find.byTooltip('Account'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('All libraries'));
    await tester.pumpAndSettle();
  }

  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
  }

  testWidgets('All vaults from the only vault asks before discarding a failed save', (tester) async {
    when(() => api.me()).thenAnswer((_) async => const Me(userId: 'u', email: 'a@x.y', name: 'Ana', vaults: [vault]));
    await pump(tester, const HomeScreen());
    await failSave(tester);
    await allVaults(tester);
    expect(find.text('Discard unsaved changes to Ideas?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await tester.pumpAndSettle();
    expect(find.text('x'), findsOneWidget);
    expect(find.text('Libraries'), findsNothing);

    await allVaults(tester);
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.text('Libraries'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('All vaults from a vault opened in the picker asks too', (tester) async {
    when(() => api.me())
        .thenAnswer((_) async => const Me(userId: 'u', email: 'a@x.y', name: 'Ana', vaults: [vault, other]));
    await pump(tester, const HomeScreen());
    await tester.tap(find.text('Personal'));
    await tester.pumpAndSettle();
    await failSave(tester);
    await allVaults(tester);
    expect(find.text('Discard unsaved changes to Ideas?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await tester.pumpAndSettle();
    expect(find.text('x'), findsOneWidget);

    await allVaults(tester);
    await tester.tap(find.text('Discard'));
    await tester.pumpAndSettle();
    expect(find.text('Libraries'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('Settings from the account menu shows the vault section to its owner', (tester) async {
    when(() => api.me()).thenAnswer((_) async => const Me(userId: 'u', email: 'a@x.y', name: 'Ana', vaults: [vault]));
    await pump(tester, const HomeScreen());
    await tester.tap(find.byTooltip('Account'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Settings'));
    await tester.pumpAndSettle();
    expect(find.text('Appearance'), findsOneWidget);
    expect(find.text('Library settings'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('Settings from the vault picker has no vault section', (tester) async {
    when(() => api.me())
        .thenAnswer((_) async => const Me(userId: 'u', email: 'a@x.y', name: 'Ana', vaults: [vault, other]));
    await pump(tester, const HomeScreen());
    await tester.tap(find.byTooltip('Account'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Settings'));
    await tester.pumpAndSettle();
    expect(find.text('Appearance'), findsOneWidget);
    expect(find.text('Library settings'), findsNothing);
  });
}
