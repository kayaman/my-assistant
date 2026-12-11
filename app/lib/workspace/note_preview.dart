// Read-only markdown rendering of a note, with Obsidian syntax on top of GFM:
// `[[target#heading|alias]]` becomes a tappable link and `![[name.ext]]` embeds an attachment.
// Markdown images (`![alt](url)`) never load on their own: https ones wait for a tap, any
// other scheme is not loaded at all (no read receipts, no requests to LAN addresses).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show HardwareKeyboard;

import 'error_text.dart';
import 'peek_sheet.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
// markdown is markdown_widget's parser; it is not re-exported, and pubspec is not ours.
import 'package:markdown/markdown.dart' as m;
import 'package:markdown_widget/markdown_widget.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/models.dart';
import '../core/links.dart';
import '../core/notetext.dart';
import '../core/prompts.dart';
import '../core/safe_href.dart';
import '../features/files/attachment_open.dart';
import '../features/prompts/prompt_library.dart' show PlaceholderChip;
import '../providers.dart';
import '../theme/app_theme.dart';

const _wikilinkTag = 'obsidian-wikilink';
const _embedTag = 'obsidian-embed';
const _placeholderTag = 'prompt-placeholder';

/// `{{name}}` and `{{date:FMT}}`: built-ins everywhere (templates use them), arguments only
/// in a prompt ([prompt]). Like wikilinks, never inside code.
class _PlaceholderSyntax extends m.InlineSyntax {
  _PlaceholderSyntax({required this.prompt}) : super(r'\{\{\s*([A-Za-z_][\w-]*(?::[^}\n]*)?)\s*\}\}');
  final bool prompt;

  @override
  bool onMatch(m.InlineParser parser, Match match) {
    final builtin = placeholderKind(match[1] ?? '') == PlaceholderKind.builtin;
    if (!builtin && !prompt) return _asText(parser, match);
    parser.addNode(
      m.Element.empty(_placeholderTag)
        ..attributes['raw'] = match[0]!
        ..attributes['builtin'] = '$builtin',
    );
    return true;
  }
}

/// A match a syntax declines, left as the text it was.
bool _asText(m.InlineParser parser, Match match) {
  parser.addNode(m.Text(match[0]!));
  return true;
}

/// `[[...]]` and `![[...]]` on one line, no nested brackets (packages/core/src/markdown.ts).
/// Inline code is safe: the parser consumes a code span before this syntax can see it, and
/// fenced blocks are never inline-parsed.
class _WikiSyntax extends m.InlineSyntax {
  _WikiSyntax() : super(r'(!?)\[\[([^\]\[\n]*)\]\]');

  @override
  bool onMatch(m.InlineParser parser, Match match) {
    final raw = match[2] ?? '';
    final embed = match[1] == '!';
    // Not a link: keep it as text. (Returning false would claim the match without
    // consuming it, and the inline parser would loop on it forever.)
    if ((embed ? embedTarget(raw) : parseWikilink(raw).target).isEmpty) return _asText(parser, match);
    parser.addNode(m.Element.empty(embed ? _embedTag : _wikilinkTag)..attributes['raw'] = raw);
    return true;
  }
}

class _WidgetNode extends SpanNode {
  _WidgetNode(this.child);
  final Widget child;
  @override
  InlineSpan build() => WidgetSpan(
        alignment: PlaceholderAlignment.middle,
        child: child,
      );
}

/// Opens http(s)/mailto links outside the app; anything else is ignored (safeHref).
Future<void> openExternal(String href) async {
  final safe = safeHref(href);
  if (safe == null) return;
  await launchUrl(Uri.parse(safe), mode: LaunchMode.externalApplication);
}

/// Counts the checkboxes one markdown build renders, in document order.
class _BoxCounter {
  int count = 0;
}

class NotePreview extends StatelessWidget {
  const NotePreview({
    super.key,
    required this.vault,
    this.noteFolder = '',
    required this.body,
    required this.isResolved,
    required this.onWikilink,
    this.onToggleTask,
    this.peek,
    this.onWikilinkReplace,
    this.onWikilinkBeside,
    this.nextColumn,
  });

  final VaultSummary vault;

  /// The folder of the note shown ('' = root): `![[name]]` resolves from there (M11b).
  final String noteFolder;
  final String body;

  /// Whether a raw wikilink (inside the brackets) points at an existing note.
  final bool Function(String raw) isResolved;
  final void Function(String raw) onWikilink;

  /// A task checkbox was tapped: its 1-based source line, text and the state the box showed
  /// (so the tap means "make it !done", never a blind flip). Null = boxes are read-only
  /// (viewers).
  final void Function(int line, String text, bool done)? onToggleTask;

  /// M13: the start of the note a raw wikilink points at (peek sheet, preview card); null
  /// = links have no previews.
  final Future<String> Function(String raw)? peek;

  /// M13 trail: shift-click (replace this column) and "Open beside" (append a column).
  final void Function(String raw)? onWikilinkReplace;
  final void Function(String raw)? onWikilinkBeside;

  /// The column number following a link opens ("Open as N").
  final int? nextColumn;

  /// The n-th rendered checkbox is the n-th task of [extractTasks], but only when both
  /// agree on the count (a task inside a blockquote renders a box that isn't a task line);
  /// otherwise no box is tappable rather than risk ticking the wrong line.
  SpanNode _checkbox(m.Element e, _BoxCounter boxes, List<TaskLine> tasks) {
    final checked = (e.attributes['checked'] ?? '').toLowerCase() == 'true';
    final i = boxes.count++;
    final toggle = onToggleTask;
    return _WidgetNode(Builder(builder: (context) {
      // Built after the whole document was generated, so the count is final.
      final task = toggle != null && boxes.count == tasks.length ? tasks[i] : null;
      final icon = Icon(checked ? Icons.check_box : Icons.check_box_outline_blank, size: 20);
      if (task == null) {
        return Semantics(
          checked: checked,
          child: Padding(padding: const EdgeInsets.symmetric(horizontal: 2), child: icon),
        );
      }
      return Semantics(
        checked: checked,
        label: task.text,
        child: InkWell(
          key: const ValueKey('task-box'),
          customBorder: const CircleBorder(),
          onTap: () => toggle!(task.line, task.text, checked),
          child: Padding(padding: const EdgeInsets.all(2), child: icon),
        ),
      );
    }));
  }

  @override
  Widget build(BuildContext context) {
    final boxes = _BoxCounter();
    final tasks = onToggleTask == null ? const <TaskLine>[] : extractTasks(body);
    final dark = Theme.of(context).brightness == Brightness.dark;
    final base = dark ? MarkdownConfig.darkConfig : MarkdownConfig.defaultConfig;
    final scheme = Theme.of(context).colorScheme;
    final bodyStyle = noteBodyStyle(context);
    final config = base.copy(configs: [
      if (dark) PreConfig.darkConfig,
      PConfig(textStyle: bodyStyle),
      H1Config(style: noteHeadingStyle(context, 28)),
      H2Config(style: noteHeadingStyle(context, 23)),
      H3Config(style: noteHeadingStyle(context, 19)),
      H4Config(style: noteHeadingStyle(context, 17)),
      HrConfig(height: 1, color: scheme.outlineVariant),
      BlockquoteConfig(sideColor: scheme.primary.withValues(alpha: 0.6), textColor: scheme.onSurfaceVariant),
      CodeConfig(
        style: TextStyle(
          fontFamily: 'monospace',
          fontSize: 14.5,
          color: scheme.onSurface,
          backgroundColor: scheme.surfaceContainerHigh,
        ),
      ),
      LinkConfig(
        style: TextStyle(color: Theme.of(context).colorScheme.primary, decoration: TextDecoration.underline),
        onTap: openExternal,
      ),
      ImgConfig(builder: (url, attributes) => RemoteImage(url: url, alt: attributes['alt'] ?? '')),
    ]);
    final generator = MarkdownGenerator(
      inlineSyntaxList: [_WikiSyntax(), _PlaceholderSyntax(prompt: isPromptPath('$noteFolder/x'))],
      generators: [
        SpanNodeGeneratorWithTag(
          tag: _wikilinkTag,
          generator: (e, _, _) {
            final raw = e.attributes['raw'] ?? '';
            final peek = this.peek;
            final replace = onWikilinkReplace;
            final beside = onWikilinkBeside;
            return _WidgetNode(WikilinkChip(
              raw: raw,
              resolved: isResolved(raw),
              onTap: () => onWikilink(raw),
              onReplace: replace == null ? null : () => replace(raw),
              onBeside: beside == null ? null : () => beside(raw),
              column: nextColumn,
              excerpt: peek == null ? null : () => peek(raw),
            ));
          },
        ),
        SpanNodeGeneratorWithTag(
          tag: _placeholderTag,
          generator: (e, _, _) => _WidgetNode(PlaceholderChip(
            e.attributes['raw'] ?? '',
            builtin: e.attributes['builtin'] == 'true',
            style: bodyStyle,
          )),
        ),
        SpanNodeGeneratorWithTag(
          tag: MarkdownTag.input.name,
          generator: (e, _, _) => _checkbox(e, boxes, tasks),
        ),
        SpanNodeGeneratorWithTag(
          tag: _embedTag,
          generator: (e, _, _) => _WidgetNode(AttachmentEmbed(
            vault: vault,
            name: embedTarget(e.attributes['raw'] ?? ''),
            noteFolder: noteFolder,
          )),
        ),
      ],
    );
    return MarkdownWidget(
      data: body,
      config: config,
      markdownGenerator: generator,
      padding: const EdgeInsets.all(16),
    );
  }
}

/// A markdown image from outside the vault. https: a placeholder naming the host that loads
/// the image on tap. Anything else (http, file, relative paths): a placeholder only.
class RemoteImage extends StatefulWidget {
  const RemoteImage({super.key, required this.url, required this.alt});
  final String url;
  final String alt;

  @override
  State<RemoteImage> createState() => _RemoteImageState();
}

class _RemoteImageState extends State<RemoteImage> {
  bool _load = false;

  @override
  Widget build(BuildContext context) {
    final uri = Uri.tryParse(widget.url.trim());
    final host = uri?.host ?? '';
    final https = uri != null && uri.scheme == 'https' && host.isNotEmpty;
    final muted = Theme.of(context).textTheme.bodySmall;
    if (https && _load) {
      return ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 480),
        child: Image.network(
          uri.toString(),
          semanticLabel: widget.alt.isEmpty ? null : widget.alt,
          errorBuilder: (_, _, _) => const Icon(Icons.broken_image),
        ),
      );
    }
    final detail = host.isNotEmpty ? host : widget.alt;
    final label = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(https ? 'Remote image — tap to load' : 'Image not loaded'),
        if (detail.isNotEmpty) Text(detail, style: muted),
      ],
    );
    return Tooltip(
      message: https ? widget.url : 'Only https images can be shown.',
      child: OutlinedButton.icon(
        onPressed: https ? () => setState(() => _load = true) : null,
        icon: Icon(https ? Icons.image_outlined : Icons.hide_image_outlined, size: 18),
        label: label,
      ),
    );
  }
}

/// A `[[link]]` in rendered Markdown. A tap follows it ([onTap]; for a missing note that
/// creates it). M13: shift-click replaces the current column ([onReplace]); with an
/// [excerpt] loader, a long-press opens the peek sheet and a resting mouse shows the
/// preview card (peek_sheet.dart).
class WikilinkChip extends StatelessWidget {
  const WikilinkChip({
    super.key,
    required this.raw,
    required this.resolved,
    required this.onTap,
    this.onReplace,
    this.onBeside,
    this.onCreate,
    this.column,
    this.excerpt,
  });
  final String raw;
  final bool resolved;

  /// Follow the link (the trail's "open as the next column").
  final VoidCallback onTap;

  /// Shift-click: open the note in place of the current column.
  final VoidCallback? onReplace;

  /// "Open beside" in the peek sheet: append a column, keep the rest.
  final VoidCallback? onBeside;

  /// "Create it" for a missing note; defaults to [onTap] (which creates it today).
  final VoidCallback? onCreate;

  /// The column number following the link opens ("Open as N").
  final int? column;

  /// The start of the linked note; null = no peek or preview card.
  final Future<String> Function()? excerpt;

  void _tap() {
    final replace = onReplace;
    if (replace != null && resolved && HardwareKeyboard.instance.isShiftPressed) return replace();
    onTap();
  }

  @override
  Widget build(BuildContext context) {
    final link = parseWikilink(raw);
    final scheme = Theme.of(context).colorScheme;
    final label = link.alias ?? (link.heading == null ? link.target : '${link.target} › ${link.heading}');
    final excerpt = this.excerpt;
    final text = Text(
      label,
      style: TextStyle(
        fontSize: 16,
        color: resolved ? scheme.primary : scheme.primary.withValues(alpha: 0.55),
        decoration: TextDecoration.underline,
        decorationStyle: resolved ? TextDecorationStyle.solid : TextDecorationStyle.dashed,
      ),
    );
    final description = resolved ? link.target : '${link.target} (not created yet)';
    if (excerpt == null) {
      return Tooltip(
        message: description,
        child: InkWell(key: ValueKey('wikilink:$raw'), onTap: _tap, child: text),
      );
    }
    // The preview card replaces the tooltip on hover, the peek sheet on long-press.
    return LinkHoverPreview(
      title: link.target,
      missing: !resolved,
      excerpt: excerpt,
      column: column,
      canReplace: onReplace != null,
      child: Semantics(
        link: true,
        hint: description == label ? null : description,
        onLongPressHint: 'Peek',
        child: InkWell(
          key: ValueKey('wikilink:$raw'),
          onTap: _tap,
          onLongPress: () => showPeekSheet(
            context,
            title: link.target,
            missing: !resolved,
            excerpt: excerpt,
            column: column,
            onFollow: onTap,
            onBeside: onBeside,
            onCreate: onCreate ?? onTap,
          ),
          child: text,
        ),
      ),
    );
  }
}

bool _isImage(FileMeta f) {
  final t = f.contentType.toLowerCase();
  // SVG is served as an attachment (it can carry script), so it is never shown inline.
  return t.startsWith('image/') && t != 'image/svg+xml';
}

/// `![[name]]`: an inline image, or a chip that opens the file. Resolved from the note's
/// folder (M11b [resolveEmbed]); the copy kept on the device is used first, online or not.
class AttachmentEmbed extends ConsumerWidget {
  const AttachmentEmbed({super.key, required this.vault, required this.name, this.noteFolder = ''});
  final VaultSummary vault;
  final String name;
  final String noteFolder;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final files = ref.watch(embedFilesProvider(vault.id));
    final local = ref.watch(attachmentStateProvider(vault.id)).value?.held ?? const {};
    final online = ref.isOnline(vault.id);
    final file = switch (files) {
      AsyncData(:final value) => resolveEmbed(name, noteFolder, value),
      _ => null,
    };
    if (files is AsyncLoading) {
      return Chip(avatar: const Icon(Icons.attachment, size: 16), label: Text(name));
    }
    if (file == null || !file.ready) {
      return Tooltip(
        message: file == null ? 'No attachment named “$name”' : '“$name” hasn’t finished uploading',
        child: Chip(
          avatar: const Icon(Icons.link_off, size: 16),
          label: Text(name, style: TextStyle(color: Theme.of(context).disabledColor)),
        ),
      );
    }
    final path = local[file.id];
    if (path == null && !online) {
      return Tooltip(
        message: '“${file.name}” is $onlineOnlyHint',
        child: Chip(
          avatar: const Icon(Icons.cloud_off, size: 16),
          label: Text(file.name, style: TextStyle(color: Theme.of(context).disabledColor)),
        ),
      );
    }
    if (_isImage(file)) {
      if (path != null) {
        return ConstrainedBox(
          key: ValueKey('local:${file.id}'),
          constraints: const BoxConstraints(maxHeight: 480),
          child: Image.file(
            File(path),
            semanticLabel: file.name,
            errorBuilder: (_, _, _) => const Icon(Icons.broken_image),
          ),
        );
      }
      return _EmbeddedImage(key: ValueKey(file.id), vaultId: vault.id, file: file);
    }
    return ActionChip(
      avatar: Icon(path != null ? Icons.offline_pin_outlined : Icons.download, size: 16),
      label: Text(file.name),
      tooltip: path != null ? 'Open ${file.name}' : 'Download ${file.name}',
      onPressed: () async {
        final messenger = ScaffoldMessenger.maybeOf(context);
        try {
          await openAttachment(ref, vault.id, file, download: true);
        } catch (e) {
          messenger?.showSnackBar(SnackBar(content: Text(couldnt('open “${file.name}”', e))));
        }
      },
    );
  }
}

class _EmbeddedImage extends ConsumerStatefulWidget {
  const _EmbeddedImage({super.key, required this.vaultId, required this.file});
  final String vaultId;
  final FileMeta file;

  @override
  ConsumerState<_EmbeddedImage> createState() => _EmbeddedImageState();
}

class _EmbeddedImageState extends ConsumerState<_EmbeddedImage> {
  late final Future<Uri> _url = ref.read(apiProvider).fileUrl(widget.vaultId, widget.file.id);

  @override
  Widget build(BuildContext context) => FutureBuilder<Uri>(
        future: _url,
        builder: (context, snap) {
          final url = snap.data;
          if (url == null) {
            return SizedBox(
              height: 48,
              width: 48,
              child: Center(
                child: snap.hasError ? const Icon(Icons.broken_image) : const CircularProgressIndicator(),
              ),
            );
          }
          return ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 480),
            child: Image.network(
              url.toString(),
              semanticLabel: widget.file.name,
              errorBuilder: (_, _, _) => const Icon(Icons.broken_image),
            ),
          );
        },
      );
}
