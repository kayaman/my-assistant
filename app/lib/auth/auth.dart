// Auth contract. Cognito Hosted UI (Google, and Sign in with Apple when the build enables
// it), authorization code + PKCE in the system browser (Google blocks embedded webviews). Registered callbacks (infra):
//   mobile  : notes://callback        logout notes://signout
//   desktop : http://127.0.0.1:8765/callback  (loopback listener on that fixed port)
// Tokens persist in a 0600 JSON file in the app support dir (lib/auth/token_store.dart:
// flutter_secure_storage needs libsecret to build on Linux); the access token is the API Bearer.

/// Build-time config, from --dart-define (see app/run.sh).
class AppConfig {
  const AppConfig({required this.apiBase, required this.authDomain, required this.clientId, this.appleEnabled = false});

  /// e.g. https://assistant-mcp.com  (API lives under /api)
  final String apiBase;

  /// e.g. auth.assistant-mcp.com
  final String authDomain;
  final String clientId;

  /// Offer "Sign in with Apple" (--dart-define=APPLE_ENABLED=true). Off by default: it only
  /// works once the user pool has the SignInWithApple identity provider configured.
  final bool appleEnabled;

  static const fromEnvironment = AppConfig(
    apiBase: String.fromEnvironment('API_BASE', defaultValue: 'https://assistant-mcp.com'),
    authDomain: String.fromEnvironment('AUTH_DOMAIN', defaultValue: 'auth.assistant-mcp.com'),
    // Public client id (no secret), not sensitive. Default: prod.
    clientId: String.fromEnvironment('CLIENT_ID', defaultValue: '5mfpaf9h9stuhvnviuga3vstv2'),
    appleEnabled: bool.fromEnvironment('APPLE_ENABLED'),
  );
}

/// Federated identity provider in the Cognito user pool, passed as `identity_provider` to
/// /oauth2/authorize so the Hosted UI skips its chooser.
enum IdentityProvider {
  google('Google'),
  apple('SignInWithApple');

  const IdentityProvider(this.cognitoName);

  /// The provider name Cognito knows.
  final String cognitoName;
}

sealed class AuthState {
  const AuthState();
}

/// Why a session ended. Only the user's own choice (and a deleted account) drops what the
/// device keeps for the account: an expired session keeps its unsent offline edits, which
/// go out once the same user signs in again.
enum SignOutReason {
  /// The user signed out (account menu, the sign-out button), or nobody is signed in yet.
  user,

  /// The session ended without the user asking: the refresh token was rejected (e.g. after
  /// a long time offline) or a fresh token was still refused.
  expired,

  /// The account was deleted (in-app or elsewhere).
  accountDeleted,
}

class SignedOut extends AuthState {
  const SignedOut({bool accountDeleted = false, SignOutReason reason = SignOutReason.user})
      : reason = accountDeleted ? SignOutReason.accountDeleted : reason;

  final SignOutReason reason;

  /// Signed out because the account was deleted (in-app or elsewhere); the sign-in screen
  /// says so. Cleared by the next sign-in.
  bool get accountDeleted => reason == SignOutReason.accountDeleted;

  /// The user chose to leave (or the account is gone): local copies and unsent edits go.
  bool get dropsLocalData => reason != SignOutReason.expired;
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

  /// Opens the system browser on [provider]'s sign-in; completes when signed in. Throws on
  /// cancel/failure.
  Future<void> signIn({IdentityProvider provider = IdentityProvider.google});

  /// Local sign-out: clears the tokens and emits [SignedOut]. With [accountDeleted] the
  /// state carries [SignedOut.accountDeleted] (also when already signed out without it), so
  /// the sign-in screen can explain why. [reason] says why the session ended (see
  /// [SignOutReason]); [accountDeleted] is the same as [SignOutReason.accountDeleted].
  Future<void> signOut({bool accountDeleted = false, SignOutReason reason = SignOutReason.user});

  /// A valid access token, refreshed when within 60 s of expiry; null when signed out
  /// (including when the refresh token was just rejected). Throws, keeping the session,
  /// when the refresh could not reach the token endpoint (see [refresh]).
  Future<String?> accessToken();

  /// Force a refresh after a 401. Returns false (and signs out) only when the token
  /// endpoint rejects the refresh token (4xx, e.g. invalid_grant). Any other failure
  /// (offline, timeout, 5xx) rethrows and keeps the tokens, so callers see an ordinary,
  /// retryable error and unsaved work is not lost to a sign-out.
  Future<bool> refresh();
}
