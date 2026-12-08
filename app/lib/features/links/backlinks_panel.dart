// STUB — owned by slice C (features). Replace the body; keep the class name and constructor.
import 'package:flutter/material.dart';
import '../../api/models.dart';
/// Backlinks for the open note; onOpen(noteId).
class BacklinksPanel extends StatelessWidget {
  const BacklinksPanel({super.key, required this.vault, required this.noteId, required this.onOpen});
  final VaultSummary vault;
  final String noteId;
  final void Function(String noteId) onOpen;
  @override
  Widget build(BuildContext context) => const Center(child: Text('BacklinksPanel (todo)'));
}
