import 'package:flutter/services.dart';
import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/auth/mobile_auth.dart';
import 'package:notes_app/auth/oauth.dart';

import 'helpers.dart';

class MockAppAuth extends Mock implements FlutterAppAuth {}

const config = AppConfig(apiBase: 'https://api.test', authDomain: 'auth.test', clientId: 'cid');

void main() {
  setUpAll(() => registerFallbackValue(AuthorizationTokenRequest('x', 'y', issuer: 'https://x')));

  test('request carries endpoints, scopes, redirect and identity_provider', () {
    final auth = MobileAuthService(config: config, client: MockClient((_) async => http.Response('', 500)), store: MemoryTokenStore());
    final r = auth.request();
    expect(r.clientId, 'cid');
    expect(r.redirectUrl, 'notes://callback');
    expect(r.scopes, ['openid', 'email', 'profile']);
    expect(r.additionalParameters, {'identity_provider': 'Google'});
    expect(r.serviceConfiguration!.authorizationEndpoint, 'https://auth.test/oauth2/authorize');
    expect(r.serviceConfiguration!.tokenEndpoint, 'https://auth.test/oauth2/token');
  });

  test('Apple request asks Cognito for SignInWithApple', () {
    final auth = MobileAuthService(config: config, client: MockClient((_) async => http.Response('', 500)), store: MemoryTokenStore());
    expect(auth.request(provider: IdentityProvider.apple).additionalParameters, {'identity_provider': 'SignInWithApple'});
  });

  test('signIn(provider: apple) sends the Apple request to AppAuth', () async {
    final appAuth = MockAppAuth();
    when(() => appAuth.authorizeAndExchangeCode(any())).thenAnswer((_) async => AuthorizationTokenResponse(
          'acc', 'ref', DateTime.utc(2026, 1, 1, 13), fakeJwt({'email': 'm@x', 'name': 'M'}), 'Bearer', null, null, null));
    final auth = MobileAuthService(
        config: config, client: MockClient((_) async => http.Response('', 500)), store: MemoryTokenStore(), appAuth: appAuth);
    await auth.signIn(provider: IdentityProvider.apple);
    final sent = verify(() => appAuth.authorizeAndExchangeCode(captureAny())).captured.single as AuthorizationTokenRequest;
    expect(sent.additionalParameters, {'identity_provider': 'SignInWithApple'});
  });

  test('signIn maps the AppAuth response', () async {
    final appAuth = MockAppAuth();
    final exp = DateTime.utc(2026, 1, 1, 13);
    when(() => appAuth.authorizeAndExchangeCode(any())).thenAnswer((_) async => AuthorizationTokenResponse(
          'acc', 'ref', exp, fakeJwt({'email': 'm@x', 'name': 'M'}), 'Bearer', null, null, null));
    final store = MemoryTokenStore();
    final auth = MobileAuthService(
        config: config, client: MockClient((_) async => http.Response('', 500)), store: store, appAuth: appAuth);
    await auth.signIn();
    expect(auth.current, isA<SignedIn>().having((s) => s.name, 'name', 'M'));
    expect(store.tokens!.refreshToken, 'ref');
    expect(store.tokens!.expiresAt, exp);
  });

  test('cancel surfaces as AuthException', () async {
    final appAuth = MockAppAuth();
    when(() => appAuth.authorizeAndExchangeCode(any()))
        .thenThrow(PlatformException(code: 'authorize_and_exchange_code_failed', message: 'User cancelled flow'));
    final auth = MobileAuthService(
        config: config, client: MockClient((_) async => http.Response('', 500)), store: MemoryTokenStore(), appAuth: appAuth);
    await expectLater(auth.signIn(), throwsA(isA<AuthException>()));
    expect(auth.current, isA<SignedOut>());
  });
}
