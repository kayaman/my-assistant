import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/models.dart';
import '../auth/auth.dart';
import '../providers.dart';
import '../settings/settings_screen.dart';
import 'delete_account_screen.dart';

enum _Action { allVaults, settings, signOut, deleteAccount }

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
        _Action.signOut => auth.signOut(),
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
            child: ListTile(contentPadding: EdgeInsets.zero, leading: Icon(Icons.folder_copy_outlined), title: Text('All vaults')),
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
