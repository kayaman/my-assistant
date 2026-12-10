// Vault tags with counts, most used first.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.dart';
import '../../providers.dart';

/// Tags sorted by count desc, then name; invalidate after saves that may change tags.
final tagsProvider = FutureProvider.autoDispose.family<List<TagCount>, String>((ref, vaultId) async {
  final tags = await ref.watch(apiProvider).tags(vaultId);
  return sortTags(tags);
});

List<TagCount> sortTags(List<TagCount> tags) => [...tags]
  ..sort((a, b) {
    final c = b.count.compareTo(a.count);
    return c != 0 ? c : a.tag.toLowerCase().compareTo(b.tag.toLowerCase());
  });

/// Tag list with counts; onTag(tag) filters the tree.
class TagsPanel extends ConsumerWidget {
  const TagsPanel({super.key, required this.vault, required this.onTag});
  final VaultSummary vault;
  final void Function(String tag) onTag;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tags = ref.watch(tagsProvider(vault.id));
    final muted = Theme.of(context).textTheme.bodySmall;
    return tags.when(
      loading: () => const Padding(
        padding: EdgeInsets.all(16),
        child: Center(child: CircularProgressIndicator()),
      ),
      error: (e, _) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('Couldn’t load tags.'),
            TextButton(onPressed: () => ref.invalidate(tagsProvider(vault.id)), child: const Text('Try again')),
          ],
        ),
      ),
      data: (list) => list.isEmpty
          ? Padding(padding: const EdgeInsets.all(16), child: Text('No tags', style: muted))
          : SingleChildScrollView(
              padding: const EdgeInsets.all(8),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final t in list)
                    ActionChip(
                      key: ValueKey('tag-${t.tag}'),
                      label: Text('#${t.tag}  ${t.count}'),
                      onPressed: () => onTag(t.tag),
                    ),
                ],
              ),
            ),
    );
  }
}
