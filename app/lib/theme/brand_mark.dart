// The {{ }} mark from the launcher icon (assets/icon/*.svg) and the web (web/src/ui/BrandMark.tsx),
// drawn in code so it scales and follows the theme's accent.
import 'package:flutter/material.dart';

import '../core/brand.dart';

class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 72});
  final double size;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      label: brand,
      image: true,
      child: Container(
        width: size,
        height: size,
        decoration: BoxDecoration(color: scheme.primary, borderRadius: BorderRadius.circular(size * 112 / 512)),
        child: CustomPaint(painter: _BracesPainter(scheme.onPrimary)),
      ),
    );
  }
}

class _BracesPainter extends CustomPainter {
  _BracesPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    // Same geometry as assets/icon/legacy.svg: a 512 box, braces scaled 1.05 about the centre.
    final k = size.width / 512;
    canvas
      ..translate(size.width / 2, size.height / 2)
      ..scale(k * 1.05)
      ..translate(-256, -256);
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 22
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round;
    // One brace from its top end at x; s = 1 opens right ({), -1 opens left (}).
    void brace(double x, double s) => canvas.drawPath(
          Path()
            ..moveTo(x, 150)
            ..relativeQuadraticBezierTo(-22 * s, 0, -22 * s, 24)
            ..relativeLineTo(0, 58)
            ..relativeQuadraticBezierTo(0, 24, -20 * s, 24)
            ..relativeQuadraticBezierTo(20 * s, 0, 20 * s, 24)
            ..relativeLineTo(0, 58)
            ..relativeQuadraticBezierTo(0, 24, 22 * s, 24),
          paint,
        );
    brace(150, 1);
    brace(220, 1);
    brace(362, -1);
    brace(292, -1);
  }

  @override
  bool shouldRepaint(_BracesPainter old) => old.color != color;
}
