import 'package:flutter/material.dart';

import '../api/models.dart';
import '../workspace/workspace_screen.dart';
import 'account_menu.dart';

/// The workspace with the account menu added to its app bar. "All vaults" leaves through
/// the workspace's unsaved-changes check.
class VaultPage extends StatelessWidget {
  const VaultPage({super.key, required this.vault, required this.onAllVaults});
  final VaultSummary vault;
  final VoidCallback onAllVaults;

  @override
  Widget build(BuildContext context) => WorkspaceScreen(
        vault: vault,
        // The workspace saves the open note (and asks if text would be lost) first.
        onSwitchVault: onAllVaults,
        trailingActions: [
          Builder(
            builder: (context) => AccountMenu(vault: vault, onAllVaults: () async {
              if (await WorkspaceScreen.confirmLeave(context) && context.mounted) onAllVaults();
            }),
          ),
        ],
      );
}
