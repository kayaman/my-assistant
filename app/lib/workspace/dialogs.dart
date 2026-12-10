import 'package:flutter/material.dart';

import 'error_text.dart';

/// A one-field form. [onSubmit] resolves with an error to show inline, or null to close.
/// Resolves true when submitted successfully.
Future<bool> showPromptDialog(
  BuildContext context, {
  required String title,
  required String label,
  String initial = '',
  String? hint,
  required String submitLabel,
  required Future<String?> Function(String value) onSubmit,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (_) => _PromptDialog(
      title: title,
      label: label,
      initial: initial,
      hint: hint,
      submitLabel: submitLabel,
      onSubmit: onSubmit,
    ),
  );
  return ok ?? false;
}

class _PromptDialog extends StatefulWidget {
  const _PromptDialog({
    required this.title,
    required this.label,
    required this.initial,
    required this.hint,
    required this.submitLabel,
    required this.onSubmit,
  });
  final String title;
  final String label;
  final String initial;
  final String? hint;
  final String submitLabel;
  final Future<String?> Function(String value) onSubmit;

  @override
  State<_PromptDialog> createState() => _PromptDialogState();
}

class _PromptDialogState extends State<_PromptDialog> {
  late final _ctl = TextEditingController(text: widget.initial);
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _ctl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    String? err;
    try {
      err = await widget.onSubmit(_ctl.text);
    } catch (e) {
      err = friendlyError(e);
    }
    if (!mounted) return;
    if (err == null) {
      Navigator.of(context).pop(true);
    } else {
      setState(() {
        _busy = false;
        _error = err;
      });
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: Text(widget.title),
        content: TextField(
          key: const Key('prompt-field'),
          controller: _ctl,
          autofocus: true,
          decoration: InputDecoration(labelText: widget.label, helperText: widget.hint, errorText: _error),
          onSubmitted: (_) => _submit(),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: _busy ? null : _submit, child: Text(widget.submitLabel)),
        ],
      );
}

Future<bool> showConfirmDialog(
  BuildContext context, {
  required String title,
  required String message,
  required String confirmLabel,
  String cancelLabel = 'Cancel',
  bool danger = false,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(false), child: Text(cancelLabel)),
        FilledButton(
          style: danger ? FilledButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error) : null,
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(confirmLabel),
        ),
      ],
    ),
  );
  return ok ?? false;
}

Future<void> showMessageDialog(BuildContext context, {required String title, required String message}) =>
    showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('OK'))],
      ),
    );
