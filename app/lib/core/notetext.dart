// Dart port of packages/core/src/notetext.ts (tasks, templates, daily notes). Keep the two
// in step; test/core/notetext_test.dart mirrors packages/core/test/m9.test.ts.
// rewriteWikilinks is not ported: relinking happens on the server.
import '../api/models.dart';

/* ── tasks ── */

class TaskLine {
  const TaskLine({required this.line, required this.text, required this.done});

  /// 1-based line number in the body.
  final int line;
  final String text;
  final bool done;

  @override
  bool operator ==(Object other) =>
      other is TaskLine && other.line == line && other.text == text && other.done == done;

  @override
  int get hashCode => Object.hash(line, text, done);

  @override
  String toString() => 'TaskLine($line, "$text", done: $done)';
}

/// `- [ ] text`, `* [x] text`, `1. [X] text` (also `+` and `1)`), any indentation.
final _task = RegExp(r'^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s*)(.*?)\s*$');
final _fenceOpen = RegExp(r'^ {0,3}(`{3,}|~{3,})(.*)$');
final _fenceClose = RegExp(r'^ {0,3}(`{3,}|~{3,})\s*$');

String _stripCr(String l) => l.endsWith('\r') ? l.substring(0, l.length - 1) : l;

/// For each line, whether it belongs to a fenced code block (fence lines included). An
/// unclosed fence runs to the end. Port of fenceMask in packages/core/src/markdown.ts.
List<bool> fenceMask(List<String> lines) {
  final mask = <bool>[];
  String? ch;
  var len = 0;
  for (final line in lines) {
    if (ch != null) {
      mask.add(true);
      final run = _fenceClose.firstMatch(line)?.group(1) ?? '';
      if (run.isNotEmpty && run[0] == ch && run.length >= len) ch = null;
      continue;
    }
    final open = _fenceOpen.firstMatch(line);
    final run = open?.group(1);
    if (run != null && !(run[0] == '`' && (open!.group(2) ?? '').contains('`'))) {
      ch = run[0];
      len = run.length;
      mask.add(true);
      continue;
    }
    mask.add(false);
  }
  return mask;
}

/// Every task line outside fenced code, in document order.
List<TaskLine> extractTasks(String body) {
  final ls = [for (final l in body.split('\n')) _stripCr(l)];
  final inFence = fenceMask(ls);
  final out = <TaskLine>[];
  for (var i = 0; i < ls.length; i++) {
    if (inFence[i]) continue;
    final m = _task.firstMatch(ls[i]);
    if (m == null) continue;
    out.add(TaskLine(line: i + 1, text: m.group(4) ?? '', done: m.group(2) != ' '));
  }
  return out;
}

/// Flip the checkbox on 1-based [line]. Null when that line is not a task outside code (or,
/// with [expectedText], when its text no longer matches: the note changed since the task
/// list was built). Line endings and everything else are preserved.
({String body, bool done})? toggleTaskLine(String body, int line, {String? expectedText}) {
  final ls = body.split('\n');
  final i = line - 1;
  if (i < 0 || i >= ls.length) return null;
  if (fenceMask([for (final l in ls) _stripCr(l)])[i]) return null;
  final raw = ls[i];
  final cr = raw.endsWith('\r') ? '\r' : '';
  final text = _stripCr(raw);
  final m = _task.firstMatch(text);
  if (m == null) return null;
  if (expectedText != null && (m.group(4) ?? '') != expectedText.trim()) return null;
  final done = m.group(2) == ' ';
  final prefixLen = (m.group(1) ?? '').length;
  ls[i] = '${text.substring(0, prefixLen)}${done ? 'x' : ' '}${text.substring(prefixLen + 1)}$cr';
  return (body: ls.join('\n'), done: done);
}

/* ── templates / daily ── */

const _days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const _months = [
  'January', 'February', 'March', 'April', 'May', 'June', //
  'July', 'August', 'September', 'October', 'November', 'December',
];

String _pad(int n, [int w = 2]) => n.toString().padLeft(w, '0');

final _dateToken = RegExp(r'\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|mm|ss');

/// Local-time date formatting with moment-style tokens: YYYY YY MMMM MMM MM M DD D dddd ddd
/// HH mm ss. Text in `[brackets]` is literal.
String formatDate(DateTime d, String fmt) {
  // DateTime.weekday: Monday = 1 .. Sunday = 7; JS getDay: Sunday = 0.
  final day = _days[d.weekday % 7];
  final month = _months[d.month - 1];
  return fmt.replaceAllMapped(_dateToken, (m) {
    final literal = m.group(1);
    if (literal != null) return literal;
    return switch (m.group(0)!) {
      'YYYY' => '${d.year}',
      'YY' => _pad(d.year % 100),
      'MMMM' => month,
      'MMM' => month.substring(0, 3),
      'MM' => _pad(d.month),
      'M' => '${d.month}',
      'dddd' => day,
      'ddd' => day.substring(0, 3),
      'DD' => _pad(d.day),
      'D' => '${d.day}',
      'HH' => _pad(d.hour),
      'mm' => _pad(d.minute),
      'ss' => _pad(d.second),
      final t => t,
    };
  });
}

final _templateVar = RegExp(r'\{\{\s*(date|time|title)(?::([^}]*))?\s*\}\}');

/// `{{date}}` (YYYY-MM-DD), `{{date:FORMAT}}`, `{{time}}` (HH:mm), `{{title}}`; others kept.
String applyTemplate(String tpl, {required DateTime now, required String title}) =>
    tpl.replaceAllMapped(_templateVar, (m) {
      final name = m.group(1);
      final fmt = m.group(2)?.trim() ?? '';
      if (name == 'title') return title;
      if (name == 'time') return formatDate(now, fmt.isEmpty ? 'HH:mm' : fmt);
      return formatDate(now, fmt.isEmpty ? 'YYYY-MM-DD' : fmt);
    });

/// Vault-relative path of the daily note for [now].
String dailyNotePath(VaultSettings settings, DateTime now) {
  final name = '${formatDate(now, settings.dailyFormat)}.md';
  final folder = settings.dailyFolder.replaceAll(RegExp(r'^/+|/+$'), '');
  return folder.isEmpty ? name : '$folder/$name';
}

/* ── embeds ── */

/// Blank out inline code spans (a backtick run closed by a run of equal length) with spaces,
/// keeping the line's length. Port of maskInlineCode in packages/core/src/markdown.ts.
String maskInlineCode(String line) {
  final out = StringBuffer();
  var i = 0;
  while (i < line.length) {
    if (line[i] != '`') {
      out.write(line[i++]);
      continue;
    }
    var j = i;
    while (j < line.length && line[j] == '`') {
      j++;
    }
    final run = j - i;
    var k = j;
    var end = -1;
    while (k < line.length) {
      final next = line.indexOf('`', k);
      if (next < 0) break;
      var e = next;
      while (e < line.length && line[e] == '`') {
        e++;
      }
      if (e - next == run) {
        end = e;
        break;
      }
      k = e;
    }
    if (end < 0) {
      out.write(line.substring(i, j)); // no closer: literal backticks
      i = j;
    } else {
      out.write(' ' * (end - i));
      i = end;
    }
  }
  return out.toString();
}

final _embed = RegExp(r'!\[\[([^\]\[\n]*)\]\]');

/// The targets of the `![[…]]` embeds outside code, alias and heading dropped, in document
/// order; each once (case-insensitive, the first spelling kept). Like embedTargets in
/// backend/src/handlers/public.ts, which lowercases instead.
List<String> embedTargets(String body) {
  final lines = [for (final l in body.split('\n')) _stripCr(l)];
  final inFence = fenceMask(lines);
  final seen = <String>{};
  final out = <String>[];
  for (var i = 0; i < lines.length; i++) {
    if (inFence[i]) continue;
    for (final m in _embed.allMatches(maskInlineCode(lines[i]))) {
      final target = (m[1] ?? '').split('|').first.split('#').first.trim();
      if (target.isNotEmpty && seen.add(target.toLowerCase())) out.add(target);
    }
  }
  return out;
}

/* ── preview excerpt (M13) ── */

/// The lines after a leading frontmatter block (`---` … `---` or `...`); an unterminated
/// block is not frontmatter. Port of splitNoteFrontmatter in packages/core/src/markdown.ts.
List<String> _withoutFrontmatter(List<String> lines) {
  if (lines.isEmpty || lines.first.trimRight() != '---') return lines;
  for (var i = 1; i < lines.length; i++) {
    final l = lines[i].trimRight();
    if (l == '---' || l == '...') return lines.sublist(i + 1);
  }
  return lines;
}

final _headingMarks = RegExp(r'^\s{0,3}#{1,6}\s+');
final _closingHeadingMarks = RegExp(r'\s#+\s*$');
final _quoteMarks = RegExp(r'^(\s*>)+\s?');
final _bulletMarks = RegExp(r'^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?');
final _rule = RegExp(r'^\s*([-*_])(\s*\1){2,}\s*$');
final _embedAny = RegExp(r'!\[\[[^\]\n]*\]\]');
final _image = RegExp(r'!\[[^\]\n]*\]\([^)\n]*\)');
final _wikilinkAny = RegExp(r'\[\[([^\]\[\n]*)\]\]');
final _mdLink = RegExp(r'\[([^\]\n]*)\]\([^)\n]*\)');
final _strongEtc = RegExp(r'\*\*|__|~~|`');
final _singleEmphasis = RegExp(r'(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)');
final _space = RegExp(r'\s+');
final _trailingPunct = RegExp(r'[\s.,;:!?-]+$');

final _blockStart = RegExp(r'^\s{0,3}#{1,6}\s|^\s*(?:[-*+]|\d+[.)])\s');
final _endsSentence = RegExp(r'[.!?:;…]\s*$');

/// One line of a preview without its markup. Headings and list items are separate thoughts:
/// they end with a full stop so they don't run into the next line once newlines collapse.
String _excerptLine(String line) {
  final plain = line
      .replaceFirst(_headingMarks, '')
      .replaceFirst(_closingHeadingMarks, '')
      .replaceFirst(_quoteMarks, '')
      .replaceFirst(_bulletMarks, '')
      .replaceFirst(_rule, '');
  final block = _blockStart.hasMatch(line);
  return block && plain.trim().isNotEmpty && !_endsSentence.hasMatch(plain) ? '${plain.trimRight()}.' : plain;
}

/// M13 link previews: the start of a note as plain text, at most [max] characters (plus an
/// ellipsis when cut, on a word boundary). Frontmatter, fenced code, embeds and Markdown
/// markup (headings, lists, tasks, quotes, emphasis, links) are dropped; whitespace
/// collapses. Port of previewExcerpt in packages/core/src/notetext.ts; keep them in step.
String previewExcerpt(String markdown, int max) {
  final lines = [for (final l in _withoutFrontmatter(markdown.split('\n'))) _stripCr(l)];
  final inFence = fenceMask(lines);
  final kept = <String>[
    for (var i = 0; i < lines.length; i++)
      if (!inFence[i]) _excerptLine(lines[i]),
  ];
  final text = kept
      .join(' ')
      .replaceAll(_embedAny, '')
      .replaceAll(_image, '')
      .replaceAllMapped(_wikilinkAny, (m) {
        final parts = (m[1] ?? '').split('|');
        final alias = parts.length > 1 ? parts[1].trim() : '';
        if (alias.isNotEmpty) return alias;
        final target = parts[0].split('#');
        final name = target[0].trim();
        final heading = target.length > 1 ? target[1] : '';
        return heading.isNotEmpty ? '$name › ${heading.trim()}' : name;
      })
      .replaceAllMapped(_mdLink, (m) => m[1] ?? '')
      .replaceAll(_strongEtc, '')
      .replaceAllMapped(_singleEmphasis, (m) => '${m[1]}${m[2]}')
      .replaceAll(_space, ' ')
      .trim();
  if (text.length <= max) return text;
  final cut = text.substring(0, max + 1);
  final space = cut.lastIndexOf(' ');
  final head = space > 0 ? cut.substring(0, space) : text.substring(0, max);
  return '${head.replaceFirst(_trailingPunct, '')}…';
}
