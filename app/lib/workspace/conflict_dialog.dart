import 'package:flutter/material.dart';

import '../api/models.dart';

enum ConflictAction { keepMine, takeTheirs }

/// Asks what to do with a 409: keep my text (re-saved over the server version) or take
/// theirs. "Compare" shows both texts. Pops a [ConflictAction], or null when dismissed.
Future<ConflictAction?> showConflictDialog(BuildContext context, {required String local, required Note server}) =>
    showDialog<ConflictAction>(
      context: context,
      builder: (_) => ConflictDialog(local: local, server: server),
    );

class ConflictDialog extends StatefulWidget {
  const ConflictDialog({super.key, required this.local, required this.server});
  final String local;
  final Note server;

  @override
  State<ConflictDialog> createState() => _ConflictDialogState();
}

class _ConflictDialogState extends State<ConflictDialog> {
  bool _compare = false;

  @override
  Widget build(BuildContext context) {
    final s = widget.server;
    final by = s.updatedAt.isEmpty ? '' : ', ${s.updatedAt}';
    return AlertDialog(
      title: const Text('This note changed somewhere else'),
      content: SizedBox(
        width: 720,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Someone saved a newer version (v${s.version}$by) while you were editing. '
                'Choose which text to keep.'),
            if (_compare) ...[
              const SizedBox(height: 12),
              Flexible(child: _Comparison(local: widget.local, server: s)),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => setState(() => _compare = !_compare),
          child: Text(_compare ? 'Hide comparison' : 'Compare'),
        ),
        TextButton(
          onPressed: () => Navigator.of(context).pop(ConflictAction.takeTheirs),
          child: const Text('Take theirs'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(ConflictAction.keepMine),
          child: const Text('Keep mine'),
        ),
      ],
    );
  }
}

class _Comparison extends StatelessWidget {
  const _Comparison({required this.local, required this.server});
  final String local;
  final Note server;

  @override
  Widget build(BuildContext context) {
    final mine = _Side(key: const Key('conflict-mine'), title: 'Yours, not saved', text: local);
    final theirs = _Side(
      key: const Key('conflict-theirs'),
      title: 'Saved version ${server.version}',
      text: server.body,
    );
    return LayoutBuilder(builder: (context, c) {
      if (c.maxWidth >= 560) {
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [Expanded(child: mine), const SizedBox(width: 12), Expanded(child: theirs)],
        );
      }
      return Column(mainAxisSize: MainAxisSize.min, children: [
        Flexible(child: mine),
        const SizedBox(height: 12),
        Flexible(child: theirs),
      ]);
    });
  }
}

class _Side extends StatelessWidget {
  const _Side({super.key, required this.title, required this.text});
  final String title;
  final String text;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: theme.textTheme.titleSmall),
        const SizedBox(height: 4),
        Flexible(
          child: Container(
            constraints: const BoxConstraints(maxHeight: 360),
            width: double.infinity,
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: theme.colorScheme.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(6),
            ),
            child: SingleChildScrollView(
              child: SelectableText(text, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
            ),
          ),
        ),
      ],
    );
  }
}
