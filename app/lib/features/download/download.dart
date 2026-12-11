// Note and folder downloads: pure helpers (file names, which attachments a note embeds, the
// note's zip).
import 'dart:typed_data';

import 'package:archive/archive.dart';

import '../../api/models.dart';
import '../../core/links.dart' show resolveEmbed;
import '../../core/notetext.dart';

/// Where a zip keeps attachments: backend/src/jobs/export.ts ATTACHMENTS_DIR, so the embeds
/// resolve unchanged when the zip is opened as an Obsidian vault (or imported again).
const attachmentsDir = 'attachments';

typedef ZipAttachment = ({String name, List<int> bytes});

/// A zip of one note: [body] as `<noteName>` at the root, each attachment under
/// `attachments/<name>`. A name used twice (case-insensitive, as the export does) is kept
/// once, the first one winning; '/' and '\' in a name become '_'.
Uint8List buildNoteZip({
  required String noteName,
  required String body,
  required List<ZipAttachment> attachments,
}) {
  final archive = Archive()..add(ArchiveFile.string(noteName, body));
  final used = <String>{noteName.toLowerCase()};
  for (final a in attachments) {
    final path = '$attachmentsDir/${a.name.replaceAll(RegExp(r'[/\\]'), '_')}';
    if (!used.add(path.toLowerCase())) continue;
    // Most attachments (images, pdfs, media) are compressed already.
    archive.add(ArchiveFile.bytes(path, a.bytes)..compression = CompressionType.none);
  }
  return ZipEncoder().encodeBytes(archive);
}

/// One file of a skill zip: its path in the skill folder and its bytes; notes are compressed,
/// attachments (most already are) stored.
typedef SkillZipFile = ({String path, List<int> bytes, bool isNote});

/// A skill as Claude takes it ("Download for Claude"): its folder `<dir>/` holding
/// `SKILL.md` ([skillMd]) and the skill's other notes and files at their paths in the skill
/// folder. A path used twice (case-insensitive, SKILL.md included) is kept once, the first one
/// winning. Port of skillZip in web/src/download.ts.
Uint8List buildSkillZip({required String dir, required String skillMd, required List<SkillZipFile> files}) {
  final root = sanitizeFileName(dir, fallback: 'skill');
  final archive = Archive()..add(ArchiveFile.string('$root/SKILL.md', skillMd));
  final used = <String>{'skill.md'};
  for (final f in files) {
    if (!used.add(f.path.toLowerCase())) continue;
    final entry = ArchiveFile.bytes('$root/${f.path}', f.bytes);
    if (!f.isNote) entry.compression = CompressionType.none;
    archive.add(entry);
  }
  return ZipEncoder().encodeBytes(archive);
}

/// `<dir>.zip` for a skill downloaded for Claude.
String skillZipName(String dir) => '${sanitizeFileName(dir, fallback: 'skill')}.zip';

final _unsafe = RegExp(r'[/\\:*?"<>|\x00-\x1f\x7f]');
final _spaces = RegExp(r' {2,}');
final _edges = RegExp(r'^[\s.]+|[\s.]+$');
final _device = RegExp(r'^(con|prn|aux|nul|com[0-9]|lpt[0-9])$', caseSensitive: false);

/// Longest name kept (before an extension is added); file systems allow 255 bytes.
const maxFileNameChars = 120;

/// [name] made safe as a file name on Android, Linux, macOS and Windows: path separators,
/// reserved and control characters become '_', runs of spaces collapse, spaces and dots
/// at the ends go, device names (CON, LPT1…) get a '_'. [fallback] when nothing is left.
String sanitizeFileName(String name, {String fallback = 'note'}) {
  var s = name.replaceAll(_unsafe, '_').replaceAll(_spaces, ' ').replaceAll(_edges, '');
  if (s.length > maxFileNameChars) s = s.substring(0, maxFileNameChars).replaceAll(_edges, '');
  if (s.isEmpty) return fallback;
  if (_device.hasMatch(s)) return '${s}_';
  return s;
}

/// `<title>.md` for a note download.
String noteFileName(String title) => '${sanitizeFileName(title)}.md';

/// `<title>.zip` for a note with its attachments.
String noteZipName(String title) => '${sanitizeFileName(title)}.zip';

/// `<folder name>.zip` for a folder download ([folder] is a vault path).
String folderZipName(String folder) =>
    '${sanitizeFileName(folder.substring(folder.lastIndexOf('/') + 1), fallback: 'folder')}.zip';

final _hasExt = RegExp(r'\.[^./]+$');
final _mdExt = RegExp(r'\.md$', caseSensitive: false);

/// Whether [body] embeds a file (an embed with an extension other than .md; `![[Note]]`
/// embeds a note, not a file).
bool embedsFiles(String body) => embedTargets(body).any((t) => _hasExt.hasMatch(t) && !_mdExt.hasMatch(t));

/// The ready files of [files] that [body] (a note in [noteFolder]) embeds, in embed order,
/// each once. Resolved like the preview ([resolveEmbed], M11b); a path-style target that
/// matches no path (`attachments/b.png` from an export) falls back to its basename.
List<FileMeta> attachmentsFor(String body, List<FileMeta> files, {String noteFolder = ''}) {
  final ready = files.where((f) => f.ready).toList();
  final out = <FileMeta>[];
  final ids = <String>{};
  for (final t in embedTargets(body)) {
    final f = resolveEmbed(t, noteFolder, ready) ??
        (t.contains('/') ? resolveEmbed(t.substring(t.lastIndexOf('/') + 1), noteFolder, ready) : null);
    if (f != null && ids.add(f.id)) out.add(f);
  }
  return out;
}
