// M13 link previews. Touch: long-press a wikilink -> a bottom sheet with the title and the
// start of the note, "Open as N" (follow) and "Close". Desktop with a mouse: hover a
// wikilink for 350 ms -> a small card with the same text and how clicks behave. A link to
// a note that doesn't exist yet offers to create it. The text comes from [peekExcerpt]
// (the local copy first, so it works offline).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/models.dart';
import '../core/notetext.dart';
import 'error_text.dart';

/// How much of a note a preview shows.
const peekExcerptLength = 240;

/// How long the mouse rests on a link before its card shows.
const hoverPreviewDelay = Duration(milliseconds: 350);

/// The start of [note] as plain text, for a preview.
Future<String> peekExcerpt(Future<Note> note, {int max = peekExcerptLength}) async =>
    previewExcerpt((await note).body, max);

String _openLabel(int? column) => column == null ? 'Open' : 'Open as $column';

String _missingText(String title) => 'No note called $title yet.';

/// The excerpt, or a line saying why there is none. Never raw error text.
class _Excerpt extends StatelessWidget {
  const _Excerpt({required this.future, this.maxLines});
  final Future<String> future;
  final int? maxLines;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    return FutureBuilder<String>(
      future: future,
      builder: (context, snap) {
        if (snap.hasError) return Text(couldnt('load the preview', snap.error!), style: muted);
        final text = snap.data;
        if (text == null) {
          return Semantics(
            label: 'Loading the preview',
            child: const LinearProgressIndicator(minHeight: 2),
          );
        }
        if (text.isEmpty) return Text('This note is empty.', style: muted);
        return Text(text, style: theme.textTheme.bodyMedium, maxLines: maxLines, overflow: TextOverflow.fade);
      },
    );
  }
}

/// The peek sheet for a link to [title]. [missing]: no such note yet ([onCreate] offers to
/// make it; without it there is only Close). Each button closes the sheet before it acts.
Future<void> showPeekSheet(
  BuildContext context, {
  required String title,
  required bool missing,
  Future<String> Function()? excerpt,
  int? column,
  required VoidCallback onFollow,
  VoidCallback? onBeside,
  VoidCallback? onCreate,
}) async {
  final future = missing || excerpt == null ? null : excerpt();
  // A failed read is shown in the sheet; it must not also surface as an uncaught error.
  future?.ignore();
  final picked = await showModalBottomSheet<VoidCallback>(
    context: context,
    useSafeArea: true,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (context) {
      final theme = Theme.of(context);
      void pick(VoidCallback? then) => Navigator.of(context).pop(then);
      return SingleChildScrollView(
        key: const Key('peek-sheet'),
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(header: true, child: Text(title, style: theme.textTheme.titleLarge)),
            const SizedBox(height: 12),
            if (missing)
              Text(_missingText(title), style: theme.textTheme.bodyMedium)
            else if (future != null)
              _Excerpt(future: future),
            const SizedBox(height: 20),
            Wrap(
              alignment: WrapAlignment.end,
              spacing: 8,
              runSpacing: 8,
              children: [
                TextButton(onPressed: () => pick(null), child: const Text('Close')),
                if (missing) ...[
                  if (onCreate != null) FilledButton(onPressed: () => pick(onCreate), child: const Text('Create it')),
                ] else ...[
                  if (onBeside != null) OutlinedButton(onPressed: () => pick(onBeside), child: const Text('Open beside')),
                  FilledButton(onPressed: () => pick(onFollow), child: Text(_openLabel(column))),
                ],
              ],
            ),
          ],
        ),
      );
    },
  );
  picked?.call();
}

/// Shows a preview card under [child] while a mouse rests on it ([hoverPreviewDelay]).
/// Moving away or Esc closes it. Touch never hovers, so phones never see it.
class LinkHoverPreview extends StatefulWidget {
  const LinkHoverPreview({
    super.key,
    required this.title,
    required this.missing,
    required this.excerpt,
    required this.child,
    this.column,
    this.canReplace = false,
    this.canCreate = true,
  });

  final String title;
  final bool missing;
  final Future<String> Function() excerpt;
  final Widget child;

  /// The column a click opens the note as (the hint names it).
  final int? column;

  /// Shift-click replaces the current column (the hint says so).
  final bool canReplace;
  final bool canCreate;

  @override
  State<LinkHoverPreview> createState() => _LinkHoverPreviewState();
}

class _LinkHoverPreviewState extends State<LinkHoverPreview> {
  final _portal = OverlayPortalController();
  final _link = LayerLink();
  Timer? _timer;
  Future<String>? _future;

  void _enter(PointerEnterEvent _) {
    _timer?.cancel();
    _timer = Timer(hoverPreviewDelay, _show);
  }

  void _show() {
    if (!mounted) return;
    if (!widget.missing) _future ??= widget.excerpt()..ignore();
    _portal.show();
    HardwareKeyboard.instance.addHandler(_onKey);
  }

  void _hide() {
    _timer?.cancel();
    _timer = null;
    HardwareKeyboard.instance.removeHandler(_onKey);
    if (_portal.isShowing) _portal.hide();
  }

  bool _onKey(KeyEvent e) {
    if (e is KeyDownEvent && e.logicalKey == LogicalKeyboardKey.escape && _portal.isShowing) {
      _hide();
      return true;
    }
    return false;
  }

  @override
  void dispose() {
    _timer?.cancel();
    HardwareKeyboard.instance.removeHandler(_onKey);
    super.dispose();
  }

  String get _hint {
    if (widget.missing) {
      return widget.canCreate ? '${_missingText(widget.title)} Click to create it.' : _missingText(widget.title);
    }
    final open = widget.column == null ? 'Click to open it.' : 'Click to open as column ${widget.column}.';
    return widget.canReplace ? '$open Shift-click to replace this one.' : open;
  }

  Widget _card(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final future = _future;
    return Align(
      alignment: Alignment.topLeft,
      child: CompositedTransformFollower(
        link: _link,
        targetAnchor: Alignment.bottomLeft,
        offset: const Offset(0, 6),
        showWhenUnlinked: false,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 340),
          child: Material(
            key: const Key('link-preview'),
            elevation: 8,
            color: scheme.surface,
            surfaceTintColor: scheme.surfaceTint,
            borderRadius: BorderRadius.circular(12),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (!widget.missing) ...[
                    Text(widget.title, style: theme.textTheme.titleSmall),
                    const SizedBox(height: 8),
                    if (future != null) _Excerpt(future: future, maxLines: 6),
                    const SizedBox(height: 12),
                  ],
                  Text(_hint, style: theme.textTheme.bodySmall?.copyWith(color: scheme.onSurfaceVariant)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => CompositedTransformTarget(
        link: _link,
        child: OverlayPortal(
          controller: _portal,
          overlayChildBuilder: _card,
          child: MouseRegion(onEnter: _enter, onExit: (_) => _hide(), child: widget.child),
        ),
      );
}
