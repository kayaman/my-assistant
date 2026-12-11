// "Use this prompt" above a note in the Prompts folder: one field per {{placeholder}}, the
// files it embeds, and Copy / Open in Claude / Share (the text and the files themselves,
// e.g. into the Claude app). Port of web/src/workspace/PromptPanel.tsx.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../api/models.dart';
import '../core/links.dart';
import '../core/prompts.dart';
import '../features/download/download.dart' show sanitizeFileName;
import '../features/download/file_saver.dart' show fetchBytesProvider;
import '../features/files/attachment_open.dart' show openUrlProvider;
import '../features/share/share_out.dart' show copyTextProvider;
import '../providers.dart';

/// claude.ai/new?q= is cut past this; longer prompts are copied instead.
const maxClaudeUrlText = 6000;

Uri claudeUrl(String text) => Uri.parse('https://claude.ai/new?q=${Uri.encodeQueryComponent(text)}');

/// A file to share: a path on the device, its real name and type.
typedef SharedPromptFile = ({String path, String name, String contentType});

/// Opens the OS share sheet with the prompt text and its files. Overridden in tests.
final sharePromptProvider = Provider<Future<void> Function(String text, String title, List<SharedPromptFile> files)>(
  (ref) => (text, title, files) async {
    await SharePlus.instance.share(
      ShareParams(
        text: text,
        subject: title,
        title: title,
        files: files.isEmpty ? null : [for (final f in files) XFile(f.path, name: f.name, mimeType: f.contentType)],
      ),
    );
  },
);

/// A copy of [f] on the device under its real name, for the share sheet: the copy kept
/// offline when there is one, else downloaded. Overridden in tests.
final promptFileProvider = Provider<Future<SharedPromptFile> Function(String vaultId, FileMeta f)>(
  (ref) => (vaultId, f) async {
    final dir = await (await getTemporaryDirectory()).createTemp('prompt');
    final out = File('${dir.path}${Platform.pathSeparator}${sanitizeFileName(f.name, fallback: 'file')}');
    final held = ref.read(attachmentStateProvider(vaultId)).value?.held[f.id];
    if (held != null) {
      await File(held).copy(out.path);
    } else {
      final url = await ref.read(apiProvider).fileUrl(vaultId, f.id);
      await out.writeAsBytes(await ref.read(fetchBytesProvider)(url), flush: true);
    }
    return (path: out.path, name: f.name, contentType: f.contentType);
  },
);

class PromptPanel extends ConsumerStatefulWidget {
  const PromptPanel({
    super.key,
    required this.vaultId,
    required this.title,
    required this.body,
    required this.noteFolder,
    this.initiallyExpanded = true,
    this.now,
  });

  final String vaultId;
  final String title;

  /// The note's whole text (frontmatter included).
  final String body;
  final String noteFolder;
  final bool initiallyExpanded;
  final DateTime Function()? now;

  @override
  ConsumerState<PromptPanel> createState() => _PromptPanelState();
}

class _PromptPanelState extends ConsumerState<PromptPanel> {
  final _fields = <String, TextEditingController>{};
  bool _busy = false;

  @override
  void dispose() {
    for (final c in _fields.values) {
      c.dispose();
    }
    super.dispose();
  }

  TextEditingController _field(String name) =>
      _fields.putIfAbsent(name, () => TextEditingController()..addListener(() => setState(() {})));

  String get _text => promptText(widget.body);

  String _output() => fillPrompt(
    _text,
    {for (final e in _fields.entries) e.key: e.value.text},
    now: (widget.now ?? DateTime.now)(),
    title: widget.title,
    embed: (name) => '(attached file: $name)',
  );

  void _say(String text) => ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(text)));

  String _attachHint(int n) => n == 0 ? '' : ' Attach ${n == 1 ? 'its file' : 'its $n files'} yourself.';

  Future<bool> _copy() async {
    try {
      await ref.read(copyTextProvider)(_output());
      return true;
    } catch (_) {
      _say('Couldn’t copy the prompt.');
      return false;
    }
  }

  Future<void> _onCopy(int files) async {
    if (await _copy() && mounted) _say('Prompt copied.${_attachHint(files)}');
  }

  Future<void> _onOpen(int files) async {
    final out = _output();
    try {
      if (out.length > maxClaudeUrlText) {
        if (await _copy() && mounted) {
          _say('Too long to open directly: prompt copied, paste it in Claude.${_attachHint(files)}');
        }
        await ref.read(openUrlProvider)(Uri.parse('https://claude.ai/new'));
        return;
      }
      await ref.read(openUrlProvider)(claudeUrl(out));
      if (files > 0 && mounted) _say('Opened in Claude.${_attachHint(files)}');
    } catch (_) {
      if (mounted) _say('Couldn’t open Claude.');
    }
  }

  Future<void> _onShare(List<FileMeta> ready) async {
    setState(() => _busy = true);
    try {
      final get = ref.read(promptFileProvider);
      final files = <SharedPromptFile>[];
      for (final f in ready) {
        files.add(await get(widget.vaultId, f));
      }
      await ref.read(sharePromptProvider)(_output(), widget.title, files);
    } catch (_) {
      if (mounted) _say('Couldn’t share the prompt. Check the connection, then try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final text = _text;
    final args = promptArgs(text);
    final all = ref.watch(embedFilesProvider(widget.vaultId)).value ?? const <FileMeta>[];
    final attached = [
      for (final name in promptFileNames(text))
        (name: name, file: resolveEmbed(name, widget.noteFolder, all.where((f) => f.status == 'ready'))),
    ];
    final ready = [for (final a in attached) ?a.file];
    final filled = args.where((a) => (_fields[a]?.text.trim() ?? '').isNotEmpty).length;
    final summary = [
      args.isEmpty ? 'no fields' : '$filled of ${args.length} filled',
      if (attached.isNotEmpty) '${attached.length} ${attached.length == 1 ? 'file' : 'files'}',
    ].join(', ');
    final scheme = Theme.of(context).colorScheme;

    return Card(
      key: const Key('prompt-panel'),
      margin: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      color: scheme.primaryContainer.withValues(alpha: 0.35),
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: scheme.outlineVariant),
      ),
      clipBehavior: Clip.antiAlias,
      child: ExpansionTile(
        initiallyExpanded: widget.initiallyExpanded,
        shape: const Border(),
        collapsedShape: const Border(),
        title: const Text('Use this prompt', style: TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text(summary),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final a in args)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: TextField(
                key: Key('prompt-field-$a'),
                controller: _field(a),
                minLines: 1,
                maxLines: 4,
                decoration: InputDecoration(labelText: a, isDense: true),
              ),
            ),
          if (attached.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final a in attached)
                    Chip(
                      avatar: Icon(a.file == null ? Icons.link_off : Icons.attach_file, size: 16),
                      label: Text(
                        a.file == null ? '${a.name} (not in this library)' : a.name,
                        style: a.file == null
                            ? TextStyle(color: scheme.error, decoration: TextDecoration.lineThrough)
                            : null,
                      ),
                      visualDensity: VisualDensity.compact,
                    ),
                ],
              ),
            ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                key: const Key('prompt-copy'),
                onPressed: () => _onCopy(ready.length),
                child: const Text('Copy prompt'),
              ),
              OutlinedButton(
                key: const Key('prompt-open'),
                onPressed: () => _onOpen(ready.length),
                child: const Text('Open in Claude'),
              ),
              OutlinedButton(
                key: const Key('prompt-share'),
                onPressed: _busy ? null : () => _onShare(ready),
                child: Text(_busy ? 'Preparing…' : 'Share…'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
