// Dart port of packages/core/src/paths.ts. Keep the two in step.
//
// Vault path rules. Paths are vault-relative, '/'-separated, with no leading or trailing
// slash. Case is preserved; uniqueness is decided by [pathKey].

/// Thrown by [normalizePath] for input that cannot be a vault path.
class InvalidPathException implements Exception {
  const InvalidPathException();
  @override
  String toString() => 'invalid path';
}

final _badSegmentChars = RegExp(r'[:*?"<>|\u0000-\u001f\u007f]');
final _mdSuffix = RegExp(r'\.md$', caseSensitive: false);

/// Canonicalize user input into a vault path, or throw [InvalidPathException].
String normalizePath(String input) {
  final segments = <String>[];
  for (final raw in input.trim().replaceAll(r'\', '/').split('/')) {
    final seg = raw.trim();
    if (raw.isEmpty) continue; // repeated or leading/trailing '/'
    if (seg == '.') continue;
    if (seg.isEmpty || seg.startsWith('.') || _badSegmentChars.hasMatch(seg)) {
      throw const InvalidPathException();
    }
    segments.add(seg);
  }
  if (segments.isEmpty) throw const InvalidPathException();
  return segments.join('/');
}

String _basename(String p) => p.substring(p.lastIndexOf('/') + 1);

/// True when the path ends in '.md' (any case) with a non-empty basename.
bool isNotePath(String p) {
  final name = _basename(p);
  return _mdSuffix.hasMatch(name) && name.substring(0, name.length - 3).trim().isNotEmpty;
}

/// Basename without a trailing '.md'.
String titleFromPath(String p) => _basename(p).replaceFirst(_mdSuffix, '');

/// Where an attachment goes when there is no folder to put it in (an upload from a note at
/// the top level or with nothing open, a top-level zip entry): files never sit at the top
/// level.
const filesFolder = 'Files';

/// The folder an upload goes to: the open note's folder, else [filesFolder].
String uploadFolder(String? noteFolder) =>
    noteFolder == null || noteFolder.isEmpty ? filesFolder : noteFolder;

/// Containing folder; '' for a root-level path.
String parentFolder(String p) {
  final i = p.lastIndexOf('/');
  return i < 0 ? '' : p.substring(0, i);
}

/// All folders above the path, outermost first: 'a/b/c.md' -> ['a', 'a/b'].
List<String> ancestorFolders(String p) {
  final parts = p.split('/')..removeLast();
  return [for (var i = 0; i < parts.length; i++) parts.sublist(0, i + 1).join('/')];
}

/// Lowercase form used for case-insensitive uniqueness checks.
String pathKey(String p) => p.toLowerCase();

/// True when [p] is [folder] or lies below it (case-insensitive). '' is the root.
bool isUnderFolder(String p, String folder) {
  if (folder.isEmpty) return true;
  final k = pathKey(p);
  final f = pathKey(folder);
  return k == f || k.startsWith('$f/');
}

/// Path [p] after moving folder [from] to [to] (M12): the [from] prefix is replaced by
/// [to], the rest keeps its casing. Paths outside [from] come back unchanged.
String remapPath(String p, String from, String to) {
  if (from.isEmpty || !isUnderFolder(p, from)) return p;
  return to + p.substring(from.length);
}

/// Why a folder move is refused, before looking at the vault: 'invalid_path' when [to] is
/// [from] itself or lies inside it. A case-only rename ('a' -> 'A') is allowed.
String? checkFolderMove(String from, String to) {
  if (from == to) return 'invalid_path';
  if (pathKey(from) == pathKey(to)) return null;
  return isUnderFolder(to, from) ? 'invalid_path' : null;
}
