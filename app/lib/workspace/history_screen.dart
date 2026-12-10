// Version history of one note: list, read-only preview, restore (editor+).
// Port of web/src/workspace/HistoryDrawer.tsx.
import 'package:flutter/material.dart';

import 'error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/models.dart';
import '../core/paths.dart' show parentFolder;
import '../providers.dart';
import 'note_preview.dart';

class HistoryScreen extends ConsumerStatefulWidget {
  const HistoryScreen({
    super.key,
    required this.vault,
    required this.noteId,
    required this.title,
    required this.onRestore,
  });
  final VaultSummary vault;
  final String noteId;
  final String title;

  /// Restores a version; resolves with an error message, or null when done.
  final Future<String?> Function(int version) onRestore;

  @override
  ConsumerState<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends ConsumerState<HistoryScreen> {
  late Future<List<HistoryEntry>> _versions;
  final _previews = <int, Future<Note>>{};
  int? _picked;
  bool _busy = false;

  bool get _canRestore => widget.vault.role.atLeast(Role.editor);

  @override
  void initState() {
    super.initState();
    _versions = ref.read(apiProvider).history(widget.vault.id, widget.noteId);
  }

  Future<Note> _preview(int v) =>
      _previews.putIfAbsent(v, () => ref.read(apiProvider).historyVersion(widget.vault.id, widget.noteId, v));

  Future<void> _restore(int v) async {
    setState(() => _busy = true);
    String? err;
    try {
      err = await widget.onRestore(v);
    } catch (e) {
      err = couldnt('restore', e);
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (err == null) {
      Navigator.of(context).pop();
      return;
    }
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Not restored'),
        content: Text(err!),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('OK'))],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text('History of “${widget.title}”')),
      body: FutureBuilder<List<HistoryEntry>>(
        future: _versions,
        builder: (context, snap) {
          if (snap.hasError) return Center(child: Text(couldnt('load the history', snap.error!)));
          final versions = snap.data;
          if (versions == null) return const Center(child: CircularProgressIndicator());
          if (versions.isEmpty) return const Center(child: Text('No versions yet.'));
          final sorted = [...versions]..sort((a, b) => b.version.compareTo(a.version));
          final current = sorted.first.version;
          final selected = _picked ?? (sorted.length > 1 ? sorted[1].version : current);
          final list = ListView(
            children: [
              for (final v in sorted)
                ListTile(
                  key: ValueKey('version-${v.version}'),
                  selected: v.version == selected,
                  title: Text('Version ${v.version}${v.version == current ? ' (current)' : ''}'),
                  subtitle: Text([v.updatedAt, v.updatedBy].where((s) => s.isNotEmpty).join(' · ')),
                  onTap: () => setState(() => _picked = v.version),
                ),
            ],
          );
          final preview = Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: FutureBuilder<Note>(
                  key: ValueKey(selected),
                  future: _preview(selected),
                  builder: (context, p) {
                    if (p.hasError) return const Center(child: Text('Couldn’t load this version.'));
                    final note = p.data;
                    if (note == null) return const Center(child: CircularProgressIndicator());
                    return NotePreview(
                      vault: widget.vault,
                      noteFolder: parentFolder(note.path),
                      body: note.body.isEmpty ? '_(empty)_' : note.body,
                      isResolved: (_) => true,
                      onWikilink: (_) {},
                    );
                  },
                ),
              ),
              if (_canRestore && selected != current)
                Padding(
                  padding: const EdgeInsets.all(12),
                  child: Align(
                    alignment: Alignment.centerRight,
                    child: FilledButton(
                      onPressed: _busy ? null : () => _restore(selected),
                      child: Text('Restore version $selected'),
                    ),
                  ),
                ),
            ],
          );
          return LayoutBuilder(builder: (context, c) {
            if (c.maxWidth >= 700) {
              return Row(children: [
                SizedBox(width: 260, child: list),
                const VerticalDivider(width: 1),
                Expanded(child: preview),
              ]);
            }
            return Column(children: [
              SizedBox(height: 200, child: list),
              const Divider(height: 1),
              Expanded(child: preview),
            ]);
          });
        },
      ),
    );
  }
}
