import 'dart:convert';

/// The Cognito token set. The access token is the API Bearer.
class Tokens {
  const Tokens({required this.accessToken, this.refreshToken, this.idToken, required this.expiresAt});
  final String accessToken;
  final String? refreshToken;
  final String? idToken;

  /// When [accessToken] expires (UTC).
  final DateTime expiresAt;

  /// From a /oauth2/token JSON response. A refresh response carries no refresh_token;
  /// callers keep the old one via [mergedWith].
  factory Tokens.fromTokenResponse(Map<String, dynamic> j, DateTime now) => Tokens(
        accessToken: j['access_token'] as String,
        refreshToken: j['refresh_token'] as String?,
        idToken: j['id_token'] as String?,
        expiresAt: now.toUtc().add(Duration(seconds: (j['expires_in'] as num? ?? 3600).toInt())),
      );

  /// This (fresh) set, falling back to [old]'s refresh and id tokens when absent.
  Tokens mergedWith(Tokens old) => Tokens(
        accessToken: accessToken,
        refreshToken: refreshToken ?? old.refreshToken,
        idToken: idToken ?? old.idToken,
        expiresAt: expiresAt,
      );

  Map<String, dynamic> toJson() => {
        'accessToken': accessToken,
        'refreshToken': refreshToken,
        'idToken': idToken,
        'expiresAt': expiresAt.toUtc().toIso8601String(),
      };

  factory Tokens.fromJson(Map<String, dynamic> j) => Tokens(
        accessToken: j['accessToken'] as String,
        refreshToken: j['refreshToken'] as String?,
        idToken: j['idToken'] as String?,
        expiresAt: DateTime.parse(j['expiresAt'] as String),
      );
}

/// Display claims from the id_token payload.
///
/// The signature is deliberately not verified: the token came straight from Cognito's
/// token endpoint over TLS, and these claims only label the UI. The API verifies the
/// access token on every request, which is what actually authorizes anything.
class IdClaims {
  const IdClaims({required this.email, required this.name});
  final String email;
  final String name;

  static const empty = IdClaims(email: '', name: '');

  static IdClaims parse(String? idToken) {
    final parts = idToken?.split('.') ?? const [];
    if (parts.length < 2) return empty;
    try {
      final payload = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))));
      if (payload is! Map) return empty;
      final email = payload['email'] as String? ?? '';
      var name = payload['name'] as String? ?? '';
      if (name.isEmpty) {
        name = [payload['given_name'], payload['family_name']].whereType<String>().join(' ').trim();
      }
      return IdClaims(email: email, name: name.isEmpty ? email : name);
    } catch (_) {
      return empty;
    }
  }
}
