// Trash (M9): notes and attachments deleted in the last 30 days. Editors restore them or
// delete them for good; viewers can only look.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../providers.dart';
import '../../workspace/dialogs.dart';
import '../files/files_screen.dart' show formatBytes;
import '../../workspace/skeleton.dart' show EmptyState;

final trashProvider = FutureProvider.autoDispose.family<Trash, String>(
  (ref, vaultId) => ref.watch(apiProvider).trash(vaultId),
);

enum _Action { restore, purge }

/// "3 Dec" style day of an ISO timestamp, or '' when unparsable.
String shortDate(String iso) {
  final d = DateTime.tryParse(iso)?.toLocal();
  if (d == null) return '';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return '${d.day} ${months[d.month - 1]} ${d.year}';
}

class TrashScreen extends ConsumerStatefulWidget {
  const TrashScreen({super.key, required this.vault});
  final VaultSummary vault;

  @override
  ConsumerState<TrashScreen> createState() => _TrashScreenState();
}

class _TrashScreenState extends ConsumerState<TrashScreen> {
  bool _busy = false;

  bool get _canEdit => widget.vault.role.atLeast(Role.editor);
  String get _vaultId => widget.vault.id;

  void _snack(String text) => ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));

  /// The tree and attachments list show what came back.
  void _refreshAll() {
    ref.invalidate(trashProvider(_vaultId));
    ref.invalidate(treeProvider(_vaultId));
    ref.invalidate(filesProvider(_vaultId));
  }

  Future<void> _run(Future<String?> Function() op) async {
    setState(() => _busy = true);
    try {
      final msg = await op();
      if (mounted && msg != null) _snack(msg);
    } on UnauthorizedException {
      return;
    } on NotFoundException {
      if (mounted) _snack('That item is no longer in the trash.');
    } catch (e) {
      if (mounted) _snack('Something went wrong: ${e is ApiException ? e.code : e}');
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        _refreshAll();
      }
    }
  }

  Future<void> _onNote(TrashedNote t, _Action a) async {
    final api = ref.read(apiProvider);
    if (a == _Action.restore) {
      return _run(() async {
        final m = await api.restoreNote(_vaultId, t.note.id);
        return m.path == t.note.path
            ? 'Restored “${m.title}”.'
            : 'Restored as “${m.path}”.';
      });
    }
    final ok = await showConfirmDialog(
      context,
      title: 'Delete forever?',
      message:
          '“${t.note.title}” and its history will be deleted for good. This can’t be undone.',
      confirmLabel: 'Delete forever',
      danger: true,
    );
    if (!ok) return;
    await _run(() async {
      await api.purgeNote(_vaultId, t.note.id);
      return 'Deleted “${t.note.title}” for good.';
    });
  }

  Future<void> _onFile(TrashedFile t, _Action a) async {
    final api = ref.read(apiProvider);
    if (a == _Action.restore) {
      return _run(() async {
        final f = await api.restoreFile(_vaultId, t.file.id);
        return f.name == t.file.name
            ? 'Restored “${f.name}”.'
            : 'Restored as “${f.name}”.';
      });
    }
    final ok = await showConfirmDialog(
      context,
      title: 'Delete forever?',
      message:
          '“${t.file.name}” will be deleted for good. This can’t be undone.',
      confirmLabel: 'Delete forever',
      danger: true,
    );
    if (!ok) return;
    await _run(() async {
      await api.purgeFile(_vaultId, t.file.id);
      return 'Deleted “${t.file.name}” for good.';
    });
  }

  Future<void> _empty() async {
    final ok = await showConfirmDialog(
      context,
      title: 'Empty the trash?',
      message: 'Everything in the trash will be deleted for good, for everyone in this vault.',
      confirmLabel: 'Empty trash',
      danger: true,
    );
    if (!ok) return;
    await _run(() async {
      await ref.read(apiProvider).emptyTrash(_vaultId);
      return 'The trash is empty.';
    });
  }

  Widget _menu(void Function(_Action) onSelected, String name) =>
      PopupMenuButton<_Action>(
        tooltip: 'Actions for $name',
        enabled: !_busy,
        onSelected: onSelected,
        itemBuilder: (_) => const [
          PopupMenuItem(value: _Action.restore, child: Text('Restore')),
          PopupMenuItem(value: _Action.purge, child: Text('Delete forever')),
        ],
      );

  String _subtitle(TrashInfo t) {
    final when = shortDate(t.deletedAt);
    final until = shortDate(t.expiresAt);
    return [
      if (when.isNotEmpty) 'Deleted $when',
      if (until.isNotEmpty) 'gone after $until',
    ].join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    final trash = ref.watch(trashProvider(_vaultId));
    final empty = trash.value?.isEmpty ?? true;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Trash'),
        actions: [
          if (_canEdit)
            TextButton(
              onPressed: _busy || empty ? null : _empty,
              child: const Text('Empty trash'),
            ),
        ],
        bottom: _busy
            ? const PreferredSize(
                preferredSize: Size.fromHeight(2),
                child: LinearProgressIndicator(minHeight: 2),
              )
            : null,
      ),
      body: RefreshIndicator(
        onRefresh: () => ref
            .refresh(trashProvider(_vaultId).future)
            .then((_) {}, onError: (_) {}),
        child: switch (trash) {
          AsyncData(:final value) when value.isEmpty => ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            children: const [
              EmptyState(
                scroll: false,
                icon: Icons.delete_outline,
                title: 'The trash is empty',
                message: 'Deleted notes and files stay here for 30 days.',
              ),
            ],
          ),
          AsyncData(:final value) => ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            children: [
              if (value.notes.isNotEmpty)
                const ListTile(dense: true, title: Text('Notes')),
              for (final t in value.notes)
                ListTile(
                  key: ValueKey('trash-note:${t.note.id}'),
                  leading: const Icon(Icons.description_outlined),
                  title: Text(t.note.title, overflow: TextOverflow.ellipsis),
                  subtitle: Text('${t.note.path}\n${_subtitle(t.trash)}'),
                  isThreeLine: true,
                  trailing: _canEdit
                      ? _menu((a) => _onNote(t, a), t.note.title)
                      : null,
                ),
              if (value.files.isNotEmpty)
                const ListTile(dense: true, title: Text('Attachments')),
              for (final t in value.files)
                ListTile(
                  key: ValueKey('trash-file:${t.file.id}'),
                  leading: const Icon(Icons.attach_file),
                  title: Text(t.file.name, overflow: TextOverflow.ellipsis),
                  subtitle: Text(
                    '${formatBytes(t.file.size)} · ${_subtitle(t.trash)}',
                  ),
                  trailing: _canEdit
                      ? _menu((a) => _onFile(t, a), t.file.name)
                      : null,
                ),
            ],
          ),
          AsyncError(:final error) => ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            children: [
              Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  children: [
                    Text(
                      'Couldn’t load the trash: ${error is ApiException ? error.code : error}',
                    ),
                    TextButton(
                      onPressed: () => ref.invalidate(trashProvider(_vaultId)),
                      child: const Text('Try again'),
                    ),
                  ],
                ),
              ),
            ],
          ),
          _ => const Center(child: CircularProgressIndicator()),
        },
      ),
    );
  }
}
