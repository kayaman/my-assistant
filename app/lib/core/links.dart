// Dart ports of packages/core/src/links.ts ([resolveWikilink]) and web/src/links.ts
// ([parseWikilink], [resolveNoteLink], [newNotePathFor]). Keep them in step with the TS.
import '../api/models.dart';
import 'paths.dart';

typedef LinkCandidate = ({String id, String path});

int _byPath(LinkCandidate a, LinkCandidate b) => a.path.compareTo(b.path);

final _mdSuffix = RegExp(r'\.md$', caseSensitive: false);

/// Resolve the note id that `[[target]]` points at, or null.
///
/// - Target with '/': exact full-path match, case-insensitive, '.md' optional.
/// - Otherwise: match by title (basename without '.md'), case-insensitive.
String? resolveWikilink(String target, String fromPath, List<LinkCandidate> candidates) {
  final t = target.trim().replaceAll(r'\', '/').replaceFirst(RegExp(r'^/+'), '');

  if (t.contains('/')) {
    final key = t.replaceFirst(_mdSuffix, '').toLowerCase();
    final hits = candidates.where((c) {
      final p = c.path.toLowerCase();
      return p == key || p.replaceFirst(RegExp(r'\.md$'), '') == key;
    }).toList()
      ..sort(_byPath);
    return hits.isEmpty ? null : hits.first.id;
  }

  final wanted = t.replaceFirst(_mdSuffix, '').toLowerCase();
  final hits = candidates.where((c) => titleFromPath(c.path).toLowerCase() == wanted).toList()
    ..sort(_byPath);

  // TODO(user): keep in sync with packages/core/src/links.ts tie-break.
  // Today: first match (lowest path in sort order). `fromPath` is unused until a
  // tie-break that needs it (same folder) is chosen there.
  return hits.isEmpty ? null : hits.first.id;
}

/// The parts of `[[target#heading|alias]]`.
class Wikilink {
  const Wikilink({required this.target, this.heading, this.alias});
  final String target;
  final String? heading;
  final String? alias;

  @override
  bool operator ==(Object other) =>
      other is Wikilink && other.target == target && other.heading == heading && other.alias == alias;
  @override
  int get hashCode => Object.hash(target, heading, alias);
  @override
  String toString() => 'Wikilink($target, heading: $heading, alias: $alias)';
}

(String, String?) _splitOnce(String s, String sep) {
  final i = s.indexOf(sep);
  return i < 0 ? (s, null) : (s.substring(0, i), s.substring(i + 1));
}

/// Split the inside of `[[target#heading|alias]]`.
Wikilink parseWikilink(String raw) {
  final (left, alias) = _splitOnce(raw, '|');
  final (target, heading) = _splitOnce(left, '#');
  final h = heading?.trim() ?? '';
  final a = alias?.trim() ?? '';
  return Wikilink(
    target: target.trim(),
    heading: h.isEmpty ? null : h,
    alias: a.isEmpty ? null : a,
  );
}

/// Find the note a raw wikilink points at, using the core rule ([resolveWikilink]).
NoteMeta? resolveNoteLink(String raw, List<NoteMeta> notes, [String fromPath = '']) {
  final target = parseWikilink(raw).target;
  if (target.isEmpty) return null;
  final id = resolveWikilink(target, fromPath, [for (final n in notes) (id: n.id, path: n.path)]);
  if (id == null) return null;
  for (final n in notes) {
    if (n.id == id) return n;
  }
  return null;
}

/// Where clicking a dangling `[[target]]` creates the note: the vault root, or its own path.
String newNotePathFor(String raw) => '${parseWikilink(raw).target.replaceFirst(_mdSuffix, '')}.md';

/// The attachment name an `![[name|...]]` embed points at (web/src/files/upload.ts).
String embedTarget(String raw) => raw.split('|').first.trim();
