import 'package:flutter/material.dart';

import '../api/models.dart';
import '../workspace/workspace_screen.dart';
import 'account_menu.dart';

/// Frame around the workspace (owned by slice B): vault name and the account menu.
class VaultPage extends StatelessWidget {
  const VaultPage({super.key, required this.vault, required this.onAllVaults});
  final VaultSummary vault;
  final VoidCallback onAllVaults;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(
          automaticallyImplyLeading: false,
          title: Text(vault.name),
          actions: [AccountMenu(onAllVaults: onAllVaults)],
        ),
        body: WorkspaceScreen(vault: vault),
      );
}
