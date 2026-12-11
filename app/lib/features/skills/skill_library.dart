// Skills: a vault's `Skills/<dir>/SKILL.md` folders (Claude's skill format), built like the
// prompt library: rows from the tree and the bodies the sync engine keeps (fetched only when
// missing), with the shared rules in core/skills.dart, and "Download for Claude (.zip)" to
// upload a skill to Claude. Port of web/src/workspace/SkillLibrary.tsx.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.dart';
import '../../core/skills.dart';
import '../../providers.dart';
import '../../theme/app_theme.dart';
import '../../workspace/error_text.dart';
import '../download/download.dart';
import '../download/file_saver.dart';
import '../prompts/prompt_library.dart' show loadNoteBodies;

/// The rows of [notes]' skills (one per `Skills/<dir>/SKILL.md`), in path order, with each
/// skill's file count from [notes] and [files]. Bodies as for prompts ([loadNoteBodies]); a
/// skill whose SKILL.md can't be had is a name-only row.
Future<List<SkillRow>> loadSkillRows(
  List<NoteMeta> notes,
  List<TreeFile> files, {
  required Future<String?> Function(String noteId) local,
  Future<NotesBatchRes> Function(List<String> ids)? fetch,
}) async {
  final skills = [for (final m in notes) if (skillDirOf(m.path) != null) m]..sort((a, b) => a.path.compareTo(b.path));
  final bodies = await loadNoteBodies(skills, local: local, fetch: fetch);
  return [
    for (final m in skills) skillRow(m, bodies[m.id], skillFiles(skillDirOf(m.path)!, notes: notes, files: files)),
  ];
}

TreeFile _treeFile(FileMeta f) =>
    TreeFile(id: f.id, name: f.name, folder: f.folder, size: f.size, contentType: f.contentType);

/// The ready attachments of a vault (the tree's, else the files list).
Future<List<TreeFile>> _files(Ref ref, String vaultId) async {
  try {
    return [for (final f in await ref.watch(embedFilesProvider(vaultId).future)) if (f.ready) _treeFile(f)];
  } catch (_) {
    return const []; // offline without a list: no file counts
  }
}

/// The rows of one vault's skills; follows the tree, so a saved or synced skill refreshes it.
final skillRowsProvider = FutureProvider.autoDispose.family<List<SkillRow>, String>((ref, vaultId) async {
  final tree = await ref.watch(treeProvider(vaultId).future);
  final files = await _files(ref, vaultId);
  final sync = ref.watch(vaultSyncProvider(vaultId));
  final api = ref.watch(apiProvider);
  return loadSkillRows(
    tree.notes,
    files,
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

/// Builds [row]'s skill zip (`<dir>/SKILL.md` and its files) and saves it as `<dir>.zip`.
Future<void> saveSkillZip(BuildContext context, WidgetRef ref, {required String vaultId, required SkillRow row}) async {
  final messenger = ScaffoldMessenger.of(context);
  final api = ref.read(apiProvider);
  final sync = ref.read(vaultSyncProvider(vaultId));
  final fetch = ref.read(fetchBytesProvider);
  final saver = ref.read(fileSaverProvider);
  final name = skillZipName(row.dir);
  Future<String> readNote(String id) async => (await (sync?.readNote(id) ?? api.getNote(vaultId, id))).body;
  final List<int> zip;
  try {
    final tree = await ref.read(treeProvider(vaultId).future);
    final files = tree.filesListed
        ? tree.files
        : [for (final f in await api.listFiles(vaultId)) if (f.ready) _treeFile(f)];
    final entries = <SkillZipFile>[];
    for (final f in skillFiles(row.dir, notes: tree.notes, files: files)) {
      entries.add((
        path: f.path,
        bytes: f.isNote ? utf8.encode(await readNote(f.id)) : await fetch(await api.fileUrl(vaultId, f.id)),
        isNote: f.isNote,
      ));
    }
    zip = buildSkillZip(dir: row.dir, skillMd: await readNote(row.id), files: entries);
  } catch (e) {
    debugPrint('could not build $name: $e');
    messenger.showSnackBar(SnackBar(content: Text('Couldn’t save $name')));
    return;
  }
  await saveDownload(messenger, saver, name, zip, mimeType: 'application/zip');
}

String _plural(int n, String one) => '$n ${n == 1 ? one : '${one}s'}';

/// The vault's skills with a filter box: the body of [SkillLibraryScreen].
class SkillLibrary extends ConsumerStatefulWidget {
  const SkillLibrary({super.key, required this.vault, required this.onOpen, required this.onNewSkill});
  final VaultSummary vault;
  final void Function(String noteId) onOpen;
  final VoidCallback onNewSkill;

  @override
  ConsumerState<SkillLibrary> createState() => _SkillLibraryState();
}

class _SkillLibraryState extends ConsumerState<SkillLibrary> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final vault = widget.vault;
    final canEdit = vault.role.atLeast(Role.editor);
    final rowsQ = ref.watch(skillRowsProvider(vault.id));
    final online = ref.isOnline(vault.id);
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
    final rows = rowsQ.value;

    Widget body;
    if (rowsQ.hasError && rows == null) {
      body = Padding(
        padding: const EdgeInsets.all(NotesTokens.space4),
        child: Text('Couldn’t load the skills. ${friendlyError(rowsQ.error!)}', style: TextStyle(color: theme.colorScheme.error)),
      );
    } else if (rows == null) {
      body = const Center(child: CircularProgressIndicator());
    } else if (rows.isEmpty) {
      body = _Empty(canEdit: canEdit, onNewSkill: widget.onNewSkill);
    } else {
      final shown = filterSkills(rows, _query);
      body = ListView(
        padding: const EdgeInsets.only(bottom: 96),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(NotesTokens.space4, 0, NotesTokens.space4, NotesTokens.space3),
            child: Text(
              '${_plural(rows.length, 'skill')} in ${vault.name}. Claude uses one when your request matches its '
              'description; download one to upload it to Claude.'
              '${rows.length > maxSkills ? ' Claude sees the first $maxSkills.' : ''}',
              style: theme.textTheme.bodyMedium?.copyWith(color: t.ink2),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(NotesTokens.space4, 0, NotesTokens.space4, NotesTokens.space3),
            child: TextField(
              key: const Key('skill-filter'),
              decoration: const InputDecoration(hintText: 'Filter skills…', prefixIcon: Icon(Icons.search), isDense: true),
              onChanged: (v) => setState(() => _query = v),
            ),
          ),
          if (shown.isEmpty)
            Padding(
              padding: const EdgeInsets.all(NotesTokens.space6),
              child: Text('No skill matches “$_query”.', textAlign: TextAlign.center, style: TextStyle(color: t.muted)),
            ),
          for (final r in shown)
            _Row(
              row: r,
              offline: !online,
              onTap: () => widget.onOpen(r.id),
              onDownload: () => saveSkillZip(context, ref, vaultId: vault.id, row: r),
            ),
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
              Expanded(child: Text('Skills', style: display(theme.textTheme.headlineMedium))),
              if (canEdit && (rows?.isNotEmpty ?? false))
                FilledButton.icon(
                  key: const Key('library-new-skill'),
                  onPressed: widget.onNewSkill,
                  icon: const Icon(Icons.add),
                  label: const Text('New skill'),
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
  const _Row({required this.row, required this.offline, required this.onTap, required this.onDownload});
  final SkillRow row;
  final bool offline;
  final VoidCallback onTap;
  final VoidCallback onDownload;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
    final desc = row.loaded ? row.description : (offline ? 'Not on this device yet.' : '…');
    final problems = row.problems.join(' ');
    return InkWell(
      onTap: onTap,
      child: Container(
        decoration: BoxDecoration(border: Border(bottom: BorderSide(color: t.rule))),
        padding: const EdgeInsets.fromLTRB(NotesTokens.space4, NotesTokens.space3, NotesTokens.space2, NotesTokens.space3),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Icon(Icons.auto_awesome_outlined, size: 20, color: t.accent),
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
                      Text(row.name, style: display(theme.textTheme.titleMedium)),
                      if (row.dir != row.name) Text(row.dir, style: theme.textTheme.bodySmall?.copyWith(color: t.muted)),
                    ],
                  ),
                  if (desc.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        desc,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodyMedium?.copyWith(color: t.ink2),
                      ),
                    ),
                  if (problems.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: NotesTokens.space2),
                      child: Tooltip(
                        message: problems,
                        child: Container(
                          key: const Key('skill-warning'),
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                          decoration: BoxDecoration(
                            color: theme.colorScheme.error.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: Text(
                            'Needs fixing',
                            semanticsLabel: 'Needs fixing: $problems',
                            style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
            if (row.files > 0) ...[
              const SizedBox(width: NotesTokens.space2),
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.attach_file, size: 14, color: t.muted),
                    Text(_plural(row.files, 'file'), style: theme.textTheme.bodySmall?.copyWith(color: t.muted)),
                  ],
                ),
              ),
            ],
            IconButton(
              tooltip: offline ? 'Download for Claude ($onlineOnlyHint)' : 'Download for Claude (.zip)',
              icon: const Icon(Icons.download_outlined),
              onPressed: offline ? null : onDownload,
            ),
          ],
        ),
      ),
    );
  }
}

class _Empty extends StatelessWidget {
  const _Empty({required this.canEdit, required this.onNewSkill});
  final bool canEdit;
  final VoidCallback onNewSkill;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = NotesTokens.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.all(NotesTokens.space4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(canEdit ? 'Make your first skill' : 'No skills here yet', style: display(theme.textTheme.titleLarge)),
          const SizedBox(height: NotesTokens.space2),
          Text(
            'A skill teaches Claude one kind of task: a SKILL.md with a name, a description of when to use '
            'it, and the steps. Notes and files in its folder come with it. Claude finds it through the '
            'connector, or download it and upload it to Claude.',
            style: theme.textTheme.bodyMedium?.copyWith(color: t.ink2, height: 1.5),
          ),
          if (canEdit) ...[
            const SizedBox(height: NotesTokens.space5),
            FilledButton.icon(
              key: const Key('new-skill-empty'),
              onPressed: onNewSkill,
              icon: const Icon(Icons.add),
              label: const Text('New skill'),
            ),
          ],
        ],
      ),
    );
  }
}

/// The Skills list as its own screen, over open notes (library menu, palette). Opening a
/// skill pops it first.
class SkillLibraryScreen extends StatelessWidget {
  const SkillLibraryScreen({super.key, required this.vault, required this.onOpen, required this.onNewSkill});
  final VaultSummary vault;
  final void Function(String noteId) onOpen;
  final VoidCallback onNewSkill;

  @override
  Widget build(BuildContext context) {
    void popThen(VoidCallback f) {
      Navigator.of(context).maybePop();
      f();
    }

    return Scaffold(
      appBar: AppBar(),
      body: SkillLibrary(
        vault: vault,
        onOpen: (id) => popThen(() => onOpen(id)),
        onNewSkill: () => popThen(onNewSkill),
      ),
    );
  }
}
