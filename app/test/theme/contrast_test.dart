// Every text and background pair of the look meets WCAG AA (4.5:1), in light and dark, for every
// highlighter pen. Reads the colours from NotesTokens, so a retuned value is checked as written
// (spec "Verification"; the web's twin is web/test/contrast.test.ts).
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/settings/app_settings.dart';
import 'package:notes_app/theme/app_theme.dart';

double _luminance(Color c) {
  double ch(double s) => s <= 0.03928 ? s / 12.92 : math.pow((s + 0.055) / 1.055, 2.4).toDouble();
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

double contrast(Color a, Color b) {
  final la = _luminance(a), lb = _luminance(b);
  return (math.max(la, lb) + 0.05) / (math.min(la, lb) + 0.05);
}

void main() {
  test('the tokens match the web (light)', () {
    final t = NotesTokens.light(pens.first.color);
    expect(t.ink, const Color(0xFF1A2DB8));
    expect(t.hlInk, const Color(0xFF0B1446));
    expect(t.pane, const Color(0xFFFFFFFF));
    // The swipes are the pen over white at 30% and 15% (#FFE2BF, #FFF1DF for orange, within
    // a step of rounding).
    expect(contrast(t.accentSoft, const Color(0xFFFFE2BF)), lessThan(1.02));
    expect(contrast(t.accentSofter, const Color(0xFFFFF1DF)), lessThan(1.02));
  });

  for (final pen in pens) {
    for (final brightness in Brightness.values) {
      test('${pen.name} pen, ${brightness.name}', () {
        final t = brightness == Brightness.light ? NotesTokens.light(pen.color) : NotesTokens.dark(pen.color);
        final pairs = <String, (Color, Color)>{
          for (final (name, bg) in [
            ('pane', t.pane),
            ('pane2', t.pane2),
            ('accentSoft', t.accentSoft),
            ('accentSofter', t.accentSofter),
          ]) ...{
            'ink on $name': (t.ink, bg),
            'ink2 on $name': (t.ink2, bg),
            'muted on $name': (t.muted, bg),
          },
          'ink on selection': (t.ink, t.selection),
          'hlInk on hl': (t.hlInk, t.hl),
          'pane on ink (main button)': (t.pane, t.ink),
          'pane on danger (danger button)': (t.pane, t.danger),
          'danger on pane': (t.danger, t.pane),
        };
        final failures = [
          for (final e in pairs.entries)
            if (contrast(e.value.$1, e.value.$2) < 4.5) '${e.key}: ${contrast(e.value.$1, e.value.$2).toStringAsFixed(2)}',
        ];
        expect(failures, isEmpty);
      });
    }
  }
}
