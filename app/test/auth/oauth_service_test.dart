import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/auth/desktop_auth.dart';
import 'package:notes_app/auth/oauth.dart';
import 'package:notes_app/auth/tokens.dart';

import 'helpers.dart';

const config = AppConfig(apiBase: 'https://api.test', authDomain: 'auth.test', clientId: 'cid');

/// OAuthAuthService with a canned authorize step, to test the shared token logic.
class FakeAuth extends OAuthAuthService {
  FakeAuth({required super.client, required super.store, required super.now, super.tokenTimeout}) : super(config: config);
  Tokens? next;
  final providers = <IdentityProvider>[];
  @override
  Future<Tokens> authorize(IdentityProvider provider) async {
    providers.add(provider);
    return next ?? (throw const AuthException('cancelled'));
  }
}

String tokenJson({String access = 'a2', String? refresh, String? id, int expiresIn = 3600}) {
  final parts = [
    '"access_token":"$access"',
    '"expires_in":$expiresIn',
    '"token_type":"Bearer"',
    if (refresh != null) '"refresh_token":"$refresh"',
    if (id != null) '"id_token":"$id"',
  ];
  return '{${parts.join(',')}}';
}

void main() {
  final idToken = fakeJwt({'email': 'ana@x.y', 'name': 'Ana'});
  late DateTime now;
  late MemoryTokenStore store;
  late List<http.Request> requests;

  setUp(() {
    now = DateTime.utc(2026, 1, 1, 12);
    store = MemoryTokenStore();
    requests = [];
  });

  MockClient tokenEndpoint(http.Response Function(http.Request r) h) => MockClient((r) async {
        requests.add(r);
        return h(r);
      });

  group('shared token logic', () {
    test('signIn persists tokens and emits SignedIn with id_token claims', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      auth.next = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      final states = <AuthState>[];
      final sub = auth.states.listen(states.add);
      await auth.signIn();
      await Future<void>.delayed(Duration.zero);
      expect(auth.current, isA<SignedIn>().having((s) => s.email, 'email', 'ana@x.y').having((s) => s.name, 'name', 'Ana'));
      expect(states.single, isA<SignedIn>());
      expect(store.tokens!.accessToken, 'a1');
      expect(await auth.accessToken(), 'a1');
      expect(requests, isEmpty);
      await sub.cancel();
    });

    test('accessToken refreshes within 60 s of expiry; keeps old refresh token', () async {
      final auth = FakeAuth(
        client: tokenEndpoint((_) => http.Response(tokenJson(access: 'a2', id: idToken), 200)),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(seconds: 59)));
      await auth.restore();
      expect(await auth.accessToken(), 'a2');
      final r = requests.single;
      expect(r.url.toString(), 'https://auth.test/oauth2/token');
      expect(r.headers['content-type'], startsWith('application/x-www-form-urlencoded'));
      expect(r.bodyFields, {'grant_type': 'refresh_token', 'client_id': 'cid', 'refresh_token': 'r1'});
      expect(store.tokens!.refreshToken, 'r1');
      expect(store.tokens!.accessToken, 'a2');
    });

    test('accessToken does not refresh with more than 60 s left', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(seconds: 120)));
      await auth.restore();
      expect(await auth.accessToken(), 'a1');
      expect(requests, isEmpty);
    });

    test('concurrent refreshes share one request', () async {
      final auth = FakeAuth(
        client: tokenEndpoint((_) => http.Response(tokenJson(refresh: 'r2'), 200)),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now);
      await auth.restore();
      requests.clear();
      final results = await Future.wait([auth.refresh(), auth.refresh(), auth.accessToken()]);
      expect(results, [true, true, 'a2']);
      expect(requests, hasLength(1));
      expect(store.tokens!.refreshToken, 'r2');
    });

    test('rejected refresh signs out and clears storage', () async {
      final auth = FakeAuth(
        client: tokenEndpoint((_) => http.Response('{"error":"invalid_grant"}', 400)),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      expect(auth.current, isA<SignedIn>());
      expect(await auth.refresh(), isFalse);
      // Involuntary: the offline copy (unsent edits) must survive it.
      expect(auth.current, isA<SignedOut>().having((s) => s.reason, 'reason', SignOutReason.expired));
      expect(store.tokens, isNull);
      expect(await auth.accessToken(), isNull);
    });

    test('refresh failing offline keeps the session and throws an ordinary error', () async {
      final auth = FakeAuth(
        client: MockClient((_) async => throw const SocketException('offline')),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      final states = <AuthState>[];
      final sub = auth.states.listen(states.add);
      await expectLater(auth.refresh(), throwsA(isA<SocketException>()));
      expect(auth.current, isA<SignedIn>());
      expect(store.tokens!.refreshToken, 'r1');
      // Near expiry, accessToken() fails the same way instead of returning null.
      now = now.add(const Duration(minutes: 59, seconds: 30));
      await expectLater(auth.accessToken(), throwsA(isA<SocketException>()));
      expect(auth.current, isA<SignedIn>());
      expect(store.tokens, isNotNull);
      await Future<void>.delayed(Duration.zero);
      expect(states, isEmpty);
      await sub.cancel();
    });

    test('a token endpoint that never answers times out and keeps the session', () async {
      final auth = FakeAuth(
        client: MockClient((_) => Completer<http.Response>().future),
        store: store,
        now: () => now,
        tokenTimeout: const Duration(milliseconds: 50),
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      await expectLater(auth.refresh(), throwsA(isA<TimeoutException>()));
      expect(auth.current, isA<SignedIn>());
      expect(store.tokens, isNotNull);
    });

    test('token endpoint timeout defaults to 30 s', () {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      expect(auth.tokenTimeout, const Duration(seconds: 30));
    });

    test('refresh with a 5xx from the token endpoint keeps the session', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 503)), store: store, now: () => now);
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      await expectLater(auth.refresh(), throwsA(isA<AuthException>()));
      expect(auth.current, isA<SignedIn>());
      expect(store.tokens, isNotNull);
    });

    test('accessToken near expiry with invalid_grant signs out and returns null', () async {
      final auth = FakeAuth(
        client: tokenEndpoint((_) => http.Response('{"error":"invalid_grant"}', 400)),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      now = now.add(const Duration(minutes: 59, seconds: 30));
      expect(await auth.accessToken(), isNull);
      expect(auth.current, isA<SignedOut>().having((s) => s.reason, 'reason', SignOutReason.expired));
      expect(store.tokens, isNull);
    });

    test('restore with a rejected refresh token ends the session as expired', () async {
      final auth = FakeAuth(
        client: tokenEndpoint((_) => http.Response('{"error":"invalid_grant"}', 400)),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now);
      await auth.restore();
      expect(auth.current, isA<SignedOut>().having((s) => s.reason, 'reason', SignOutReason.expired));
      expect(store.tokens, isNull);
    });

    test('restore with nothing stored stays signed out', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      await auth.restore();
      expect(auth.current, isA<SignedOut>());
    });

    test('restore keeps the session when the refresh fails offline', () async {
      final auth = FakeAuth(
        client: MockClient((_) async => throw const SocketException('offline')),
        store: store,
        now: () => now,
      );
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now);
      await auth.restore();
      expect(auth.current, isA<SignedIn>());
      expect(store.tokens, isNotNull);
    });

    test('signIn defaults to Google and passes the chosen provider to authorize', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      Tokens t() => Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      auth.next = t();
      await auth.signIn();
      auth.next = t();
      await auth.signIn(provider: IdentityProvider.apple);
      expect(auth.providers, [IdentityProvider.google, IdentityProvider.apple]);
    });

    test('Cognito identity_provider names', () {
      expect(IdentityProvider.google.cognitoName, 'Google');
      expect(IdentityProvider.apple.cognitoName, 'SignInWithApple');
    });

    test('AppConfig: Apple is off unless enabled', () {
      expect(config.appleEnabled, isFalse);
      expect(AppConfig.fromEnvironment.appleEnabled, isFalse);
      expect(const AppConfig(apiBase: 'a', authDomain: 'b', clientId: 'c', appleEnabled: true).appleEnabled, isTrue);
    });

    test('signOut clears tokens and emits SignedOut', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      await auth.signOut();
      expect(auth.current, isA<SignedOut>().having((s) => s.reason, 'reason', SignOutReason.user));
      expect(store.tokens, isNull);
      expect(await auth.accessToken(), isNull);
    });

    test('signOut(accountDeleted) carries the notice, adds it when already signed out, never drops it', () async {
      final auth = FakeAuth(client: tokenEndpoint((_) => http.Response('', 500)), store: store, now: () => now);
      store.tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      await auth.restore();
      await auth.signOut();
      expect(auth.current, isA<SignedOut>().having((s) => s.accountDeleted, 'accountDeleted', isFalse));
      await auth.signOut(accountDeleted: true);
      expect(auth.current, isA<SignedOut>().having((s) => s.accountDeleted, 'accountDeleted', isTrue));
      await auth.signOut();
      expect(auth.current, isA<SignedOut>().having((s) => s.accountDeleted, 'accountDeleted', isTrue));
    });
  });

  group('desktop loopback flow', () {
    DesktopAuthService desktop(Future<bool> Function(Uri) launch, {Duration timeout = const Duration(seconds: 5)}) =>
        DesktopAuthService(
          config: config,
          client: tokenEndpoint((_) => http.Response(tokenJson(access: 'acc', refresh: 'ref', id: idToken), 200)),
          store: store,
          now: () => now,
          launch: launch,
          port: 0,
          timeout: timeout,
        );

    /// Simulates the browser following Cognito's redirect back to the loopback listener.
    Future<HttpClientResponse> hitCallback(Uri authorizeUrl, Map<String, String> params) async {
      final redirect = Uri.parse(authorizeUrl.queryParameters['redirect_uri']!);
      final c = HttpClient();
      try {
        final req = await c.getUrl(redirect.replace(queryParameters: params));
        return await req.close();
      } finally {
        c.close();
      }
    }

    test('authorize URL params, callback, code exchange', () async {
      late Uri opened;
      final browser = Completer<int>();
      final auth = desktop((u) async {
        opened = u;
        hitCallback(u, {'code': 'the-code', 'state': u.queryParameters['state']!})
            .then((r) => browser.complete(r.statusCode));
        return true;
      });
      await auth.signIn();

      expect(opened.scheme, 'https');
      expect(opened.host, 'auth.test');
      expect(opened.path, '/oauth2/authorize');
      final q = opened.queryParameters;
      expect(q['response_type'], 'code');
      expect(q['client_id'], 'cid');
      expect(q['scope'], 'openid email profile');
      expect(opened.query, contains('scope=openid+email+profile'));
      expect(q['code_challenge_method'], 'S256');
      expect(q['code_challenge'], matches(RegExp(r'^[A-Za-z0-9\-_]{43}$')));
      expect(q['state'], isNotEmpty);
      expect(q['identity_provider'], 'Google');
      expect(q['redirect_uri'], matches(RegExp(r'^http://127\.0\.0\.1:\d+/callback$')));
      expect(await browser.future, 200);

      final ex = requests.single;
      expect(ex.url.toString(), 'https://auth.test/oauth2/token');
      final f = ex.bodyFields;
      expect(f['grant_type'], 'authorization_code');
      expect(f['client_id'], 'cid');
      expect(f['code'], 'the-code');
      expect(f['redirect_uri'], q['redirect_uri']);
      expect(f['code_verifier'], hasLength(greaterThanOrEqualTo(43)));
      expect(f.containsKey('client_secret'), isFalse);

      expect(auth.current, isA<SignedIn>().having((s) => s.email, 'email', 'ana@x.y'));
      expect(store.tokens!.refreshToken, 'ref');
    });

    test('authorize URL uses SignInWithApple when Apple is chosen, Google by default', () {
      final auth = DesktopAuthService(config: config, client: MockClient((_) async => http.Response('', 500)), store: store, launch: (_) async => true);
      final g = auth.authorizeUrl(redirectUri: auth.redirectUriFor(8765), challenge: 'c', state: 's');
      expect(g.queryParameters['identity_provider'], 'Google');
      final a = auth.authorizeUrl(
          redirectUri: auth.redirectUriFor(8765), challenge: 'c', state: 's', provider: IdentityProvider.apple);
      expect(a.queryParameters['identity_provider'], 'SignInWithApple');
    });

    test('signIn with Apple opens the Apple authorize URL', () async {
      late Uri opened;
      final auth = desktop((u) async {
        opened = u;
        hitCallback(u, {'code': 'the-code', 'state': u.queryParameters['state']!});
        return true;
      });
      await auth.signIn(provider: IdentityProvider.apple);
      expect(opened.queryParameters['identity_provider'], 'SignInWithApple');
    });

    test('default redirect uri uses port 8765', () {
      final auth = DesktopAuthService(config: config, client: MockClient((_) async => http.Response('', 500)), store: store, launch: (_) async => true);
      final u = auth.authorizeUrl(redirectUri: auth.redirectUriFor(8765), challenge: 'c', state: 's');
      expect(u.queryParameters['redirect_uri'], 'http://127.0.0.1:8765/callback');
    });

    test('callback with wrong state is rejected, no exchange', () async {
      final browser = Completer<int>();
      final auth = desktop((u) async {
        hitCallback(u, {'code': 'c', 'state': 'forged'}).then((r) => browser.complete(r.statusCode));
        return true;
      });
      await expectLater(auth.signIn(), throwsA(isA<AuthException>()));
      expect(await browser.future, 400);
      expect(requests, isEmpty);
      expect(auth.current, isA<SignedOut>());
    });

    test('error from the authorization server is surfaced', () async {
      final auth = desktop((u) async {
        hitCallback(u, {'error': 'access_denied', 'state': u.queryParameters['state']!});
        return true;
      });
      await expectLater(auth.signIn(), throwsA(isA<AuthException>().having((e) => e.message, 'm', contains('access_denied'))));
    });

    test('times out when the browser never comes back', () async {
      final auth = desktop((_) async => true, timeout: const Duration(milliseconds: 100));
      await expectLater(auth.signIn(), throwsA(isA<AuthException>()));
    });

    test('fails when the browser cannot be opened', () async {
      final auth = desktop((_) async => false);
      await expectLater(auth.signIn(), throwsA(isA<AuthException>()));
    });
  });
}
