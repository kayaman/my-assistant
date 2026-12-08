// Auth contract. Cognito Hosted UI (Google only), authorization code + PKCE in the
// system browser (Google blocks embedded webviews). Registered callbacks (infra):
//   mobile  : notes://callback        logout notes://signout
//   desktop : http://127.0.0.1:8765/callback  (loopback listener on that fixed port)
// Tokens persist in flutter_secure_storage; the access token is the API Bearer.

/// Build-time config, from --dart-define (see app/run.sh).
class AppConfig {
  const AppConfig({required this.apiBase, required this.authDomain, required this.clientId});

  /// e.g. https://notes.magj.dev  (API lives under /api)
  final String apiBase;

  /// e.g. auth.notes.magj.dev
  final String authDomain;
  final String clientId;

  static const fromEnvironment = AppConfig(
    apiBase: String.fromEnvironment('API_BASE', defaultValue: 'https://notes.magj.dev'),
    authDomain: String.fromEnvironment('AUTH_DOMAIN', defaultValue: 'auth.notes.magj.dev'),
    clientId: String.fromEnvironment('CLIENT_ID'),
  );
}

sealed class AuthState {
  const AuthState();
}

class SignedOut extends AuthState {
  const SignedOut();
}

class SignedIn extends AuthState {
  const SignedIn({required this.email, required this.name});
  final String email;
  final String name;
}

abstract interface class AuthService {
  /// Current state; emits on every change.
  Stream<AuthState> get states;
  AuthState get current;

  /// Restore a persisted session at startup (refreshing if needed).
  Future<void> restore();

  /// Opens the system browser; completes when signed in. Throws on cancel/failure.
  Future<void> signIn();
  Future<void> signOut();

  /// A valid access token, refreshed when within 60 s of expiry; null when signed out.
  Future<String?> accessToken();

  /// Force a refresh after a 401; returns false (and signs out) if refresh fails.
  Future<bool> refresh();
}
