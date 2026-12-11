// Sign-in: Google always; Sign in with Apple when the build enables it (AppConfig.appleEnabled).
// Apple's HIG wants its button at least as prominent as the others, so on iOS/macOS it goes
// first; elsewhere Google (the primary provider) leads.
import 'package:flutter/material.dart';

import '../core/brand.dart';
import '../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth.dart';
import '../providers.dart';
import '../theme/brand_mark.dart';

class SignInScreen extends ConsumerStatefulWidget {
  const SignInScreen({super.key, this.accountDeleted = false});

  /// Shows "Your account was deleted." (SignedOut.accountDeleted).
  final bool accountDeleted;

  @override
  ConsumerState<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends ConsumerState<SignInScreen> {
  /// The provider whose sign-in is in progress; null when idle.
  IdentityProvider? _busy;
  String? _error;

  Future<void> _signIn(IdentityProvider provider) async {
    setState(() {
      _busy = provider;
      _error = null;
    });
    try {
      await ref.read(authProvider).signIn(provider: provider);
      // On success the AuthGate swaps this screen out.
    } catch (e) {
      if (mounted) setState(() => _error = friendlyError(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Widget _spinnerOr(IdentityProvider p, Widget icon) => _busy == p
      ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
      : icon;

  Widget _google() => SizedBox(
        width: double.infinity,
        child: FilledButton.icon(
          onPressed: _busy != null ? null : () => _signIn(IdentityProvider.google),
          icon: _spinnerOr(IdentityProvider.google, const Icon(Icons.login)),
          label: const Text('Sign in with Google'),
        ),
      );

  /// Black with a white logo (white on black in dark mode), per Apple's button guidelines.
  Widget _apple(Brightness brightness) {
    final dark = brightness == Brightness.dark;
    final bg = dark ? Colors.white : Colors.black;
    final fg = dark ? Colors.black : Colors.white;
    return SizedBox(
      width: double.infinity,
      child: FilledButton.icon(
        style: FilledButton.styleFrom(backgroundColor: bg, foregroundColor: fg),
        onPressed: _busy != null ? null : () => _signIn(IdentityProvider.apple),
        icon: _spinnerOr(IdentityProvider.apple, const Icon(Icons.apple)),
        label: const Text('Sign in with Apple'),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final apple = ref.watch(configProvider).appleEnabled;
    final appleFirst = switch (theme.platform) {
      TargetPlatform.iOS || TargetPlatform.macOS => true,
      _ => false,
    };
    final buttons = [
      if (apple && appleFirst) _apple(theme.brightness),
      _google(),
      if (apple && !appleFirst) _apple(theme.brightness),
    ];
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const BrandMark(),
                const SizedBox(height: 24),
                Text(brand, style: theme.textTheme.headlineLarge),
                const SizedBox(height: 8),
                Text(
                  'Your prompts, ready to fill in and send to Claude, with their files and notes, on every device.',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
                if (widget.accountDeleted) ...[
                  const SizedBox(height: 16),
                  Text('Your account was deleted.', textAlign: TextAlign.center, style: theme.textTheme.bodyLarge),
                ],
                const SizedBox(height: 40),
                for (final (i, b) in buttons.indexed) ...[
                  if (i > 0) const SizedBox(height: 12),
                  b,
                ],
                if (_busy != null) ...[
                  const SizedBox(height: 12),
                  Text('Finish signing in in your browser.', style: theme.textTheme.bodySmall),
                ],
                if (_error != null) ...[
                  const SizedBox(height: 16),
                  Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: theme.colorScheme.error)),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
