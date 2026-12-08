// The [[ ]] mark from the launcher icon (assets/icon/*.svg), drawn in code so it scales and
// follows the theme's accent.
import 'package:flutter/material.dart';

class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 72});
  final double size;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      label: 'Notes',
      image: true,
      child: Container(
        width: size,
        height: size,
        decoration: BoxDecoration(color: scheme.primary, borderRadius: BorderRadius.circular(size * 0.24)),
        child: CustomPaint(painter: _BracketsPainter(scheme.onPrimary)),
      ),
    );
  }
}

class _BracketsPainter extends CustomPainter {
  _BracketsPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    // Same geometry as assets/icon/legacy.svg: a 512 box, brackets scaled 1.05 about the centre.
    final k = size.width / 512;
    canvas
      ..translate(size.width / 2, size.height / 2)
      ..scale(k * 1.05)
      ..translate(-256, -256);
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 20
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.butt;
    void bracket(double x, double dir) => canvas.drawPath(
          Path()
            ..moveTo(x + 24 * dir, 168)
            ..lineTo(x, 168)
            ..lineTo(x, 344)
            ..lineTo(x + 24 * dir, 344),
          paint,
        );
    bracket(150, 1);
    bracket(202, 1);
    bracket(310, -1);
    bracket(362, -1);
  }

  @override
  bool shouldRepaint(_BracketsPainter old) => old.color != color;
}
