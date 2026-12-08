// Signed-in home: loads /me, then the vault picker, or the only vault directly.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../providers.dart';
import 'vault_page.dart';
import 'vault_picker.dart';

class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key});

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen> {
  /// Set once the user leaves the auto-opened single vault for the picker.
  bool _showPicker = false;

  @override
  Widget build(BuildContext context) {
    ref.listen(meProvider, (prev, next) {
      if (next.error is UnauthorizedException && prev?.error is! UnauthorizedException) {
        ref.read(authProvider).signOut();
      }
    });
    final me = ref.watch(meProvider);
    return me.when(
      skipLoadingOnRefresh: false,
      loading: () => const Scaffold(body: Center(child: CircularProgressIndicator())),
      error: (e, _) => e is UnauthorizedException
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : _LoadError(error: e),
      data: (m) => m.vaults.length == 1 && !_showPicker
          ? VaultPage(vault: m.vaults.single, onAllVaults: () => setState(() => _showPicker = true))
          : VaultPicker(vaults: m.vaults),
    );
  }
}

class _LoadError extends ConsumerWidget {
  const _LoadError({required this.error});
  final Object error;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final detail = error is ApiException ? (error as ApiException).code : '$error';
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off, size: 48),
              const SizedBox(height: 12),
              const Text('Could not load your vaults.'),
              const SizedBox(height: 4),
              Text(detail, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 16),
              Wrap(
                spacing: 12,
                children: [
                  FilledButton(onPressed: () => ref.invalidate(meProvider), child: const Text('Retry')),
                  OutlinedButton(onPressed: () => ref.read(authProvider).signOut(), child: const Text('Sign out')),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Opens [vault] above the current route.
void openVault(BuildContext context, VaultSummary vault) => Navigator.of(context).push(
      MaterialPageRoute<void>(builder: (ctx) => VaultPage(vault: vault, onAllVaults: () => Navigator.of(ctx).pop())),
    );
