// Desktop sign-in: authorization code + PKCE in the system browser, with the redirect
// caught by a one-shot listener on the loopback interface (RFC 8252 §7.3). Cognito has
// http://127.0.0.1:8765/callback registered, so the port is fixed.
import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../core/brand.dart';
import 'auth.dart';
import 'oauth.dart';
import 'pkce.dart';
import 'tokens.dart';

class DesktopAuthService extends OAuthAuthService {
  DesktopAuthService({
    required super.config,
    required super.client,
    required super.store,
    super.now,
    required this.launch,
    this.port = 8765,
    this.timeout = const Duration(minutes: 5),
    Random? random,
  }) : random = random ?? Random.secure();

  /// Opens a URL in the system browser (url_launcher in the app).
  final Future<bool> Function(Uri) launch;

  /// 0 binds an ephemeral port (tests).
  final int port;
  final Duration timeout;
  final Random random;

  String redirectUriFor(int port) => 'http://127.0.0.1:$port/callback';

  @visibleForTesting
  Uri authorizeUrl({
    required String redirectUri,
    required String challenge,
    required String state,
    IdentityProvider provider = IdentityProvider.google,
  }) {
    // Built by hand so scope is space-joined with '+', the form Cognito documents.
    final q = {
      'response_type': 'code',
      'client_id': config.clientId,
      'redirect_uri': redirectUri,
      'scope': scopes.join(' '),
      'code_challenge': challenge,
      'code_challenge_method': 'S256',
      'state': state,
      // Skip the Cognito provider chooser: go straight to the chosen provider.
      'identity_provider': provider.cognitoName,
    };
    return authorizeEndpoint.replace(
      query: q.entries.map((e) => '${e.key}=${Uri.encodeQueryComponent(e.value)}').join('&'),
    );
  }

  @override
  Future<Tokens> authorize(IdentityProvider provider) async {
    final verifier = codeVerifier(random);
    final state = randomState(random);
    final HttpServer server;
    try {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, port);
    } on SocketException catch (e) {
      throw AuthException('Port $port is busy (${e.osError?.message ?? e.message}). Close other sign-in windows and try again.');
    }
    try {
      final redirectUri = redirectUriFor(server.port);
      final url =
          authorizeUrl(redirectUri: redirectUri, challenge: codeChallenge(verifier), state: state, provider: provider);
      if (!await launch(url)) throw const AuthException('Could not open the browser.');
      final code = await _awaitCode(server, state).timeout(
        timeout,
        onTimeout: () => throw const AuthException('Sign-in timed out.'),
      );
      return await postToken({
        'grant_type': 'authorization_code',
        'client_id': config.clientId,
        'code': code,
        'redirect_uri': redirectUri,
        'code_verifier': verifier,
      });
    } finally {
      await server.close(force: true);
    }
  }

  Future<String> _awaitCode(HttpServer server, String state) async {
    await for (final req in server) {
      if (req.uri.path != '/callback') {
        req.response.statusCode = HttpStatus.notFound;
        await req.response.close();
        continue;
      }
      final q = req.uri.queryParameters;
      final String? error;
      if (q['state'] != state) {
        error = 'state mismatch';
      } else if (q['error'] != null) {
        error = q['error_description'] ?? q['error'];
      } else if ((q['code'] ?? '').isEmpty) {
        error = 'no authorization code';
      } else {
        error = null;
      }
      await _page(req, error == null);
      if (error != null) throw AuthException('Sign-in failed: $error.');
      return q['code']!;
    }
    throw const AuthException('Sign-in was cancelled.');
  }

  static Future<void> _page(HttpRequest req, bool ok) async {
    // Fixed text only: nothing from the query string is echoed into the page.
    final msg = ok ? 'Signed in to $brand. You can close this tab.' : 'Sign-in failed. Return to $brand and try again.';
    req.response
      ..statusCode = ok ? HttpStatus.ok : HttpStatus.badRequest
      ..headers.contentType = ContentType.html
      ..write('<!doctype html><meta charset="utf-8"><title>$brand</title>'
          '<body style="font-family:sans-serif;text-align:center;margin-top:20vh">'
          '<p>$msg</p></body>');
    await req.response.close();
  }
}
