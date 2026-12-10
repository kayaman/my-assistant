// "Delete account…" (App Store guideline 5.1.1(v)). Explains what goes, lists the vaults
// the user owns (deleted for everyone) and the shared ones they would only leave, and asks
// for the account email before DELETE /api/me (contract: packages/core/src/api.ts).
//
// On success it signs out first, with the "account deleted" notice: the tokens are cleared
// before any route is torn down, so the final autosave flush of an open note fails locally
// (no session) instead of writing to a deleted account. The AuthGate then pops every route
// back to the sign-in screen, which shows the notice.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../auth/auth.dart';
import '../providers.dart';

/// Pushes the delete-account flow as a full-screen dialog.
Future<void> openDeleteAccount(BuildContext context) =>
    Navigator.of(context)
        .push(MaterialPageRoute<void>(fullscreenDialog: true, builder: (_) => const DeleteAccountScreen()));

/// True when [typed] confirms [email]: trimmed, case-insensitive (as the server compares).
bool confirmsEmail(String typed, String email) => typed.trim().toLowerCase() == email.trim().toLowerCase();

class DeleteAccountScreen extends ConsumerStatefulWidget {
  const DeleteAccountScreen({super.key});

  @override
  ConsumerState<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

class _DeleteAccountScreenState extends ConsumerState<DeleteAccountScreen> {
  final _email = TextEditingController();
  bool _busy = false;
  String? _error;

  /// The last failure was not a mismatch: offer Retry.
  bool _retryable = false;

  @override
  void initState() {
    super.initState();
    _email.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  Future<void> _delete() async {
    setState(() {
      _busy = true;
      _error = null;
      _retryable = false;
    });
    final auth = ref.read(authProvider);
    final navigator = Navigator.of(context);
    try {
      await ref.read(apiProvider).deleteAccount(_email.text.trim());
    } on UnauthorizedException {
      // Session gone (or the account already deleted): the API client has signed out and
      // the AuthGate is taking over.
      return;
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        if (e is ApiException && e.code == 'confirm_mismatch') {
          _error = "That email doesn't match your account.";
        } else {
          _error = 'Could not delete your account (${e is ApiException ? e.code : e}). Try again.';
          _retryable = true;
        }
      });
      return;
    }
    // Clear the session before any route is torn down (see the file comment), then leave.
    await auth.signOut(accountDeleted: true);
    navigator.popUntil((r) => r.isFirst);
  }

  @override
  Widget build(BuildContext context) {
    final me = ref.watch(meProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Delete your account')),
      body: switch (me) {
        AsyncData(:final value) => _body(context, value),
        AsyncError(:final error) => Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Could not load your account (${error is ApiException ? error.code : error}).'),
              const SizedBox(height: 12),
              FilledButton(onPressed: () => ref.invalidate(meProvider), child: const Text('Try again')),
            ],
          ),
        ),
        _ => const Center(child: CircularProgressIndicator()),
      },
    );
  }

  Widget _body(BuildContext context, Me me) {
    final theme = Theme.of(context);
    final email = me.email.isNotEmpty
        ? me.email
        : switch (ref.read(authProvider).current) {
            SignedIn(:final email) => email,
            _ => '',
          };
    final owned = [
      for (final v in me.vaults)
        if (v.role == Role.owner) v,
    ];
    final shared = [
      for (final v in me.vaults)
        if (v.role != Role.owner) v,
    ];
    final matches = email.isNotEmpty && confirmsEmail(_email.text, email);
    final danger = theme.colorScheme.error;

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('This permanently deletes your account and cannot be undone.', style: theme.textTheme.titleMedium),
              const SizedBox(height: 12),
              if (owned.isEmpty)
                const Text('You do not own any vaults.')
              else ...[
                const Text(
                  'These vaults you own will be deleted for everyone, with all their notes, '
                  'history and files. Members lose access immediately:',
                ),
                for (final v in owned)
                  ListTile(
                    dense: true,
                    leading: Icon(Icons.delete_forever_outlined, color: danger),
                    title: Text(v.name),
                  ),
              ],
              if (shared.isNotEmpty) ...[
                const SizedBox(height: 12),
                const Text('You will leave these shared vaults. They stay with their owners:'),
                for (final v in shared)
                  ListTile(
                    dense: true,
                    leading: const Icon(Icons.logout),
                    title: Text(v.name),
                    subtitle: Text(v.role.name),
                  ),
              ],
              const SizedBox(height: 12),
              const Text(
                'Pending invitations to your email are removed. Signing in again later starts a new, empty account.',
              ),
              const SizedBox(height: 24),
              Text('To confirm, type your email: $email', style: theme.textTheme.bodyMedium),
              const SizedBox(height: 8),
              TextField(
                controller: _email,
                enabled: !_busy,
                autocorrect: false,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(border: OutlineInputBorder(), labelText: 'Email'),
                onSubmitted: (_) => matches && !_busy ? _delete() : null,
              ),
              if (_error != null) ...[
                const SizedBox(height: 12),
                Text(_error!, style: TextStyle(color: danger)),
                if (_retryable)
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton(onPressed: _busy || !matches ? null : _delete, child: const Text('Try again')),
                  ),
              ],
              const SizedBox(height: 24),
              Wrap(
                alignment: WrapAlignment.end,
                spacing: 12,
                runSpacing: 8,
                children: [
                  TextButton(onPressed: _busy ? null : () => Navigator.of(context).pop(), child: const Text('Cancel')),
                  FilledButton.icon(
                    style: FilledButton.styleFrom(backgroundColor: danger, foregroundColor: theme.colorScheme.onError),
                    onPressed: matches && !_busy ? _delete : null,
                    icon: _busy
                        ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.delete_forever),
                    label: const Text('Delete account'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
