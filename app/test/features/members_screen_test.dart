import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/sharing/members_screen.dart';
import 'package:notes_app/providers.dart';

import 'helpers.dart';

const owner = Member(memberKey: 'u-own', userId: 'u-own', email: 'own@x.com', name: 'Olga Owner', role: Role.owner, status: 'active');
const ed = Member(memberKey: 'u-ed', userId: 'u-ed', email: 'ed@x.com', name: 'Ed Editor', role: Role.editor, status: 'active');
const vi = Member(memberKey: 'u-vi', userId: 'u-vi', email: 'vi@x.com', name: 'Vi Viewer', role: Role.viewer, status: 'active');
const inv = Member(memberKey: 'invite:new@x.com', email: 'new@x.com', role: Role.viewer, status: 'invited');

Me me(String id) => Me(userId: id, email: '$id@x.com', name: id, vaults: const []);

void main() {
  late MockApi api;
  var meCalls = 0;

  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    meCalls = 0;
    when(() => api.members('v1')).thenAnswer((_) async => [owner, ed, vi, inv]);
  });

  Future<void> pump(WidgetTester tester, VaultSummary vault, String myId, {bool pushed = false}) => pumpScreen(
        tester,
        api,
        MembersScreen(vault: vault),
        pushed: pushed,
        overrides: [
          meProvider.overrideWith((ref) async {
            meCalls++;
            return me(myId);
          }),
        ],
      ).then((_) => tester.pumpAndSettle());

  testWidgets('lists members in server order with role and invited badge', (tester) async {
    await pump(tester, viewerVault, 'u-vi');
    final rows = tester.widgetList<ListTile>(find.byType(ListTile)).map((t) => t.key).toList();
    expect(rows, const [
      ValueKey('member-u-own'),
      ValueKey('member-u-ed'),
      ValueKey('member-u-vi'),
      ValueKey('member-invite:new@x.com'),
    ]);
    expect(find.text('Invited'), findsOneWidget);
    expect(find.text('Vi Viewer (you)'), findsOneWidget);
    expect(find.text('Owner'), findsOneWidget);
    expect(find.text('Editor'), findsOneWidget);
  });

  testWidgets('owner sees invite, role dropdowns and remove; owner row is locked', (tester) async {
    await pump(tester, ownerVault, 'u-own');
    expect(find.text('Invite'), findsOneWidget);
    expect(find.text('Leave library'), findsNothing);
    expect(find.byType(DropdownButton<Role>), findsNWidgets(3));
    expect(find.byTooltip('Remove Ed Editor'), findsOneWidget);
    expect(find.byTooltip('Remove new@x.com'), findsOneWidget);
    final ownerRow = find.byKey(const ValueKey('member-u-own'));
    expect(find.descendant(of: ownerRow, matching: find.byType(DropdownButton<Role>)), findsNothing);
    expect(find.descendant(of: ownerRow, matching: find.byType(IconButton)), findsNothing);
    expect(find.descendant(of: ownerRow, matching: find.text('Owner')), findsOneWidget);
  });

  testWidgets('owner changes a role and the list reloads', (tester) async {
    when(() => api.changeRole('v1', 'u-ed', Role.viewer)).thenAnswer((_) async => ed);
    await pump(tester, ownerVault, 'u-own');
    await tester.tap(find.byKey(const ValueKey('role-u-ed')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Viewer').last);
    await tester.pumpAndSettle();
    verify(() => api.changeRole('v1', 'u-ed', Role.viewer)).called(1);
    verify(() => api.members('v1')).called(2);
  });

  testWidgets('owner removes a member after confirming', (tester) async {
    when(() => api.removeMember('v1', 'u-vi')).thenAnswer((_) async {});
    await pump(tester, ownerVault, 'u-own');
    await tester.tap(find.byTooltip('Remove Vi Viewer'));
    await tester.pumpAndSettle();
    expect(find.text('Remove access?'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();
    verify(() => api.removeMember('v1', 'u-vi')).called(1);
  });

  testWidgets('viewer sees a read-only list and only Leave', (tester) async {
    await pump(tester, viewerVault, 'u-vi');
    expect(find.text('Invite'), findsNothing);
    expect(find.byType(DropdownButton<Role>), findsNothing);
    expect(find.byType(IconButton), findsNothing);
    expect(find.text('Leave library'), findsOneWidget);
  });

  testWidgets('leaving removes self, refreshes me and pops to the first route', (tester) async {
    when(() => api.removeMember('v1', 'u-vi')).thenAnswer((_) async {});
    await pump(tester, viewerVault, 'u-vi', pushed: true);
    final before = meCalls;
    await tester.tap(find.text('Leave library'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Leave library'));
    await tester.pumpAndSettle();
    verify(() => api.removeMember('v1', 'u-vi')).called(1);
    expect(find.byType(MembersScreen), findsNothing);
    expect(find.text('launch'), findsOneWidget);
    // meProvider was invalidated: the next read fetches again instead of the cached value.
    final container = ProviderScope.containerOf(tester.element(find.text('launch')));
    await container.read(meProvider.future);
    expect(meCalls, before + 1);
  });

  group('invite dialog', () {
    Future<void> openAndSubmit(WidgetTester tester, String email) async {
      await tester.tap(find.text('Invite'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('invite-email')), email);
      await tester.tap(find.text('Send invite'));
      await tester.pumpAndSettle();
    }

    testWidgets('rejects a malformed email without calling the API', (tester) async {
      await pump(tester, ownerVault, 'u-own');
      await openAndSubmit(tester, 'not-an-email');
      expect(find.text('That doesn’t look like an email address.'), findsOneWidget);
      verifyNever(() => api.invite(any(), any(), any()));
    });

    testWidgets('409 already_member is shown inline', (tester) async {
      when(() => api.invite('v1', 'ed@x.com', Role.editor)).thenThrow(ApiException(409, 'already_member'));
      await pump(tester, ownerVault, 'u-own');
      await openAndSubmit(tester, 'ed@x.com');
      expect(find.textContaining('already has access'), findsOneWidget);
      expect(find.byType(AlertDialog), findsOneWidget);
    });

    testWidgets('400 invalid_email is shown inline', (tester) async {
      when(() => api.invite(any(), any(), any())).thenThrow(ApiException(400, 'invalid_email'));
      await pump(tester, ownerVault, 'u-own');
      await openAndSubmit(tester, 'odd@x.co');
      expect(find.text('That doesn’t look like an email address.'), findsOneWidget);
    });

    testWidgets('success with chosen role closes and reloads', (tester) async {
      when(() => api.invite('v1', 'pat@x.com', Role.viewer)).thenAnswer(
        (_) async => const Member(memberKey: 'invite:pat@x.com', email: 'pat@x.com', role: Role.viewer, status: 'invited'),
      );
      await pump(tester, ownerVault, 'u-own');
      await tester.tap(find.text('Invite'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('invite-email')), ' pat@x.com ');
      await tester.tap(find.byKey(const Key('invite-role')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Viewer').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Send invite'));
      await tester.pumpAndSettle();
      verify(() => api.invite('v1', 'pat@x.com', Role.viewer)).called(1);
      expect(find.byType(AlertDialog), findsNothing);
      verify(() => api.members('v1')).called(2);
    });
  });

  testWidgets('a role change that finishes after leaving the screen throws nothing', (tester) async {
    final done = Completer<Member>();
    when(() => api.changeRole('v1', 'u-ed', Role.viewer)).thenAnswer((_) => done.future);
    await pump(tester, ownerVault, 'u-own', pushed: true);
    await tester.tap(find.byKey(const ValueKey('role-u-ed')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Viewer').last);
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    done.complete(ed);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  testWidgets('a removal that finishes after leaving the screen throws nothing', (tester) async {
    final done = Completer<void>();
    when(() => api.removeMember('v1', 'u-vi')).thenAnswer((_) => done.future);
    await pump(tester, ownerVault, 'u-own', pushed: true);
    await tester.tap(find.byTooltip('Remove Vi Viewer'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pump();
    await tester.pageBack();
    await tester.pumpAndSettle();
    done.complete();
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
