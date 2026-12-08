// STUB — owned by slice B (workspace). Replace the body; keep the class name and constructor.
import 'package:flutter/material.dart';
import '../api/models.dart';
/// Three-pane (wide) / drawer (narrow) workspace for one vault: tree, editor, side panel.
class WorkspaceScreen extends StatelessWidget {
  const WorkspaceScreen({super.key, required this.vault});
  final VaultSummary vault;
  @override
  Widget build(BuildContext context) => const Center(child: Text('WorkspaceScreen (todo)'));
}
