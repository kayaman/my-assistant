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

/// A file as [resolveEmbed] needs it; `folder` '' = vault root (pre-M11b items).
abstract interface class EmbedCandidate {
  String get id;
  String get name;
  String get folder;
}

String _embedPath(EmbedCandidate c) => c.folder.isEmpty ? c.name : '${c.folder}/${c.name}';

/// M11b: the file `![[target]]` in a note inside [noteFolder] ('' = root) points at. Port
/// of resolveEmbed in packages/core/src/links.ts; keep them in step.
///
/// 1. Target with '/': exact vault path (case-insensitive), nothing else.
/// 2. Same folder as the note, then each ancestor folder up to the root. Every pre-M11b
///    file lives at the root, so its embeds keep resolving.
/// 3. Anywhere else: the shortest path (fewest segments), then alphabetical.
/// `|alias` and `#fragment` are ignored.
T? resolveEmbed<T extends EmbedCandidate>(String target, String noteFolder, Iterable<T> files) {
  final t = target
      .split(RegExp(r'[|#]'))
      .first
      .trim()
      .replaceAll(r'\', '/')
      .replaceFirst(RegExp(r'^/+'), '')
      .toLowerCase();
  if (t.isEmpty) return null;

  if (t.contains('/')) {
    for (final c in files) {
      if (_embedPath(c).toLowerCase() == t) return c;
    }
    return null;
  }

  final named = [for (final c in files) if (c.name.toLowerCase() == t) c];
  if (named.isEmpty) return null;

  final segs = noteFolder.toLowerCase().split('/').where((s) => s.isNotEmpty).toList();
  for (var n = segs.length; n >= 0; n--) {
    final folder = segs.take(n).join('/');
    for (final c in named) {
      if (c.folder.toLowerCase() == folder) return c;
    }
  }

  int depth(T c) => _embedPath(c).split('/').length;
  named.sort((a, b) {
    final d = depth(a) - depth(b);
    if (d != 0) return d;
    return _embedPath(a).toLowerCase().compareTo(_embedPath(b).toLowerCase());
  });
  return named.first;
}
