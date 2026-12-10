/// Saved prompts: a note in a vault's `Prompts/` folder is a reusable prompt. Port of
/// packages/core/src/prompts.ts; keep them in step.
library;

import 'notetext.dart';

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

/// The prompt text of a note: its body without frontmatter, trimmed.
String promptText(String noteBody) {
  final lines = noteBody.split('\n');
  if (lines.isNotEmpty && lines.first.trimRight() == '---') {
    for (var i = 1; i < lines.length; i++) {
      final l = lines[i].trimRight();
      if (l == '---' || l == '...') return lines.sublist(i + 1).join('\n').trim();
    }
  }
  return noteBody.trim();
}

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
