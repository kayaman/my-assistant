// Signed-in home: loads /me, then the vault picker, or the only vault directly.
import 'package:flutter/material.dart';

import '../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api.dart';
import '../api/models.dart';
import '../auth/auth.dart';
import '../features/share_in/incoming_share.dart';
import '../features/share_in/save_to_notes_screen.dart';
import '../providers.dart';
import 'account_menu.dart';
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

  /// A share from another app is waiting and the vaults are known: open "Save to Notes".
  /// Runs after the frame; a share that arrived before sign-in waits until now.
  void _maybeOpenShare() {
    if (ref.read(pendingShareProvider) == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final me = ref.read(meProvider).value;
      if (me == null) return;
      final share = ref.read(pendingShareProvider.notifier).take();
      if (share == null) return;
      Navigator.of(context).push(MaterialPageRoute<void>(
        fullscreenDialog: true,
        builder: (_) => SaveToNotesScreen(share: share, vaults: me.vaults),
      ));
    });
  }

  /// M10: back in the foreground, every vault's waiting changes are sent (not only the
  /// open vault's); in the background, nothing is retried.
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _maybeOpenShare();
    _lifecycle = AppLifecycleListener(
      onResume: () => ref.read(syncHubProvider)?.setResumed(true),
      onPause: () => ref.read(syncHubProvider)?.setResumed(false),
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(meProvider, (prev, next) {
      if (next.error is UnauthorizedException && prev?.error is! UnauthorizedException) {
        // The API client has already ended the session; this only makes sure.
        ref.read(authProvider).signOut(reason: SignOutReason.expired);
      }
      if (next.hasValue) _maybeOpenShare();
    });
    // The session's sync engines start with /me (replaying what other vaults kept), also
    // when no vault is open.
    ref.listen(syncHubProvider, (_, _) {});
    ref.listen(pendingShareProvider, (_, next) {
      if (next != null) _maybeOpenShare();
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
    final detail = friendlyError(error);
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off, size: 48),
              const SizedBox(height: 12),
              const Text('Could not load your libraries.'),
              const SizedBox(height: 4),
              Text(detail, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 16),
              Wrap(
                spacing: 12,
                children: [
                  FilledButton(onPressed: () => ref.invalidate(meProvider), child: const Text('Try again')),
                  OutlinedButton(onPressed: () => signOutConfirmed(context, ref), child: const Text('Sign out')),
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
