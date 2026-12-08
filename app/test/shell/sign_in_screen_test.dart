import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/shell/sign_in_screen.dart';

class MockAuth extends Mock implements AuthService {}

const off = AppConfig(apiBase: 'https://api.test', authDomain: 'auth.test', clientId: 'cid');
const on = AppConfig(apiBase: 'https://api.test', authDomain: 'auth.test', clientId: 'cid', appleEnabled: true);

void main() {
  late MockAuth auth;

  setUpAll(() => registerFallbackValue(IdentityProvider.google));

  setUp(() {
    auth = MockAuth();
    when(() => auth.signIn(provider: any(named: 'provider'))).thenAnswer((_) async {});
  });

  Widget screen(AppConfig config) => ProviderScope(
        overrides: [authProvider.overrideWithValue(auth), configProvider.overrideWithValue(config)],
        child: const MaterialApp(home: SignInScreen()),
      );

  double top(WidgetTester t, String text) => t.getTopLeft(find.text(text)).dy;

  testWidgets('Apple is hidden by default', (t) async {
    await t.pumpWidget(screen(off));
    expect(find.text('Sign in with Google'), findsOneWidget);
    expect(find.text('Sign in with Apple'), findsNothing);
  });

  testWidgets('appleEnabled shows Apple; tapping it signs in with Apple', (t) async {
    await t.pumpWidget(screen(on));
    expect(find.text('Sign in with Apple'), findsOneWidget);
    await t.tap(find.text('Sign in with Apple'));
    await t.pump();
    verify(() => auth.signIn(provider: IdentityProvider.apple)).called(1);
  });

  testWidgets('Google still signs in with Google when Apple is shown', (t) async {
    await t.pumpWidget(screen(on));
    await t.tap(find.text('Sign in with Google'));
    await t.pump();
    verify(() => auth.signIn(provider: IdentityProvider.google)).called(1);
  });

  testWidgets(
    'Apple sits above Google on Apple platforms',
    (t) async {
      await t.pumpWidget(screen(on));
      expect(top(t, 'Sign in with Apple'), lessThan(top(t, 'Sign in with Google')));
    },
    variant: const TargetPlatformVariant({TargetPlatform.iOS, TargetPlatform.macOS}),
  );

  testWidgets(
    'Apple sits below Google elsewhere',
    (t) async {
      await t.pumpWidget(screen(on));
      expect(top(t, 'Sign in with Apple'), greaterThan(top(t, 'Sign in with Google')));
    },
    variant: const TargetPlatformVariant({TargetPlatform.android, TargetPlatform.linux, TargetPlatform.windows}),
  );
}
