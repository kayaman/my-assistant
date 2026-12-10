// Backlinks of the open note. Keyed by (vaultId, noteId), so a new noteId reloads.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.dart';
import '../../providers.dart';

/// Notes linking to a note; invalidate after saves that may change links.
final backlinksProvider =
    FutureProvider.autoDispose.family<List<NoteMeta>, ({String vaultId, String noteId})>(
  (ref, k) => ref.watch(apiProvider).backlinks(k.vaultId, k.noteId),
);

/// Backlinks for the open note; onOpen(noteId).
class BacklinksPanel extends ConsumerWidget {
  const BacklinksPanel({super.key, required this.vault, required this.noteId, required this.onOpen});
  final VaultSummary vault;
  final String noteId;
  final void Function(String noteId) onOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final key = (vaultId: vault.id, noteId: noteId);
    final links = ref.watch(backlinksProvider(key));
    final muted = Theme.of(context).textTheme.bodySmall;
    return links.when(
      loading: () => const Padding(
        padding: EdgeInsets.all(16),
        child: Center(child: CircularProgressIndicator()),
      ),
      error: (e, _) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('Couldn’t load backlinks.'),
            TextButton(onPressed: () => ref.invalidate(backlinksProvider(key)), child: const Text('Try again')),
          ],
        ),
      ),
      data: (notes) => notes.isEmpty
          ? Padding(padding: const EdgeInsets.all(16), child: Text('No backlinks', style: muted))
          : ListView(
              shrinkWrap: true,
              primary: false,
              children: [
                for (final n in notes)
                  ListTile(
                    key: ValueKey('backlink-${n.id}'),
                    dense: true,
                    leading: const Icon(Icons.subdirectory_arrow_left, size: 18),
                    title: Text(n.title, overflow: TextOverflow.ellipsis),
                    subtitle: Text(n.path, overflow: TextOverflow.ellipsis),
                    onTap: () => onOpen(n.id),
                  ),
              ],
            ),
    );
  }
}
