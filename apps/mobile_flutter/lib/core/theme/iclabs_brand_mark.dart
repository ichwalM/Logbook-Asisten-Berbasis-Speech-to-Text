import 'package:flutter/material.dart';

/// Editorial "Lab Journal" geometric IC emblem for ICLABS.
/// Pixel-aligned with `apps/admin_web/public/iclabs-mark.svg` and `BrandMark.tsx`.
class IclabsBrandMark extends StatelessWidget {
  final double size;

  const IclabsBrandMark({
    super.key,
    this.size = 44,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: _IclabsBrandMarkPainter(),
      ),
    );
  }
}

class _IclabsBrandMarkPainter extends CustomPainter {
  static const Color _paper = Color(0xFFF6F1E4);
  static const Color _sheet = Color(0xFFFFFDF7);
  static const Color _ink = Color(0xFF232920);
  static const Color _rule = Color(0xFFDED8C9);
  static const Color _ruleStrong = Color(0xFFC8C0AE);
  static const Color _stamp = Color(0xFFA33B28);
  static const Color _olive = Color(0xFF3B513C);

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 64.0;
    canvas.save();
    canvas.scale(s, s);

    // Outer warm paper seal plate
    final outerRect = RRect.fromRectAndRadius(
      const Rect.fromLTWH(2, 2, 60, 60),
      const Radius.circular(10),
    );
    canvas.drawRRect(outerRect, Paint()..color = _paper);
    canvas.drawRRect(
      outerRect,
      Paint()
        ..color = _ink
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3.0,
    );

    // Inner hairline ledger calibration frame
    final innerRect = RRect.fromRectAndRadius(
      const Rect.fromLTWH(8.5, 8.5, 47, 47),
      const Radius.circular(5.5),
    );
    canvas.drawRRect(innerRect, Paint()..color = _sheet);
    canvas.drawRRect(
      innerRect,
      Paint()
        ..color = _ruleStrong
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.25,
    );

    // Subtle journal margin rule
    canvas.drawLine(
      const Offset(25.5, 12.5),
      const Offset(25.5, 51.5),
      Paint()
        ..color = _rule
        ..strokeWidth = 1.25,
    );

    // Monogram I: architectural ledger pillar with serif cap & foot
    final serifPaint = Paint()
      ..color = _ink
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3.2
      ..strokeCap = StrokeCap.square;
    canvas.drawLine(const Offset(14.5, 18.5), const Offset(22.5, 18.5), serifPaint);
    canvas.drawLine(const Offset(14.5, 45.5), const Offset(22.5, 45.5), serifPaint);
    canvas.drawRect(const Rect.fromLTWH(16, 18.5, 5, 27), Paint()..color = _ink);

    // Monogram C: open architectural bracket connecting distributed nodes
    final cPath = Path()
      ..moveTo(44.5, 20.5)
      ..lineTo(32, 20.5)
      ..lineTo(32, 43.5)
      ..lineTo(44.5, 43.5);
    canvas.drawPath(
      cPath,
      Paint()
        ..color = _ink
        ..style = PaintingStyle.stroke
        ..strokeWidth = 5.0
        ..strokeCap = StrokeCap.square
        ..strokeJoin = StrokeJoin.miter,
    );

    // Primary live node (stamp-red accent)
    canvas.drawCircle(const Offset(46.5, 20.5), 4.8, Paint()..color = _stamp);
    // Secondary operational node (olive ink)
    canvas.drawCircle(const Offset(46.5, 43.5), 4.2, Paint()..color = _olive);

    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
