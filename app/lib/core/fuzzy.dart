// Fuzzy title matching for the command sheet. Port of web/src/fuzzy.ts (fuzzyScore,
// fuzzyFilter) plus the "recent first" rule of the web quick switcher. Keep them in step.
import 'dart:math' show max;

import '../api/models.dart';

/// Scores [query] as a case-insensitive subsequence of [text]. Higher is better; -1 = no
/// match. Rewards consecutive runs, matches at word starts, and a match at the very start.
double fuzzyScore(String query, String text) {
  final q = query.toLowerCase();
  final t = text.toLowerCase();
  if (q.isEmpty) return 0;
  var score = 0.0;
  var ti = 0;
  var run = 0;
  for (final ch in q.split('')) {
    final found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    final prev = found == 0 ? '' : t[found - 1];
    final wordStart = found == 0 || prev == ' ' || prev == '/' || prev == '-' || prev == '_';
    run = found == ti ? run + 1 : 0;
    score += 1 + run * 2 + (wordStart ? 3 : 0) + (found == 0 ? 4 : 0);
    ti = found + 1;
  }
  // Prefer shorter texts among equal matches.
  return score - t.length * 0.01;
}

/// Notes whose title or path fuzzy-match [query], best first (title matches weigh more).
/// Ties go to the more recently opened note ([recent]: newest first), then by path. An
/// empty query lists the [recent] notes first, then every other note by path.
List<NoteMeta> noteMatches(String query, List<NoteMeta> notes, {List<String> recent = const []}) {
  final rank = {for (var i = 0; i < recent.length; i++) recent[i]: i};
  int byRecent(NoteMeta a, NoteMeta b) {
    final ra = rank[a.id] ?? recent.length;
    final rb = rank[b.id] ?? recent.length;
    return ra != rb ? ra.compareTo(rb) : a.path.toLowerCase().compareTo(b.path.toLowerCase());
  }

  if (query.trim().isEmpty) return [...notes]..sort(byRecent);
  final scored = <(NoteMeta, double)>[];
  for (final n in notes) {
    final title = fuzzyScore(query.trim(), n.title);
    final path = fuzzyScore(query.trim(), n.path);
    final s = max(title >= 0 ? title + 2 : -1.0, path);
    if (s >= 0) scored.add((n, s));
  }
  scored.sort((a, b) {
    final d = b.$2.compareTo(a.$2);
    return d != 0 ? d : byRecent(a.$1, b.$1);
  });
  return [for (final (n, _) in scored) n];
}
