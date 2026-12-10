// Tasks (M9): every `- [ ]` line in the vault, grouped by note. The list comes from the
// server's index (eventually consistent, like search); ticking edits the note itself:
// GET it, toggleTaskLine, PUT with If-Match. The workspace routes the open note's tasks
// through its pane instead, so they never race local edits.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../core/notetext.dart';
import '../../providers.dart';
import '../../workspace/skeleton.dart' show EmptyState;

final tasksProvider = FutureProvider.autoDispose.family<List<VaultTask>, (String, TaskStatus)>(
  (ref, k) => ref.watch(apiProvider).tasks(k.$1, status: k.$2),
);

enum ToggleOutcome {
  /// The note was changed and saved (or handed to the open note's autosave).
  toggled,

  /// That line no longer holds that task: the list is out of date.
  stale,
}

typedef ToggleTask = Future<ToggleOutcome> Function(VaultTask task);

/// Toggle [task] (from its shown state [VaultTask.done] to the other one) in a note that is
/// not open: fetch, flip, save with If-Match. A version conflict is retried once against the
/// server's newer text. A task already in the wanted state is left alone.
Future<ToggleOutcome> toggleTaskInNote(NotesApi api, String vaultId, VaultTask task) async {
  Note note = await api.getNote(vaultId, task.noteId);
  for (var attempt = 0; attempt < 2; attempt++) {
    final r = toggleTaskLine(note.body, task.line, expectedText: task.text);
    if (r == null) return ToggleOutcome.stale;
    if (r.done == task.done) return ToggleOutcome.toggled; // someone already did it
    final res = await api.saveNote(vaultId, task.noteId, note.version, r.body);
    switch (res) {
      case Saved():
        return ToggleOutcome.toggled;
      case Conflict(:final current):
        note = current;
      case Deleted():
        return ToggleOutcome.stale;
    }
  }
  return ToggleOutcome.stale;
}

class TasksScreen extends ConsumerStatefulWidget {
  const TasksScreen({super.key, required this.vault, required this.onOpen, required this.onToggle});
  final VaultSummary vault;

  /// Open the note (the screen pops itself first).
  final void Function(String noteId) onOpen;
  final ToggleTask onToggle;

  @override
  ConsumerState<TasksScreen> createState() => _TasksScreenState();
}

class _TasksScreenState extends ConsumerState<TasksScreen> {
  TaskStatus _status = TaskStatus.open;

  /// Ticks made here since the list loaded ('noteId:line' -> done).
  final Map<String, bool> _local = {};
  final Set<String> _busy = {};

  bool get _canEdit => widget.vault.role.atLeast(Role.editor);
  (String, TaskStatus) get _key => (widget.vault.id, _status);

  static String _id(VaultTask t) => '${t.noteId}:${t.line}';

  void _snack(String text) => ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));

  void _reload() {
    _local.clear();
    ref.invalidate(tasksProvider(_key));
  }

  Future<void> _toggle(VaultTask t) async {
    final id = _id(t);
    if (_busy.contains(id)) return;
    final shown = _local[id] ?? t.done;
    setState(() {
      _busy.add(id);
      _local[id] = !shown;
    });
    // The list may be stale after earlier ticks here: send what is shown.
    final current = t.withDone(shown);
    try {
      final out = await widget.onToggle(current);
      if (!mounted) return;
      if (out == ToggleOutcome.stale) {
        _snack('That task changed since this list was made. Refreshing…');
        _reload();
      }
    } on UnauthorizedException {
      return;
    } catch (e) {
      if (!mounted) return;
      setState(() => _local[id] = shown);
      _snack('Couldn’t update the task: ${e is ApiException ? e.code : e}');
    } finally {
      if (mounted) setState(() => _busy.remove(id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final tasks = ref.watch(tasksProvider(_key));
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Tasks'),
        actions: [IconButton(tooltip: 'Refresh tasks', icon: const Icon(Icons.refresh), onPressed: _reload)],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.all(12),
            child: SegmentedButton<TaskStatus>(
              segments: const [
                ButtonSegment(value: TaskStatus.open, label: Text('Open')),
                ButtonSegment(value: TaskStatus.done, label: Text('Done')),
                ButtonSegment(value: TaskStatus.all, label: Text('All')),
              ],
              selected: {_status},
              onSelectionChanged: (s) => setState(() {
                _status = s.single;
                _local.clear();
              }),
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () {
                _local.clear();
                return ref.refresh(tasksProvider(_key).future).then((_) {}, onError: (_) {});
              },
              child: switch (tasks) {
                AsyncData(:final value) when value.isEmpty => ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: [
                      EmptyState(
                        scroll: false,
                        icon: Icons.checklist,
                        title: switch (_status) {
                          TaskStatus.open => 'No open tasks',
                          TaskStatus.done => 'No finished tasks yet',
                          TaskStatus.all => 'No tasks yet',
                        },
                        message: _status == TaskStatus.done
                            ? 'Tick a task in any note and it shows up here.'
                            : 'Add one with “- [ ] something” in any note.',
                      ),
                    ],
                  ),
                AsyncData(:final value) => _list(value, theme),
                AsyncError(:final error) => ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(children: [
                          Text('Couldn’t load the tasks: ${error is ApiException ? error.code : error}'),
                          TextButton(onPressed: _reload, child: const Text('Try again')),
                        ]),
                      ),
                    ],
                  ),
                _ => const Center(child: CircularProgressIndicator()),
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _list(List<VaultTask> tasks, ThemeData theme) {
    // Grouped by note, notes in path order, tasks in line order.
    final groups = <String, List<VaultTask>>{};
    for (final t in tasks) {
      groups.putIfAbsent(t.noteId, () => []).add(t);
    }
    final ordered = groups.values.toList()
      ..sort((a, b) => a.first.path.toLowerCase().compareTo(b.first.path.toLowerCase()));
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        for (final g in ordered) ...[
          ListTile(
            key: ValueKey('task-note:${g.first.noteId}'),
            dense: true,
            leading: const Icon(Icons.description_outlined, size: 20),
            title: Text(g.first.title.isEmpty ? g.first.path : g.first.title, style: theme.textTheme.titleSmall),
            subtitle: Text(g.first.path, overflow: TextOverflow.ellipsis),
            onTap: () {
              Navigator.of(context).pop();
              widget.onOpen(g.first.noteId);
            },
          ),
          for (final t in g.toList()..sort((a, b) => a.line.compareTo(b.line)))
            CheckboxListTile(
              key: ValueKey('task:${_id(t)}'),
              dense: true,
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: const EdgeInsets.only(left: 32, right: 16),
              value: _local[_id(t)] ?? t.done,
              onChanged: _canEdit && !_busy.contains(_id(t)) ? (_) => _toggle(t) : null,
              title: Text(t.text.isEmpty ? '(empty task)' : t.text),
            ),
        ],
      ],
    );
  }
}
