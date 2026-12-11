/// Skills: Claude's Agent Skills kept in a vault. A folder directly under `Skills/` that
/// holds a note `SKILL.md` is a skill; every other note and attachment under it is one of the
/// skill's files. Port of packages/core/src/skills.ts; keep them in step.
library;

import '../api/models.dart';
import 'paths.dart';
import 'prompts.dart' show frontmatterField, splitNoteFrontmatter;

/// The folder whose sub-folders are skills (any case).
const skillsFolder = 'Skills';

/// The note that makes a folder a skill (any case).
const skillFile = 'SKILL.md';

/// At most this many skills are listed to Claude (the apps list them all).
const maxSkills = 100;

/// Claude's limits on a skill's frontmatter.
const maxSkillName = 64;
const maxSkillDescription = 1024;

final _nameRule = RegExp(r'^[a-z0-9-]+$');
final _prefix = '${pathKey(skillsFolder)}/';

/// True for a path inside the skills folder (any depth).
bool isSkillPath(String path) => pathKey(path).startsWith(_prefix);

/// `Skills/<dir>/SKILL.md` → `<dir>`; null for any other path (deeper ones included).
String? skillDirOf(String path) {
  if (!isSkillPath(path)) return null;
  final rest = path.substring(_prefix.length).split('/');
  if (rest.length != 2 || pathKey(rest[1]) != pathKey(skillFile) || rest[0].isEmpty) return null;
  return rest[0];
}

/// A folder path `Skills/<dir>` → `<dir>`; null for any other folder.
String? skillFolderDir(String folder) {
  if (!isSkillPath(folder)) return null;
  final rest = folder.substring(_prefix.length);
  return rest.isNotEmpty && !rest.contains('/') ? rest : null;
}

/// A parsed `SKILL.md`.
class Skill {
  const Skill({
    required this.dir,
    required this.name,
    required this.description,
    required this.instructions,
    required this.problems,
  });

  /// The folder under Skills/, as stored.
  final String dir;

  /// Frontmatter `name` ('' when missing).
  final String name;

  /// Frontmatter `description` ('' when missing).
  final String description;

  /// The body after the frontmatter, trimmed.
  final String instructions;

  /// What Claude would refuse in the frontmatter, in words; empty for a good skill.
  final List<String> problems;
}

/// What is wrong with a skill's name and description (Claude's rules).
List<String> skillProblems(String name, String description) => [
      if (name.isEmpty)
        'No name in the frontmatter.'
      else if (!_nameRule.hasMatch(name))
        'The name may only use lowercase letters, digits and hyphens.'
      else if (name.length > maxSkillName)
        'The name is over $maxSkillName characters.',
      if (description.isEmpty)
        'No description in the frontmatter.'
      else if (description.length > maxSkillDescription)
        'The description is over $maxSkillDescription characters.',
    ];

/// The skill whose `SKILL.md` is at [path] (`Skills/<dir>/SKILL.md`) with this [body].
Skill parseSkill(String path, String body) {
  final s = splitNoteFrontmatter(body);
  final name = (frontmatterField(s.front, 'name') ?? '').trim();
  final description = (frontmatterField(s.front, 'description') ?? '').trim();
  return Skill(
    dir: skillDirOf(path) ?? '',
    name: name,
    description: description,
    instructions: s.body.trim(),
    problems: skillProblems(name, description),
  );
}

/// One of a skill's files: a note or an attachment, by its [path] inside the skill folder.
class SkillFile {
  const SkillFile({required this.path, required this.isNote, required this.id, this.size = 0, this.contentType = ''});
  final String path;
  final bool isNote;
  final String id;

  /// Attachments only.
  final int size;
  final String contentType;
}

/// The files of skill [dir]: every note and attachment under `Skills/<dir>/` (any depth, any
/// case) except its SKILL.md, sorted by path.
List<SkillFile> skillFiles(String dir, {required List<NoteMeta> notes, List<TreeFile> files = const []}) {
  final base = '$_prefix${pathKey(dir)}/';
  final out = <SkillFile>[
    for (final n in notes)
      if (pathKey(n.path).startsWith(base) && pathKey(n.path.substring(base.length)) != pathKey(skillFile))
        SkillFile(path: n.path.substring(base.length), isNote: true, id: n.id),
    for (final f in files)
      if (pathKey('${f.folder}/${f.name}').startsWith(base))
        SkillFile(
          path: '${f.folder}/${f.name}'.substring(base.length),
          isNote: false,
          id: f.id,
          size: f.size,
          contentType: f.contentType,
        ),
  ];
  return out..sort((a, b) => pathKey(a.path).compareTo(pathKey(b.path)));
}

// Letters with accents that Unicode decomposes (NFD) into a base letter: the web drops the
// accent, so the same name comes out on both apps.
const _accents = {
  'a': 'àáâãäåāăą',
  'c': 'çćĉċč',
  'd': 'ď',
  'e': 'èéêëēĕėęě',
  'g': 'ĝğġģ',
  'h': 'ĥ',
  'i': 'ìíîïĩīĭį',
  'j': 'ĵ',
  'k': 'ķ',
  'l': 'ĺļľ',
  'n': 'ñńņň',
  'o': 'òóôõöōŏő',
  'r': 'ŕŗř',
  's': 'śŝşš',
  't': 'ţť',
  'u': 'ùúûüũūŭůűų',
  'w': 'ŵ',
  'y': 'ýÿŷ',
  'z': 'źżž',
};
final _plain = {
  for (final e in _accents.entries)
    for (final c in e.value.split('')) c: e.key,
};

/// A valid skill name from what the user typed: lowercase, hyphens, at most 64 characters.
String skillName(String input) {
  final plain = input.toLowerCase().split('').map((c) => _plain[c] ?? c).join();
  var s = plain.replaceAll(RegExp(r'[^a-z0-9]+'), '-').replaceAll(RegExp(r'^-+|-+$'), '');
  if (s.length > maxSkillName) s = s.substring(0, maxSkillName);
  return s.replaceAll(RegExp(r'-+$'), '');
}

/// A SKILL.md: frontmatter `name` and `description` (made one line, in YAML single quotes so
/// any text stays valid YAML), then the instructions.
String skillNote(String name, String description, String instructions) {
  final d = description.replaceAll(RegExp(r'\s+'), ' ').trim().replaceAll("'", "''");
  return "---\nname: $name\ndescription: '$d'\n---\n\n${instructions.trim()}\n";
}

/// The instructions of a new skill ("New skill").
const newSkillBody = '# What to do\n'
    '\n'
    'Write the steps Claude should follow when this skill applies.\n'
    '\n'
    "Put examples, templates or reference notes in this folder: they are the skill's files, and "
    'Claude reads them when these instructions point to them.\n';

/// The description of a new skill: Claude reads it to decide when the skill applies.
const newSkillDescription = 'What this skill does, and when Claude should use it.';

/// One line of the Skills screen.
class SkillRow {
  const SkillRow({
    required this.id,
    required this.path,
    required this.dir,
    required this.name,
    required this.description,
    required this.files,
    required this.problems,
    required this.updatedAt,
    required this.loaded,
  });

  /// The SKILL.md note.
  final String id;
  final String path;
  final String dir;

  /// The frontmatter name, else the folder name.
  final String name;
  final String description;

  /// How many files the skill has besides SKILL.md.
  final int files;
  final List<String> problems;
  final String updatedAt;

  /// False when the body is not available (offline, not yet downloaded): name only.
  final bool loaded;
}

/// The Skills row of a SKILL.md note; without its [body], a name-only row.
SkillRow skillRow(NoteMeta meta, String? body, List<SkillFile> files) {
  final dir = skillDirOf(meta.path) ?? '';
  final s = body == null ? null : parseSkill(meta.path, body);
  return SkillRow(
    id: meta.id,
    path: meta.path,
    dir: dir,
    name: (s == null || s.name.isEmpty) ? dir : s.name,
    description: s?.description ?? '',
    files: files.length,
    problems: s?.problems ?? const [],
    updatedAt: meta.updatedAt,
    loaded: s != null,
  );
}

/// Rows whose name, folder or description contain every word of [query].
List<SkillRow> filterSkills(List<SkillRow> rows, String query) {
  final words = query.toLowerCase().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).toList();
  if (words.isEmpty) return [...rows];
  return [
    for (final r in rows)
      if (words.every([r.name, r.dir, r.description].join('\n').toLowerCase().contains)) r,
  ];
}
