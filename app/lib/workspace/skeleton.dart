// M13: placeholders while the tree or a note loads (instead of spinners), and the designed
// empty states (an icon, one line, one action).
import 'package:flutter/material.dart';

import '../theme/app_theme.dart';

/// One grey bar of a skeleton.
class SkeletonBar extends StatelessWidget {
  const SkeletonBar({super.key, required this.width, this.height = 12});
  final double width;
  final double height;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Container(
      width: width,
      height: height,
      decoration: BoxDecoration(
        color: Color.alphaBlend(t.rule.withValues(alpha: 0.55), t.pane2),
        borderRadius: BorderRadius.circular(NotesTokens.radiusChip),
      ),
    );
  }
}

/// The tree while it loads: rows of icon + name placeholders. Static (no shimmer), so it
/// costs nothing and never keeps a frame loop alive.
class TreeSkeleton extends StatelessWidget {
  const TreeSkeleton({super.key, this.rows = 8});
  final int rows;

  static const _widths = [140.0, 96.0, 168.0, 120.0, 82.0, 150.0, 110.0, 132.0];

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Loading notes',
    child: ExcludeSemantics(
      child: ListView(
        key: const Key('tree-skeleton'),
        physics: const NeverScrollableScrollPhysics(),
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          for (var i = 0; i < rows; i++)
            SizedBox(
              height: 48,
              child: Padding(
                padding: EdgeInsets.only(left: 16.0 + (i % 3 == 2 ? 14 : 0), right: 16),
                child: Row(
                  children: [
                    const SkeletonBar(width: 18, height: 18),
                    const SizedBox(width: 14),
                    SkeletonBar(width: _widths[i % _widths.length]),
                  ],
                ),
              ),
            ),
        ],
      ),
    ),
  );
}

/// A note while it loads: a title bar and a few lines of text.
class NoteSkeleton extends StatelessWidget {
  const NoteSkeleton({super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Loading note',
    child: ExcludeSemantics(
      child: LayoutBuilder(
        builder: (context, c) {
          final w = c.maxWidth.isFinite ? c.maxWidth - 48 : 400.0;
          return SingleChildScrollView(
            key: const Key('note-skeleton'),
            physics: const NeverScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(24, 20, 24, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SkeletonBar(width: w * 0.55, height: 28),
                const SizedBox(height: 24),
                for (final f in const [0.95, 0.88, 0.92, 0.6, 0.0, 0.9, 0.84, 0.7])
                  Padding(
                    padding: const EdgeInsets.only(bottom: 14),
                    child: f == 0 ? const SizedBox(height: 8) : SkeletonBar(width: w * f),
                  ),
              ],
            ),
          );
        },
      ),
    ),
  );
}

/// An empty state: icon, title, a line of help and (at most) one action.
class EmptyState extends StatelessWidget {
  const EmptyState({super.key, required this.icon, required this.title, this.message, this.action, this.scroll = true});

  /// False inside a list (the list scrolls).
  final bool scroll;

  final IconData icon;
  final String title;
  final String? message;

  /// The one thing to do next (a button), or null.
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    final theme = Theme.of(context);
    final content = Padding(
      padding: const EdgeInsets.all(NotesTokens.space6),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 360),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 56,
              height: 56,
              decoration: BoxDecoration(color: t.pane2, borderRadius: BorderRadius.circular(NotesTokens.radiusControl)),
              child: Icon(icon, color: t.ink, size: 28),
            ),
            const SizedBox(height: NotesTokens.space4),
            Text(title, style: theme.textTheme.titleLarge, textAlign: TextAlign.center),
            if (message != null) ...[
              const SizedBox(height: NotesTokens.space2),
              Text(
                message!,
                style: theme.textTheme.bodyMedium?.copyWith(color: t.muted, height: 1.5),
                textAlign: TextAlign.center,
              ),
            ],
            if (action != null) ...[const SizedBox(height: NotesTokens.space5), action!],
          ],
        ),
      ),
    );
    return Center(child: scroll ? SingleChildScrollView(child: content) : content);
  }
}
