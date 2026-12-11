import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/models.dart';
import '../auth/auth.dart';
import '../providers.dart';
import '../settings/settings_screen.dart';
import '../workspace/dialogs.dart';
import 'delete_account_screen.dart';

enum _Action { allVaults, settings, signOut, deleteAccount }

/// Offline edits of the signed-in user that haven't reached the server, in all vaults.
Future<int> unsentChanges(WidgetRef ref) async {
  final offline = ref.read(offlineStorageProvider);
  if (offline == null) return 0;
  var userId = ref.read(meProvider).value?.userId;
  if (userId == null) {
    // /me didn't load: the cached one, if it is this user's.
    final cached = await offline.readMe();
    final who = ref.read(authProvider).current;
    if (cached != null && who is SignedIn && who.email.toLowerCase() == cached.email.toLowerCase()) {
      userId = cached.userId;
    }
  }
  if (userId == null) return 0;
  final byVault = await offline.pendingByVault(userId);
  return byVault.values.fold<int>(0, (a, b) => a + b);
}

/// The user signs out: their offline copy goes with it, so ask first when it still holds
/// edits the server hasn't seen.
Future<void> signOutConfirmed(BuildContext context, WidgetRef ref) async {
  final auth = ref.read(authProvider);
  final n = await unsentChanges(ref);
  if (n > 0) {
    if (!context.mounted) return;
    final ok = await showConfirmDialog(
      context,
      title: 'Sign out?',
      message: n == 1
          ? '1 change hasn’t synced yet. Sign out and discard it?'
          : '$n changes haven’t synced yet. Sign out and discard them?',
      confirmLabel: 'Sign out',
      danger: true,
    );
    if (!ok) return;
  }
  await auth.signOut();
}

/// App bar menu: who is signed in, back to the vault list, settings, sign out, delete the
/// account.
class AccountMenu extends ConsumerWidget {
  const AccountMenu({super.key, this.onAllVaults, this.vault});

  /// Null hides the "All vaults" entry (already on the picker).
  final VoidCallback? onAllVaults;

  /// The open vault: Settings then includes its owner-only section.
  final VaultSummary? vault;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authProvider);
    final who = auth.current;
    return PopupMenuButton<_Action>(
      tooltip: 'Account',
      icon: const Icon(Icons.account_circle_outlined),
      onSelected: (a) => switch (a) {
        _Action.allVaults => onAllVaults?.call(),
        _Action.settings => openSettings(context, vault: vault),
        _Action.signOut => signOutConfirmed(context, ref),
        _Action.deleteAccount => openDeleteAccount(context),
      },
      itemBuilder: (_) => [
        if (who is SignedIn)
          PopupMenuItem<_Action>(
            enabled: false,
            child: ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(who.name),
              subtitle: who.email == who.name ? null : Text(who.email),
            ),
          ),
        if (onAllVaults != null)
          const PopupMenuItem(
            value: _Action.allVaults,
            child: ListTile(contentPadding: EdgeInsets.zero, leading: Icon(Icons.folder_copy_outlined), title: Text('All libraries')),
          ),
        const PopupMenuItem(
          value: _Action.settings,
          child: ListTile(contentPadding: EdgeInsets.zero, leading: Icon(Icons.settings_outlined), title: Text('Settings')),
        ),
        const PopupMenuItem(
          value: _Action.signOut,
          child: ListTile(contentPadding: EdgeInsets.zero, leading: Icon(Icons.logout), title: Text('Sign out')),
        ),
        const PopupMenuDivider(),
        const PopupMenuItem(
          value: _Action.deleteAccount,
          child: ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.person_remove_outlined),
            title: Text('Delete account…'),
          ),
        ),
      ],
    );
  }
}
