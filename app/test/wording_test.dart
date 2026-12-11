// The app says "library", never "vault": every string literal in lib/ is scanned for the old
// word. Identifiers (`vaultId`, `_VaultAction`), comments and the few literals below that are
// keys or paths rather than words someone reads may keep it.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// A piece of literal text in a string (interpolations split it), with its line.
typedef StringPiece = ({int line, String text});

/// The literal text of every string in Dart [source], skipping comments; `${…}` code inside a
/// string is scanned for strings too.
List<StringPiece> dartStrings(String source) {
  final out = <StringPiece>[];
  final s = source;
  final newlines = [for (var i = 0; i < s.length; i++) if (s.codeUnitAt(i) == 10) i];
  int lineAt(int i) => newlines.where((n) => n < i).length + 1;

  late int Function(int i, {required bool inBraces}) code;

  // Scans the string whose opening quote(s) start at [i]; returns the index after it.
  int string(int i, {required bool raw}) {
    final triple = s.startsWith("'''", i) || s.startsWith('"""', i);
    final close = triple ? s.substring(i, i + 3) : s[i];
    i += close.length;
    var start = i;
    var buf = StringBuffer();
    void flush() {
      if (buf.isNotEmpty) out.add((line: lineAt(start), text: buf.toString()));
      buf = StringBuffer();
    }

    while (i < s.length) {
      if (s.startsWith(close, i)) {
        flush();
        return i + close.length;
      }
      final c = s[i];
      if (!raw && c == r'\' && i + 1 < s.length) {
        buf.write(s[i + 1] == 'n' ? '\n' : s[i + 1]);
        i += 2;
      } else if (!raw && c == r'$' && i + 1 < s.length && s[i + 1] == '{') {
        flush();
        i = code(i + 2, inBraces: true);
        buf.write('…');
        start = i;
      } else if (!raw && c == r'$') {
        // `$name`: an identifier, not words; keep a placeholder so text either side stays apart.
        final m = RegExp(r'\$[A-Za-z_][A-Za-z0-9_]*').matchAsPrefix(s, i);
        buf.write('…');
        i += m?.group(0)?.length ?? 1;
      } else {
        buf.write(c);
        i++;
      }
    }
    flush();
    return i;
  }

  // Scans code from [i]; with [inBraces], stops after the `}` that closes an interpolation.
  code = (int i, {required bool inBraces}) {
    var depth = 0;
    while (i < s.length) {
      final c = s[i];
      if (s.startsWith('//', i)) {
        final end = s.indexOf('\n', i);
        i = end < 0 ? s.length : end;
      } else if (s.startsWith('/*', i)) {
        var nest = 0;
        do {
          if (s.startsWith('/*', i)) {
            nest++;
            i += 2;
          } else if (s.startsWith('*/', i)) {
            nest--;
            i += 2;
          } else {
            i++;
          }
        } while (nest > 0 && i < s.length);
      } else if (c == "'" || c == '"') {
        final raw = i > 0 && s[i - 1] == 'r' && (i < 2 || !RegExp(r'[A-Za-z0-9_$]').hasMatch(s[i - 2]));
        i = string(i, raw: raw);
      } else if (c == '{') {
        depth++;
        i++;
      } else if (c == '}') {
        if (inBraces && depth == 0) return i + 1;
        depth--;
        i++;
      } else {
        i++;
      }
    }
    return i;
  };

  code(0, inBraces: false);
  return out;
}

/// Literals (or parts of one) that say "vault" but are not words a person reads. Each is
/// removed before the check, so the rest of the same string is still checked.
final allowed = <RegExp>[
  // API paths: the HTTP API keeps /api/vaults.
  RegExp(r'^/api/vaults\b'),
  // Widget keys and other kebab-case ids, e.g. Key('share-vault').
  RegExp(r'^[a-z0-9]+(?:-[a-z0-9]+)+$'),
  // JSON fields of the API's responses ('vaults' in /api/me and its cached copy).
  RegExp(r'^vaults$'),
  // Obsidian's own word for a folder of notes, as in "an Obsidian vault".
  RegExp(r'\bObsidian vault\b'),
];

final oldWord = RegExp(r'\bvaults?\b', caseSensitive: false);

/// The pieces of [source] that still say "vault" once the allowed parts are removed.
List<StringPiece> offenders(String source) => [
  for (final p in dartStrings(source))
    if (oldWord.hasMatch(allowed.fold(p.text, (t, a) => t.replaceAll(a, '')))) p,
];

void main() {
  test('the scanner finds strings, interpolations and multi-line strings, not comments', () {
    const src = r'''
// A vault in a comment.
/* and a vault /* nested */ here */
final a = 'New vault';
final b = "Leave ${x ? 'this vault' : 'it'}";
final c = """
Switch vault""";
final d = r'raw vault';
final e = Key('share-vault');
final f = '/api/vaults/$id';
final g = 'like an Obsidian vault export';
final h = 'an Obsidian vault, not a vault';
''';
    expect(offenders(src).map((p) => p.text), [
      'New vault',
      'this vault',
      '\nSwitch vault',
      'raw vault',
      'an Obsidian vault, not a vault',
    ]);
  });

  test('no string in lib/ says vault', () {
    final found = <String>[];
    final files = Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'));
    for (final f in files) {
      for (final p in offenders(f.readAsStringSync())) {
        found.add('${f.path}:${p.line}: ${p.text.trim()}');
      }
    }
    expect(found, isEmpty, reason: 'Say "library" in text people read.');
  });
}
