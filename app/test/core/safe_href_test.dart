// Port of web/test/safeHref.test.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/core/safe_href.dart';

void main() {
  const base = 'https://notes.example';

  const rejected = [
    'javascript:alert(1)',
    '  JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\x00javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    ' https://x',
    '\x01https://x',
    '',
    'http://[bad',
  ];
  for (final raw in rejected) {
    test('rejects ${raw.codeUnits}', () => expect(safeHref(raw, base: base), isNull));
  }

  const allowed = {
    'https://x': 'https://x/',
    'http://example.com/a?b=c#d': 'http://example.com/a?b=c#d',
    'mailto:a@b': 'mailto:a@b',
    'HTTPS://Example.com': 'https://example.com/',
  };
  allowed.forEach((raw, href) {
    test('allows $raw', () => expect(safeHref(raw, base: base), href));
  });

  test('resolves relative links against the base', () {
    expect(safeHref('/docs/x', base: base), 'https://notes.example/docs/x');
  });

  test('rejects relative links without a base (no page origin in the app)', () {
    expect(safeHref('/docs/x'), isNull);
  });
}
