/// Saved prompts: a note in a vault's `Prompts/` folder is a reusable prompt. Port of
/// packages/core/src/prompts.ts; keep them in step.
library;

import '../api/models.dart';
import 'notetext.dart';
import 'paths.dart';

/// The folder whose notes are prompts (any case).
const promptsFolder = 'Prompts';

const _builtIns = {'date', 'time', 'title'};
final _placeholder = RegExp(r'\{\{\s*([A-Za-z_][\w-]*)\s*\}\}');
final _embed = RegExp(r'!\[\[([^\]\[\n]*)\]\]');

/// The text of a new prompt: one argument, and how to attach files. Its first line is its
/// description.
const newPromptBody =
    'Summarise {{topic}} in five bullet points for a busy reader.\n'
    '\n'
    'Drop a file here to attach it: it travels with the prompt.\n';

/// At most this many prompts are listed to Claude (the apps list them all).
const maxPrompts = 100;
const _maxDescription = 100;

/// True for a note path inside the prompts folder.
bool isPromptPath(String path) => path.toLowerCase().startsWith('${promptsFolder.toLowerCase()}/');

/// Argument names in order of first use, built-ins left out.
List<String> promptArgs(String text) {
  final out = <String>[];
  for (final m in _placeholder.allMatches(text)) {
    final name = m.group(1)!;
    if (!_builtIns.contains(name.toLowerCase()) && !out.contains(name)) out.add(name);
  }
  return out;
}

/// A note's leading frontmatter lines (empty when it has none) and the text after them. Port
/// of splitNoteFrontmatter in packages/core/src/markdown.ts (skills.dart uses it too).
({List<String> front, String body}) splitNoteFrontmatter(String noteBody) {
  final lines = noteBody.split('\n');
  if (lines.isNotEmpty && lines.first.trimRight() == '---') {
    for (var i = 1; i < lines.length; i++) {
      final l = lines[i].trimRight();
      if (l == '---' || l == '...') {
        return (front: lines.sublist(1, i), body: lines.sublist(i + 1).join('\n'));
      }
    }
  }
  return (front: const [], body: noteBody);
}

/// The scalar value of `key: value` in frontmatter lines (key any case), or null. Port of
/// frontmatterField in packages/core/src/markdown.ts.
String? frontmatterField(List<String> front, String key) {
  final re = RegExp('^${RegExp.escape(key)}\\s*:\\s*(.*)\$', caseSensitive: false);
  for (final line in front) {
    final m = re.firstMatch(line);
    if (m == null) continue;
    var v = m.group(1)!.trim();
    if (v.length >= 2 && (v[0] == '"' || v[0] == "'") && v.endsWith(v[0])) {
      final single = v[0] == "'";
      v = v.substring(1, v.length - 1).trim();
      if (single) v = v.replaceAll("''", "'"); // YAML: '' stands for one '
    }
    return v.isEmpty ? null : v;
  }
  return null;
}

/// The prompt text of a note: its body without frontmatter, trimmed.
String promptText(String noteBody) => splitNoteFrontmatter(noteBody).body.trim();

/// Attachment names the prompt embeds, each once, in order.
List<String> promptFileNames(String text) => embedTargets(text);

/// Fill in the arguments, then the built-ins. An argument with no value keeps its
/// `{{name}}` unless [missing] says otherwise; [embed] rewrites `![[name]]`.
String fillPrompt(
  String text,
  Map<String, String> values, {
  required DateTime now,
  required String title,
  String Function(String name)? missing,
  String Function(String name)? embed,
}) {
  var out = text.replaceAllMapped(_placeholder, (m) {
    final name = m.group(1)!;
    if (_builtIns.contains(name.toLowerCase())) return m.group(0)!;
    final v = values[name];
    if (v != null && v.trim().isNotEmpty) return v;
    return missing != null ? missing(name) : m.group(0)!;
  });
  if (embed != null) {
    out = out.replaceAllMapped(_embed, (m) => embed(m.group(1)!.split('|').first.trim()));
  }
  return applyTemplate(out, now: now, title: title);
}

enum PlaceholderKind { builtin, arg }

/// `{{date}}`, `{{date:FMT}}`, `{{time}}`, `{{title}}` are built in; any other name is an
/// argument.
PlaceholderKind placeholderKind(String name) =>
    _builtIns.contains(name.split(':').first.trim().toLowerCase()) ? PlaceholderKind.builtin : PlaceholderKind.arg;

/// Frontmatter `description:`, else the first non-blank line without `#`, cut to 100
/// characters.
String promptDescription(String noteBody) {
  final s = splitNoteFrontmatter(noteBody);
  final first = s.body.split('\n').firstWhere((l) => l.trim().isNotEmpty, orElse: () => '').trim();
  final d = (frontmatterField(s.front, 'description') ?? first.replaceFirst(RegExp(r'^#+\s*'), '')).trim();
  return d.length > _maxDescription ? '${d.substring(0, _maxDescription - 1)}…' : d;
}

/// One line of the prompt library.
class PromptRow {
  const PromptRow({
    required this.id,
    required this.path,
    required this.title,
    required this.folder,
    required this.description,
    required this.args,
    required this.files,
    required this.updatedAt,
    required this.loaded,
  });
  final String id;
  final String path;
  final String title;

  /// Sub-folder inside Prompts/ ('' at its top), e.g. `Jobs`.
  final String folder;
  final String description;
  final List<String> args;
  final List<String> files;
  final String updatedAt;

  /// False when the body is not available (offline, not yet downloaded): title only.
  final bool loaded;
}

/// The library row of a prompt note; without its body, a title-only row.
PromptRow promptRow(NoteMeta meta, String? body) {
  final rest = meta.path.substring(promptsFolder.length + 1).split('/');
  final folder = rest.sublist(0, rest.length - 1).join('/');
  final text = body == null ? null : promptText(body);
  return PromptRow(
    id: meta.id,
    path: meta.path,
    title: titleFromPath(meta.path),
    folder: folder,
    description: body == null ? '' : promptDescription(body),
    args: text == null ? const [] : promptArgs(text),
    files: text == null ? const [] : promptFileNames(text),
    updatedAt: meta.updatedAt,
    loaded: body != null,
  );
}

/// Rows whose title, folder, description or argument names contain every word of [query].
List<PromptRow> filterPrompts(List<PromptRow> rows, String query) {
  final words = query.toLowerCase().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).toList();
  if (words.isEmpty) return [...rows];
  return [
    for (final r in rows)
      if (words.every([r.title, r.folder, r.description, ...r.args].join('\n').toLowerCase().contains)) r,
  ];
}

/// The library's order. Port of sortPrompts in packages/core/src/prompts.ts: [pinned] is the
/// vault's pinned note ids in pin order, [recent] the ids this device opened, most recent
/// first. Both may name notes that are not prompts.
List<PromptRow> sortPrompts(List<PromptRow> rows, {required List<String> pinned, required List<String> recent}) {
  // TODO(owner): port the ordering rule from packages/core once it is written.
  return [...rows];
}
