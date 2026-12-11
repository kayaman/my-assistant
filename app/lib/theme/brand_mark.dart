// The mark from the launcher icon (assets/icon/*.svg) and the web (web/src/ui/BrandMark.tsx): a
// highlighted blank between two braces, drawn in code so it scales and follows the theme. In
// the app it has no tile: braces in the ink, the blank in the highlighter, cropped to the mark.
import 'package:flutter/material.dart';

import '../core/brand.dart';
import 'app_theme.dart';

/// The mark's box in the icons' 512 grid (the web's viewBox "98 120 316 272").
const _crop = Rect.fromLTWH(98, 120, 316, 272);

class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 72});

  /// The height; the width follows the mark's proportions.
  final double size;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Semantics(
      label: brand,
      image: true,
      child: SizedBox(
        width: size * _crop.width / _crop.height,
        height: size,
        child: CustomPaint(painter: _MarkPainter(braces: t.ink, blank: t.hl)),
      ),
    );
  }
}

class _MarkPainter extends CustomPainter {
  _MarkPainter({required this.braces, required this.blank});
  final Color braces, blank;

  @override
  void paint(Canvas canvas, Size size) {
    final k = size.height / _crop.height;
    canvas
      ..scale(k)
      ..translate(-_crop.left, -_crop.top);
    // The blank: x 196, y 212, 120 by 88, radius 10.
    canvas.drawRRect(
      RRect.fromRectAndRadius(const Rect.fromLTWH(196, 212, 120, 88), const Radius.circular(10)),
      Paint()..color = blank,
    );
    final paint = Paint()
      ..color = braces
      ..style = PaintingStyle.stroke
      ..strokeWidth = 34
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round;
    // One brace from its top end at x; s = 1 opens right ({), -1 opens left (}). Same as the
    // SVG paths M176 140q-30 0 -30 32v52q0 32 -28 32q28 0 28 32v52q0 32 30 32 and its mirror.
    void brace(double x, double s) => canvas.drawPath(
          Path()
            ..moveTo(x, 140)
            ..relativeQuadraticBezierTo(-30 * s, 0, -30 * s, 32)
            ..relativeLineTo(0, 52)
            ..relativeQuadraticBezierTo(0, 32, -28 * s, 32)
            ..relativeQuadraticBezierTo(28 * s, 0, 28 * s, 32)
            ..relativeLineTo(0, 52)
            ..relativeQuadraticBezierTo(0, 32, 30 * s, 32),
          paint,
        );
    brace(176, 1);
    brace(336, -1);
  }

  @override
  bool shouldRepaint(_MarkPainter old) => old.braces != braces || old.blank != blank;
}
