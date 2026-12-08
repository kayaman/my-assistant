// STUB — owned by slice C (features). Replace the body; keep the class name and constructor.
import 'package:flutter/material.dart';
import '../../api/models.dart';
/// Tag list with counts; onTag(tag) filters the tree.
class TagsPanel extends StatelessWidget {
  const TagsPanel({super.key, required this.vault, required this.onTag});
  final VaultSummary vault;
  final void Function(String tag) onTag;
  @override
  Widget build(BuildContext context) => const Center(child: Text('TagsPanel (todo)'));
}
