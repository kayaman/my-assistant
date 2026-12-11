import 'package:flutter/material.dart';

import '../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../providers.dart';
import 'account_menu.dart';
import 'home.dart';

class VaultPicker extends ConsumerWidget {
  const VaultPicker({super.key, required this.vaults});
  final List<VaultSummary> vaults;

  Future<void> _create(BuildContext context, WidgetRef ref) async {
    final name = await showDialog<String>(context: context, builder: (_) => const _NewVaultDialog());
    if (name == null || name.trim().isEmpty) return;
    try {
      await ref.read(apiProvider).createVault(name.trim());
      ref.invalidate(meProvider);
    } on UnauthorizedException {
      // The AuthGate is already returning to sign-in.
    } catch (e) {
      if (context.mounted) {
        final msg = couldnt('create the library', e);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
      }
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // M10: offline changes not yet sent, per vault.
    final waiting = ref.watch(pendingByVaultProvider).value ?? const {};
    return Scaffold(
      appBar: AppBar(title: const Text('Libraries'), actions: const [AccountMenu()]),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _create(context, ref),
        icon: const Icon(Icons.add),
        label: const Text('New library'),
      ),
      body: vaults.isEmpty
          ? const Center(child: Text('No libraries yet. Create one to start writing.'))
          : Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 640),
                child: ListView(
                  padding: const EdgeInsets.only(bottom: 88),
                  children: [
                    for (final v in vaults)
                      ListTile(
                        leading: const Icon(Icons.folder_outlined),
                        title: Text(v.name),
                        subtitle: (waiting[v.id] ?? 0) > 0 ? Text('${waiting[v.id]} waiting to sync') : null,
                        trailing: Chip(label: Text(v.role.name), visualDensity: VisualDensity.compact),
                        onTap: () => openVault(context, v),
                      ),
                  ],
                ),
              ),
            ),
    );
  }
}

class _NewVaultDialog extends StatefulWidget {
  const _NewVaultDialog();

  @override
  State<_NewVaultDialog> createState() => _NewVaultDialogState();
}

class _NewVaultDialogState extends State<_NewVaultDialog> {
  final _name = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  void _submit() => Navigator.of(context).pop(_name.text);

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: const Text('New library'),
        content: TextField(
          controller: _name,
          autofocus: true,
          decoration: const InputDecoration(labelText: 'Name'),
          onSubmitted: (_) => _submit(),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Cancel')),
          FilledButton(onPressed: _submit, child: const Text('Create')),
        ],
      );
}
