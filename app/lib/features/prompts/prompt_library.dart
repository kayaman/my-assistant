// The prompt library: a vault's prompts, its home screen. Rows are built on the device from
// the tree and the note bodies the sync engine keeps (fetched only when missing), with the
// shared rules in core/prompts.dart. Port of web/src/workspace/PromptLibrary.tsx.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.dart';
import '../../core/prompts.dart';
import '../../providers.dart';
import '../../settings/app_settings.dart';
import '../../theme/app_theme.dart';
import '../../workspace/error_text.dart';

/// The bodies of [notes] by id. [local] gives the body held on this device (null when not
/// held); [fetch] gets the rest, [maxBatchNotes] at a time. A body that can't be had is left
/// out. Shared with the Skills screen (features/skills/skill_library.dart).
Future<Map<String, String>> loadNoteBodies(
  List<NoteMeta> notes, {
  required Future<String?> Function(String noteId) local,
  Future<NotesBatchRes> Function(List<String> ids)? fetch,
}) async {
  final bodies = <String, String>{};
  await Future.wait([
    for (final m in notes)
      local(m.id).then((b) {
        if (b != null) bodies[m.id] = b;
      }),
  ]);
  var queue = [for (final m in notes) if (!bodies.containsKey(m.id)) m.id];
  while (queue.isNotEmpty && fetch != null) {
    final batch = await fetch(queue.take(maxBatchNotes).toList());
    for (final n in batch.notes) {
      bodies[n.id] = n.body;
    }
    if (batch.notes.isEmpty) break; // no progress: leave the rest out
    queue = [...batch.deferred, ...queue.skip(maxBatchNotes)];
  }
  return bodies;
}

/// The library rows of [metas]' prompts, in path order (bodies from [loadNoteBodies]). A
/// prompt whose body can't be had is a title-only row.
Future<List<PromptRow>> loadPromptRows(
  List<NoteMeta> metas, {
  required Future<String?> Function(String noteId) local,
  Future<NotesBatchRes> Function(List<String> ids)? fetch,
}) async {
  final prompts = [for (final m in metas) if (isPromptPath(m.path)) m]..sort((a, b) => a.path.compareTo(b.path));
  final bodies = await loadNoteBodies(prompts, local: local, fetch: fetch);
  return [for (final m in prompts) promptRow(m, bodies[m.id])];
}

/// The rows of one vault's prompts; follows the tree, so a saved or synced prompt refreshes it.
final promptRowsProvider = FutureProvider.autoDispose.family<List<PromptRow>, String>((ref, vaultId) async {
  final tree = await ref.watch(treeProvider(vaultId).future);
  final sync = ref.watch(vaultSyncProvider(vaultId));
  final api = ref.watch(apiProvider);
  return loadPromptRows(
    tree.notes,
    local: (id) async {
      if (sync == null) return null;
      try {
        return (await sync.readNote(id)).body;
      } catch (_) {
        return null; // offline and not held yet
      }
    },
    fetch: sync == null ? (ids) => api.notesBatch(vaultId, ids) : null,
  );
});

String _plural(int n, String one) => '$n ${n == 1 ? one : '${one}s'}';

/// The vault's prompts with a filter box: the body of the workspace when no note is open,
/// and of [PromptLibraryScreen].
class PromptLibrary extends ConsumerStatefulWidget {
  const PromptLibrary({
    super.key,
    required this.vault,
    required this.onOpen,
    required this.onNewPrompt,
    required this.onGoToNote,
    this.newButton = true,
  });
  final VaultSummary vault;
  final void Function(String noteId) onOpen;
  final VoidCallback onNewPrompt;
  final VoidCallback onGoToNote;

  /// False on phones, where the floating button is New prompt: no second one in the header.
  final bool newButton;

  @override
  ConsumerState<PromptLibrary> createState() => _PromptLibraryState();
}

class _PromptLibraryState extends ConsumerState<PromptLibrary> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final vault = widget.vault;
    final canEdit = vault.role.atLeast(Role.editor);
    final rowsQ = ref.watch(promptRowsProvider(vault.id));
    final tree = ref.watch(treeProvider(vault.id)).value;
    final online = ref.isOnline(vault.id);
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
    final rows = rowsQ.value == null
        ? null
        : sortPrompts(rowsQ.value!, pinned: ref.pins(vault), recent: ref.watch(settingsProvider).recentIn(vault.id));
    final noteCount = tree == null ? 0 : tree.notes.where((n) => !isPromptPath(n.path)).length;

    Widget body;
    if (rowsQ.hasError && rows == null) {
      body = Padding(
        padding: const EdgeInsets.all(NotesTokens.space4),
        child: Text('Couldn’t load the prompts. ${friendlyError(rowsQ.error!)}', style: TextStyle(color: theme.colorScheme.error)),
      );
    } else if (rows == null) {
      body = const Center(child: CircularProgressIndicator());
    } else if (rows.isEmpty) {
      body = _Empty(canEdit: canEdit, noteCount: noteCount, onNewPrompt: widget.onNewPrompt, onGoToNote: widget.onGoToNote);
    } else {
      final shown = filterPrompts(rows, _query);
      body = ListView(
        padding: const EdgeInsets.only(bottom: 96),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(NotesTokens.space4, 0, NotesTokens.space4, NotesTokens.space3),
            child: Text(
              '${_plural(rows.length, 'prompt')} in ${vault.name}'
              '${rows.length > maxPrompts ? '. Claude sees the first $maxPrompts.' : ''}',
              style: theme.textTheme.bodyMedium?.copyWith(color: t.ink2),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(NotesTokens.space4, 0, NotesTokens.space4, NotesTokens.space3),
            child: TextField(
              key: const Key('prompt-filter'),
              decoration: const InputDecoration(
                hintText: 'Filter prompts…',
                prefixIcon: Icon(Icons.search),
                isDense: true,
              ),
              onChanged: (v) => setState(() => _query = v),
            ),
          ),
          if (shown.isEmpty)
            Padding(
              padding: const EdgeInsets.all(NotesTokens.space6),
              child: Text('No prompt matches “$_query”.', textAlign: TextAlign.center, style: TextStyle(color: t.muted)),
            ),
          for (final r in shown) _Row(row: r, offline: !online, onTap: () => widget.onOpen(r.id)),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(NotesTokens.space4, NotesTokens.space4, NotesTokens.space4, NotesTokens.space2),
          child: Row(
            children: [
              Expanded(child: Text('Prompts', style: display(theme.textTheme.headlineMedium))),
              if (canEdit && widget.newButton && (rows?.isNotEmpty ?? false))
                FilledButton.icon(
                  key: const Key('library-new-prompt'),
                  onPressed: widget.onNewPrompt,
                  icon: const Icon(Icons.add),
                  label: const Text('New prompt'),
                ),
            ],
          ),
        ),
        Expanded(child: body),
      ],
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({required this.row, required this.offline, required this.onTap});
  final PromptRow row;
  final bool offline;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
    final desc = row.loaded ? row.description : (offline ? 'Not on this device yet.' : '…');
    return InkWell(
      onTap: onTap,
      child: Container(
        decoration: BoxDecoration(border: Border(bottom: BorderSide(color: t.rule))),
        padding: const EdgeInsets.symmetric(horizontal: NotesTokens.space4, vertical: NotesTokens.space3),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Icon(Icons.data_object, size: 20, color: t.accent),
            ),
            const SizedBox(width: NotesTokens.space3),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    crossAxisAlignment: WrapCrossAlignment.end,
                    spacing: NotesTokens.space2,
                    children: [
                      Text(row.title, style: display(theme.textTheme.titleMedium)),
                      if (row.folder.isNotEmpty)
                        Text(row.folder, style: theme.textTheme.bodySmall?.copyWith(color: t.muted)),
                    ],
                  ),
                  if (desc.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        desc,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodyMedium?.copyWith(color: t.ink2),
                      ),
                    ),
                  if (row.args.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: NotesTokens.space2),
                      child: Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [for (final a in row.args) PlaceholderChip(a)],
                      ),
                    ),
                ],
              ),
            ),
            if (row.files.isNotEmpty) ...[
              const SizedBox(width: NotesTokens.space2),
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.attach_file, size: 14, color: t.muted),
                    Text(_plural(row.files.length, 'file'), style: theme.textTheme.bodySmall?.copyWith(color: t.muted)),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// A `{{placeholder}}`: an argument is a blank to fill in (a dashed slot), a built-in
/// (`{{date}}`, `{{title}}`…) fills itself (quiet, solid). Used by the library's rows and the
/// note preview (note_preview.dart); the web editor draws the same (editor.css).
class PlaceholderChip extends StatelessWidget {
  const PlaceholderChip(this.name, {super.key, this.builtin = false, this.style});
  final String name;
  final bool builtin;

  /// The text style around it (the preview's body); the library uses bodySmall.
  final TextStyle? style;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    final base = style ?? Theme.of(context).textTheme.bodySmall;
    final text = Text(name, style: base?.copyWith(color: builtin ? t.ink2 : t.accent));
    if (builtin) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
        decoration: BoxDecoration(
          color: t.pane2,
          border: Border.all(color: t.rule),
          borderRadius: BorderRadius.circular(4),
        ),
        child: text,
      );
    }
    return CustomPaint(
      painter: _DashedBox(color: t.accent.withValues(alpha: 0.55)),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
        decoration: BoxDecoration(color: t.accentSoft.withValues(alpha: 0.5), borderRadius: BorderRadius.circular(4)),
        child: text,
      ),
    );
  }
}

class _DashedBox extends CustomPainter {
  _DashedBox({required this.color});
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1;
    final path = Path()..addRRect(RRect.fromRectAndRadius(Offset.zero & size, const Radius.circular(4)));
    for (final metric in path.computeMetrics()) {
      for (var d = 0.0; d < metric.length; d += 6) {
        canvas.drawPath(metric.extractPath(d, d + 3), paint);
      }
    }
  }

  @override
  bool shouldRepaint(_DashedBox old) => old.color != color;
}

class _Empty extends StatelessWidget {
  const _Empty({required this.canEdit, required this.noteCount, required this.onNewPrompt, required this.onGoToNote});
  final bool canEdit;
  final int noteCount;
  final VoidCallback onNewPrompt;
  final VoidCallback onGoToNote;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.all(NotesTokens.space4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(canEdit ? 'Write your first prompt' : 'No prompts here yet', style: display(theme.textTheme.titleLarge)),
          const SizedBox(height: NotesTokens.space2),
          Text(
            'A prompt is something you ask Claude again and again. Words in double braces, like '
            '{{topic}}, become fields you fill in each time; files you add travel with it.',
            style: theme.textTheme.bodyMedium?.copyWith(color: t.ink2, height: 1.5),
          ),
          const SizedBox(height: NotesTokens.space5),
          Wrap(
            spacing: NotesTokens.space3,
            runSpacing: NotesTokens.space2,
            children: [
              if (canEdit)
                FilledButton.icon(
                  key: const Key('new-prompt-empty'),
                  onPressed: onNewPrompt,
                  icon: const Icon(Icons.add),
                  label: const Text('New prompt'),
                ),
              if (noteCount > 0) OutlinedButton(onPressed: onGoToNote, child: const Text('Go to a note')),
            ],
          ),
          if (noteCount > 0) ...[
            const SizedBox(height: NotesTokens.space5),
            Text('${_plural(noteCount, 'note')} in this library.', style: theme.textTheme.bodySmall?.copyWith(color: t.muted)),
          ],
        ],
      ),
    );
  }
}

/// The library as its own screen, over open notes (rail, vault menu, palette). Opening a
/// prompt pops it first.
class PromptLibraryScreen extends StatelessWidget {
  const PromptLibraryScreen({
    super.key,
    required this.vault,
    required this.onOpen,
    required this.onNewPrompt,
    required this.onGoToNote,
  });
  final VaultSummary vault;
  final void Function(String noteId) onOpen;
  final VoidCallback onNewPrompt;
  final VoidCallback onGoToNote;

  @override
  Widget build(BuildContext context) {
    void popThen(VoidCallback f) {
      Navigator.of(context).maybePop();
      f();
    }

    return Scaffold(
      appBar: AppBar(),
      body: PromptLibrary(
        vault: vault,
        onOpen: (id) => popThen(() => onOpen(id)),
        onNewPrompt: () => popThen(onNewPrompt),
        onGoToNote: () => popThen(onGoToNote),
      ),
    );
  }
}
