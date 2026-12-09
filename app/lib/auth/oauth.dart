// Shared Cognito OAuth logic: token persistence, refresh, id_token claims, state stream.
// Platform subclasses only implement [OAuthAuthService.authorize] (the browser step).
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'auth.dart';
import 'token_store.dart';
import 'tokens.dart';

/// Sign-in failed or was cancelled; [message] is shown on the sign-in screen.
class AuthException implements Exception {
  const AuthException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// The token endpoint answered 4xx: the refresh token is no longer valid.
class _Rejected implements Exception {}

const scopes = ['openid', 'email', 'profile'];

abstract class OAuthAuthService implements AuthService {
  OAuthAuthService({
    required this.config,
    required this.client,
    required this.store,
    DateTime Function()? now,
    this.tokenTimeout = const Duration(seconds: 30),
  }) : now = now ?? DateTime.now;

  final AppConfig config;
  final http.Client client;
  final TokenStore store;
  final DateTime Function() now;

  /// Limit for one /oauth2/token request, so a half-open connection cannot hang every
  /// API call waiting on a refresh.
  final Duration tokenTimeout;

  final _states = StreamController<AuthState>.broadcast();
  AuthState _current = const SignedOut();
  Tokens? _tokens;
  Future<bool>? _refreshing;

  /// Refresh when the access token has less than this left.
  static const refreshMargin = Duration(seconds: 60);

  Uri get tokenEndpoint => Uri.https(config.authDomain, '/oauth2/token');
  Uri get authorizeEndpoint => Uri.https(config.authDomain, '/oauth2/authorize');

  /// Runs the browser step for [provider] and returns a fresh token set. Throws [AuthException].
  @protected
  Future<Tokens> authorize(IdentityProvider provider);

  @override
  Stream<AuthState> get states => _states.stream;

  @override
  AuthState get current => _current;

  void _set(AuthState s) {
    _current = s;
    _states.add(s);
  }

  Future<void> _adopt(Tokens t) async {
    _tokens = t;
    await store.write(t);
    final c = IdClaims.parse(t.idToken);
    _set(SignedIn(email: c.email, name: c.name));
  }

  bool get _nearExpiry => _tokens!.expiresAt.difference(now().toUtc()) < refreshMargin;

  @override
  Future<void> restore() async {
    final t = await store.read();
    if (t == null) return;
    _tokens = t;
    if (_nearExpiry) {
      try {
        await _refreshOnce(); // emits SignedIn
        return;
      } on _Rejected {
        await signOut(reason: SignOutReason.expired);
        return;
      } catch (_) {
        // Offline at startup: keep the session; the next accessToken() retries.
      }
    }
    final c = IdClaims.parse(_tokens!.idToken);
    _set(SignedIn(email: c.email, name: c.name));
  }

  @override
  Future<void> signIn({IdentityProvider provider = IdentityProvider.google}) async =>
      _adopt(await authorize(provider));

  @override
  Future<void> signOut({bool accountDeleted = false, SignOutReason reason = SignOutReason.user}) async {
    // Local only: the Cognito session cookie survives, so the next sign-in is one click.
    _tokens = null;
    await store.clear();
    final next = SignedOut(accountDeleted: accountDeleted, reason: reason);
    final c = _current;
    // Emit on leaving SignedIn, or when the reason says more (user < expired < account
    // deleted); never drop a notice already shown.
    if (c is! SignedOut || next.reason.index > c.reason.index) _set(next);
  }

  @override
  Future<String?> accessToken() async {
    if (_tokens == null) return null;
    if (_nearExpiry && !await refresh()) return null;
    return _tokens?.accessToken;
  }

  @override
  Future<bool> refresh() {
    // Concurrent callers (several 401s at once) share one token request.
    return _refreshing ??= () async {
      try {
        await _refreshOnce();
        return true;
      } on _Rejected {
        // The token endpoint refused the refresh token: the session is over.
        await signOut(reason: SignOutReason.expired);
        return false;
      } finally {
        _refreshing = null;
      }
    }();
  }

  Future<void> _refreshOnce() async {
    final old = _tokens;
    final rt = old?.refreshToken;
    if (old == null || rt == null) throw _Rejected();
    final fresh = await postToken({'grant_type': 'refresh_token', 'client_id': config.clientId, 'refresh_token': rt});
    await _adopt(fresh.mergedWith(old));
  }

  /// POST to /oauth2/token as a public client (no secret). 4xx -> [_Rejected] for refresh
  /// callers; other failures throw [AuthException].
  @protected
  Future<Tokens> postToken(Map<String, String> form) async {
    // post() form-encodes and sets the content type. A timeout is an ordinary error, so a
    // refresh keeps the session (see [refresh]).
    final res = await client.post(tokenEndpoint, body: form).timeout(tokenTimeout);
    if (res.statusCode >= 400 && res.statusCode < 500) {
      if (form['grant_type'] == 'refresh_token') throw _Rejected();
      throw AuthException('Sign-in was rejected (${_errorCode(res)}).');
    }
    if (res.statusCode != 200) throw AuthException('The sign-in server answered ${res.statusCode}.');
    return Tokens.fromTokenResponse(jsonDecode(res.body) as Map<String, dynamic>, now());
  }

  static String _errorCode(http.Response res) {
    try {
      return (jsonDecode(res.body) as Map)['error'] as String? ?? '${res.statusCode}';
    } catch (_) {
      return '${res.statusCode}';
    }
  }
}
