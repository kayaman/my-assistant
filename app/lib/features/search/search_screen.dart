// STUB — owned by slice C (features). Replace the body; keep the class name and constructor.
import 'package:flutter/material.dart';
import '../../api/models.dart';
/// Full-text search; onOpen(noteId) when a hit is chosen.
class SearchScreen extends StatelessWidget {
  const SearchScreen({super.key, required this.vault, required this.onOpen});
  final VaultSummary vault;
  final void Function(String noteId) onOpen;
  @override
  Widget build(BuildContext context) => const Center(child: Text('SearchScreen (todo)'));
}
