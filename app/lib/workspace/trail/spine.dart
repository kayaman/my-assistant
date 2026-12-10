// M13: a folded column, 52 px wide: its number and the note's title written vertically.
import 'package:flutter/material.dart';

import '../../theme/app_theme.dart';

class TrailSpine extends StatelessWidget {
  const TrailSpine({super.key, required this.number, required this.title, required this.onTap});

  /// 1-based column number.
  final int number;
  final String title;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Semantics(
      button: true,
      label: 'Column $number: $title',
      excludeSemantics: true,
      child: Tooltip(
        message: title,
        child: Material(
          color: t.pane2,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(NotesTokens.radiusColumn),
            side: BorderSide(color: t.rule),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            key: ValueKey('spine:$number'),
            onTap: onTap,
            child: SizedBox(
              width: NotesTokens.spineWidth,
              child: Column(
                children: [
                  const SizedBox(height: NotesTokens.space4),
                  Text('$number', style: display(null, size: 17, weight: 700).copyWith(color: t.muted)),
                  const SizedBox(height: NotesTokens.space3),
                  Expanded(
                    child: RotatedBox(
                      quarterTurns: 1,
                      child: Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: display(null, size: 15, weight: 600).copyWith(color: t.ink2),
                      ),
                    ),
                  ),
                  const SizedBox(height: NotesTokens.space4),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
