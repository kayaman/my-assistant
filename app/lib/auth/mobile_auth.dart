// Mobile sign-in (Android/iOS): AppAuth runs code + PKCE in a Custom Tab /
// ASWebAuthenticationSession and catches notes://callback. Refresh goes through the shared
// token-endpoint code in OAuthAuthService.
import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:flutter/services.dart';

import 'auth.dart';
import 'oauth.dart';
import 'tokens.dart';

class MobileAuthService extends OAuthAuthService {
  MobileAuthService({
    required super.config,
    required super.client,
    required super.store,
    super.now,
    this.appAuth = const FlutterAppAuth(),
  });

  final FlutterAppAuth appAuth;

  static const redirectUri = 'notes://callback';

  AuthorizationTokenRequest request({IdentityProvider provider = IdentityProvider.google}) => AuthorizationTokenRequest(
        config.clientId,
        redirectUri,
        serviceConfiguration: AuthorizationServiceConfiguration(
          authorizationEndpoint: authorizeEndpoint.toString(),
          tokenEndpoint: tokenEndpoint.toString(),
        ),
        scopes: scopes,
        additionalParameters: {'identity_provider': provider.cognitoName},
      );

  @override
  Future<Tokens> authorize(IdentityProvider provider) async {
    final AuthorizationTokenResponse res;
    try {
      res = await appAuth.authorizeAndExchangeCode(request(provider: provider));
    } on PlatformException catch (e) {
      throw AuthException(e.message ?? 'Sign-in was cancelled.');
    }
    final access = res.accessToken;
    if (access == null) throw const AuthException('Sign-in returned no access token.');
    return Tokens(
      accessToken: access,
      refreshToken: res.refreshToken,
      idToken: res.idToken,
      expiresAt: (res.accessTokenExpirationDateTime ?? now().add(const Duration(hours: 1))).toUtc(),
    );
  }
}
