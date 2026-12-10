import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/app.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/workspace_screen.dart';

class MockAuth extends Mock implements AuthService {}

class MockApi extends Mock implements NotesApi {}

const personal = VaultSummary(id: 'v1', name: 'Personal', role: Role.owner);
const team = VaultSummary(id: 'v2', name: 'Team', role: Role.editor);
const archive = VaultSummary(id: 'v3', name: 'Archive', role: Role.owner);

const deletedNotice = 'Your account was deleted.';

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
    when(() => auth.current).thenReturn(const SignedIn(email: 'Ana@X.y', name: 'Ana'));
    when(() => auth.signOut()).thenAnswer((_) async => states.add(const SignedOut()));
    when(() => auth.signOut(accountDeleted: true))
        .thenAnswer((_) async => states.add(const SignedOut(accountDeleted: true)));
    when(() => auth.signOut(reason: SignOutReason.expired)).thenAnswer((_) async {});
    when(
      () => api.me(),
    ).thenAnswer((_) async => const Me(userId: 'u', email: 'Ana@X.y', name: 'Ana', vaults: [personal, team, archive]));
  });
  tearDown(() => states.close());

  Widget app() => ProviderScope(
    overrides: [authProvider.overrideWithValue(auth), apiProvider.overrideWithValue(api)],
    retry: (_, _) => null,
    child: const NotesApp(),
  );

  Finder deleteButton() => find.ancestor(of: find.text('Delete account'), matching: find.bySubtype<FilledButton>());
  bool enabled(WidgetTester t) => t.widget<FilledButton>(deleteButton()).onPressed != null;

  Future<void> tapVisible(WidgetTester t, Finder f) async {
    await t.ensureVisible(f);
    await t.pumpAndSettle();
    await t.tap(f);
  }

  Future<void> openDeleteFlow(WidgetTester t) async {
    await t.tap(find.byTooltip('Account').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Delete account…'));
    await t.pumpAndSettle();
  }

  testWidgets('a deleted-account sign-out shows the notice on the sign-in screen', (t) async {
    when(() => auth.current).thenReturn(const SignedOut(accountDeleted: true));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('Sign in with Google'), findsOneWidget);
    expect(find.text(deletedNotice), findsOneWidget);
  });

  testWidgets('an ordinary sign-out shows no notice', (t) async {
    when(() => auth.current).thenReturn(const SignedOut());
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('Sign in with Google'), findsOneWidget);
    expect(find.text(deletedNotice), findsNothing);
  });

  testWidgets('AccountDeletedException elsewhere (another device) lands on the notice', (t) async {
    when(() => api.me()).thenAnswer((_) async {
      await auth.signOut(accountDeleted: true); // what HttpNotesApi does before throwing
      throw AccountDeletedException();
    });
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text(deletedNotice), findsOneWidget);
  });

  testWidgets('lists owned vaults to delete and shared vaults to leave; button needs the email', (t) async {
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await openDeleteFlow(t);

    expect(find.textContaining('deleted for everyone'), findsOneWidget);
    expect(find.text('Personal'), findsOneWidget);
    expect(find.text('Archive'), findsOneWidget);
    expect(find.text('Team'), findsOneWidget);
    // Owned vaults come before the shared ones.
    expect(t.getTopLeft(find.text('Archive')).dy, lessThan(t.getTopLeft(find.text('Team')).dy));
    expect(t.getTopLeft(find.text('Personal')).dy, lessThan(t.getTopLeft(find.text('Team')).dy));

    expect(enabled(t), isFalse);
    await t.enterText(find.byType(TextField), 'ana@x');
    await t.pump();
    expect(enabled(t), isFalse);
    await t.enterText(find.byType(TextField), '  ANA@x.Y ');
    await t.pump();
    expect(enabled(t), isTrue);
  });

  testWidgets('success deletes, signs out with the notice and leaves the open vault', (t) async {
    when(() => api.deleteAccount(any())).thenAnswer((_) async => ['v1', 'v3']);
    when(() => api.tree(any())).thenAnswer((_) async => const Tree(folders: [], notes: []));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await t.tap(find.text('Personal'));
    await t.pumpAndSettle();
    expect(find.byType(WorkspaceScreen), findsOneWidget);

    await openDeleteFlow(t);
    await t.enterText(find.byType(TextField), ' ana@x.y ');
    await t.pump();
    await tapVisible(t, deleteButton());
    await t.pumpAndSettle();

    verify(() => api.deleteAccount('ana@x.y')).called(1);
    verify(() => auth.signOut(accountDeleted: true)).called(1);
    expect(find.byType(WorkspaceScreen), findsNothing);
    expect(find.text('Sign in with Google'), findsOneWidget);
    expect(find.text(deletedNotice), findsOneWidget);
  });

  testWidgets('confirm_mismatch is shown inline and keeps the user signed in', (t) async {
    when(() => api.deleteAccount(any())).thenThrow(ApiException(400, 'confirm_mismatch'));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await openDeleteFlow(t);
    await t.enterText(find.byType(TextField), 'ana@x.y');
    await t.pump();
    await tapVisible(t, deleteButton());
    await t.pumpAndSettle();

    expect(find.textContaining("doesn't match"), findsOneWidget);
    expect(deleteButton(), findsOneWidget);
    verifyNever(() => auth.signOut(accountDeleted: true));
    verifyNever(() => auth.signOut());
  });

  testWidgets('other errors are inline with a retry', (t) async {
    var fail = true;
    when(() => api.deleteAccount(any())).thenAnswer((_) async {
      if (fail) throw ApiException(503, 'unavailable');
      return ['v1', 'v3'];
    });
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await openDeleteFlow(t);
    await t.enterText(find.byType(TextField), 'ana@x.y');
    await t.pump();
    await tapVisible(t, deleteButton());
    await t.pumpAndSettle();

    expect(find.textContaining('Couldn’t delete your account'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
    verifyNever(() => auth.signOut(accountDeleted: true));

    fail = false;
    await tapVisible(t, find.text('Try again'));
    await t.pumpAndSettle();
    verify(() => api.deleteAccount('ana@x.y')).called(2);
    expect(find.text(deletedNotice), findsOneWidget);
  });

  testWidgets('cancel goes back without deleting', (t) async {
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await openDeleteFlow(t);
    await tapVisible(t, find.text('Cancel'));
    await t.pumpAndSettle();
    expect(deleteButton(), findsNothing);
    expect(find.text('Personal'), findsOneWidget);
    verifyNever(() => api.deleteAccount(any()));
  });
}
