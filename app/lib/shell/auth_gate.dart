// Root of the app: restores the session, then shows sign-in or the vault home depending on
// AuthService.states. Any transition to SignedOut (explicit sign-out, a failed refresh, or
// the API giving up after a 401) pops everything back to this route. Only the user's own
// sign-out (and a deleted account) drops the offline copy: an expired session keeps it, so
// unsent edits go out once the same user signs in again.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth.dart';
import '../offline/offline_store.dart';
import '../providers.dart';
import '../workspace/trail/trail_state.dart';
import '../settings/app_settings.dart';
import 'home.dart';
import 'sign_in_screen.dart';

class AuthGate extends ConsumerStatefulWidget {
  const AuthGate({super.key});

  @override
  ConsumerState<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends ConsumerState<AuthGate> {
  late final AuthService _auth;
  late final StreamSubscription<AuthState> _sub;
  late AuthState _state;
  bool _restoring = true;

  @override
  void initState() {
    super.initState();
    _auth = ref.read(authProvider);
    _state = _auth.current;
    _sub = _auth.states.listen(_onState);
    _auth.restore().catchError((Object _) {}).whenComplete(() {
      if (!mounted) return;
      // Nobody is signed in: offline copies left behind (a crash between sign-out and the
      // wipe) go now, except unsent edits, which wait for their user to sign in again.
      final now = _auth.current;
      if (now is SignedOut) _offline((o) => o.prune());
      _session(now);
      setState(() {
        _restoring = false;
        _state = _auth.current;
      });
    });
  }

  void _onState(AuthState s) {
    if (!mounted) return;
    // Repeated sign-outs are no-ops, except one that adds the "account deleted" notice.
    final old = _state;
    if (s is SignedOut && old is SignedOut && (old.accountDeleted || !s.accountDeleted)) return;
    if (s is SignedOut) {
      Navigator.of(context).popUntil((r) => r.isFirst);
      // The session's sync engines stop.
      _session(s);
      // Recents and the share vault belong to the account; a deleted account keeps nothing.
      unawaited(ref.read(settingsProvider.notifier).signedOut(accountDeleted: s.accountDeleted));
      // Local vault copies and unsent offline writes belong to the account too, but only
      // the user's own choice drops them; an expired session keeps them for its return.
      if (s.dropsLocalData) _wipeOffline(ref.read(meProvider).value?.userId);
    }
    // Reload /me on entering SignedIn, so a new user never sees the previous user's
    // vaults. (Invalidating on sign-out instead would refetch while HomeScreen is still
    // mounted, and a 401 there would sign out again in a loop.)
    if (s is SignedIn && _state is! SignedIn) {
      ref.invalidate(meProvider);
      // Local vault overrides (settings, pins) belong to the previous session.
      ref.invalidate(vaultSettingsOverrideProvider);
      ref.invalidate(pinsOverrideProvider);
      // The open columns and read modes (M13) belong to the previous session too.
      ref.invalidate(trailProvider);
      ref.invalidate(readModeProvider);
      _session(s);
    }
    setState(() => _state = s);
  }

  /// Sync engines run for the signed-in user only (and only once /me names them).
  void _session(AuthState s) {
    final session = ref.read(syncSessionProvider.notifier);
    switch (s) {
      case SignedIn(:final email):
        session.signedIn(email);
      case SignedOut():
        session.signedOut();
    }
  }

  /// Drops the copies of the user who just left ([userId], else the one the cached /me
  /// names); other users' unsent edits stay.
  void _wipeOffline(String? userId) => _offline((o) async {
        final who = userId ?? (await o.readMe())?.userId;
        await (who == null ? o.prune() : o.wipeUser(who));
      });

  void _offline(Future<void> Function(OfflineStorage) op) {
    final offline = ref.read(offlineStorageProvider);
    if (offline == null) return;
    unawaited(op(offline).catchError((Object e) => debugPrint('could not clean up the offline copy: $e')));
  }

  @override
  void dispose() {
    _sub.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_restoring) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    return switch (_state) {
      SignedIn() => const HomeScreen(),
      SignedOut(:final accountDeleted) => SignInScreen(accountDeleted: accountDeleted),
    };
  }
}
