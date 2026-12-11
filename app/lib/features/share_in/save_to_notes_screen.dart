// "Save to Notes": a share from another app becomes `Inbox/<title>.md` in a vault the user
// can edit. Images are uploaded as attachments first and embedded with `![[name]]`.
import 'dart:io';

import 'package:flutter/material.dart';

import '../../core/brand.dart';
import '../../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../core/notetext.dart';
import '../../core/paths.dart';
import '../../providers.dart';
import '../../settings/app_settings.dart';
import '../files/file_utils.dart' show checkFileSize, cleanFileName, contentTypeFor, inFolder;
import 'incoming_share.dart';

const inboxFolder = 'Inbox';
const _maxTitle = 60;

/// Reads a shared file's bytes. Overridden in tests.
final readSharedFileProvider = Provider<Future<List<int>> Function(String path)>(
  (ref) => (path) => File(path).readAsBytes(),
);

/// A note title from the shared text: its first non-empty line without Markdown heading
/// marks or characters a file name can't hold, at most 60 characters; else `Shared <now>`.
String suggestTitle(String text, DateTime now) {
  final first = text.split('\n').map((l) => l.trim()).firstWhere((l) => l.isNotEmpty, orElse: () => '');
  var t = first
      .replaceFirst(RegExp(r'^#+\s*'), '')
      .replaceAll(RegExp(r'^https?://', caseSensitive: false), '')
      .replaceAll(RegExp(r'[\\/:*?"<>|#^\[\]\u0000-\u001f\u007f]'), ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim()
      .replaceFirst(RegExp(r'^\.+'), '')
      .trim();
  if (t.length > _maxTitle) t = t.substring(0, _maxTitle).trim();
  return t.isEmpty ? 'Shared ${formatDate(now, 'YYYY-MM-DD HH-mm')}' : t;
}

/// `Inbox/<title>.md`, or `Inbox/<title> 2.md`, `… 3.md`, … when taken ([taken] holds
/// pathKey()s). [from] starts the numbering further on (after a lost race).
String uniqueInboxPath(String title, Set<String> taken, {int from = 1}) {
  for (var n = from;; n++) {
    final path = '$inboxFolder/${n == 1 ? title : '$title $n'}.md';
    if (!taken.contains(pathKey(path))) return path;
  }
}

/// `name.ext` -> `name 2.ext`.
String numberedFileName(String name, int n) {
  if (n <= 1) return name;
  final dot = name.lastIndexOf('.');
  return dot <= 0 ? '$name $n' : '${name.substring(0, dot)} $n${name.substring(dot)}';
}

/// The shared text, then one embed per uploaded image.
String sharedNoteBody(String text, List<String> imageNames) {
  final embeds = [for (final n in imageNames) '![[$n]]'].join('\n');
  final t = text.trim();
  if (embeds.isEmpty) return '$t\n';
  return t.isEmpty ? '$embeds\n' : '$t\n\n$embeds\n';
}

class SaveToNotesScreen extends ConsumerStatefulWidget {
  const SaveToNotesScreen({super.key, required this.share, required this.vaults});
  final IncomingShare share;

  /// All the user's vaults; only those they can edit are offered.
  final List<VaultSummary> vaults;

  @override
  ConsumerState<SaveToNotesScreen> createState() => _SaveToNotesScreenState();
}

class _SaveToNotesScreenState extends ConsumerState<SaveToNotesScreen> {
  late final List<VaultSummary> _writable = [
    for (final v in widget.vaults)
      if (v.role.atLeast(Role.editor)) v,
  ];
  late String? _vaultId = () {
    final last = ref.read(settingsProvider).lastShareVault;
    return _writable.any((v) => v.id == last) ? last : _writable.firstOrNull?.id;
  }();
  late final _title = TextEditingController(text: suggestTitle(widget.share.text, DateTime.now()));
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<String> _upload(NotesApi api, String vaultId, SharedFile f, Set<String> takenNames) async {
    final bytes = await ref.read(readSharedFileProvider)(f.path);
    final tooBig = checkFileSize(bytes.length);
    if (tooBig != null) throw _UserError('“${f.name}”: $tooBig');
    final base = cleanFileName(f.name);
    final type = (f.mimeType?.contains('/') ?? false) ? f.mimeType! : contentTypeFor(base);
    for (var n = 1; n < 50; n++) {
      final name = numberedFileName(base, n);
      if (takenNames.contains(name.toLowerCase())) continue;
      try {
        // Into Inbox/ beside the note (created if missing): files never sit at the top level.
        final meta = await inFolder(
          api,
          vaultId,
          inboxFolder,
          () => api.uploadFile(vaultId, name, type, bytes.length, () => Stream.value(bytes), folder: inboxFolder),
        );
        takenNames.add(meta.name.toLowerCase());
        return meta.name;
      } on PathTakenException {
        takenNames.add(name.toLowerCase());
      }
    }
    throw _UserError('Couldn’t find a free name for “${f.name}”.');
  }

  Future<void> _save() async {
    final vaultId = _vaultId;
    if (vaultId == null) return;
    final title = _title.text.trim().replaceFirst(RegExp(r'\.md$', caseSensitive: false), '').trim();
    String probe;
    try {
      probe = normalizePath('$inboxFolder/$title.md');
    } on InvalidPathException {
      return setState(() => _error = 'That title can’t be a note name.');
    }
    if (title.isEmpty || title.contains('/') || titleFromPath(probe) != title) {
      return setState(() => _error = 'Enter a title without “/”.');
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = ref.read(apiProvider);
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final names = <String>[];
      if (widget.share.images.isNotEmpty) {
        final taken = {
          for (final f in await api.listFiles(vaultId))
            if (pathKey(f.folder) == pathKey(inboxFolder)) f.name.toLowerCase(),
        };
        for (final img in widget.share.images) {
          names.add(await _upload(api, vaultId, img, taken));
        }
        ref.invalidate(filesProvider(vaultId));
      }
      final body = sharedNoteBody(widget.share.text, names);
      final taken = {for (final n in (await api.tree(vaultId)).notes) pathKey(n.path)};
      Note? created;
      var from = 1;
      for (var attempt = 0; attempt < 10 && created == null; attempt++) {
        final path = uniqueInboxPath(title, taken, from: from);
        try {
          created = await api.createNote(vaultId, path, body: body);
        } on PathTakenException {
          taken.add(pathKey(path));
          from++;
        }
      }
      if (created == null) throw _UserError('Couldn’t find a free name in $inboxFolder.');
      ref.read(settingsProvider.notifier).setLastShareVault(vaultId);
      ref.invalidate(treeProvider(vaultId));
      final vaultName = _writable.firstWhere((v) => v.id == vaultId).name;
      navigator.pop();
      messenger.showSnackBar(SnackBar(content: Text('Saved to ${created.path} in $vaultName.')));
    } on UnauthorizedException {
      return;
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e is _UserError ? e.message : couldnt('save', e);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final share = widget.share;
    return Scaffold(
      appBar: AppBar(title: const Text('Save to $brand')),
      body: _writable.isEmpty
          ? const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text('You have no library you can write to. Create one first, or ask for editor access.',
                    textAlign: TextAlign.center),
              ),
            )
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                DropdownButtonFormField<String>(
                  key: const Key('share-vault'),
                  initialValue: _vaultId,
                  decoration: const InputDecoration(labelText: 'Library'),
                  items: [for (final v in _writable) DropdownMenuItem(value: v.id, child: Text(v.name))],
                  onChanged: _busy ? null : (id) => setState(() => _vaultId = id),
                ),
                const SizedBox(height: 12),
                TextField(
                  key: const Key('share-title'),
                  controller: _title,
                  enabled: !_busy,
                  decoration: const InputDecoration(labelText: 'Title', helperText: 'Saved in the $inboxFolder folder.'),
                ),
                const SizedBox(height: 16),
                Text('Preview', style: theme.textTheme.titleSmall),
                const SizedBox(height: 8),
                if (share.text.trim().isNotEmpty)
                  Container(
                    constraints: const BoxConstraints(maxHeight: 240),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      border: Border.all(color: theme.colorScheme.outlineVariant),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: SingleChildScrollView(child: SelectableText(share.text.trim())),
                  ),
                if (share.images.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text('${share.images.length} image${share.images.length == 1 ? '' : 's'}, saved as attachments:'),
                  const SizedBox(height: 8),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final img in share.images)
                      Tooltip(
                        message: img.name,
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(6),
                          child: Image.file(
                            File(img.path),
                            width: 96,
                            height: 96,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => const SizedBox.square(dimension: 96, child: Icon(Icons.image)),
                          ),
                        ),
                      ),
                  ]),
                ],
                if (share.skipped > 0) ...[
                  const SizedBox(height: 12),
                  Text(
                    key: const Key('share-skipped'),
                    share.skipped == 1
                        ? '1 shared file was left out: $brand only reads files handed over through the share sheet.'
                        : '${share.skipped} shared files were left out: $brand only reads files handed over through the share sheet.',
                    style: TextStyle(color: theme.colorScheme.error),
                  ),
                ],
                if (_error != null) ...[
                  const SizedBox(height: 12),
                  Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
                ],
                const SizedBox(height: 24),
                Wrap(alignment: WrapAlignment.end, spacing: 12, children: [
                  TextButton(onPressed: _busy ? null : () => Navigator.of(context).pop(), child: const Text('Cancel')),
                  FilledButton.icon(
                    onPressed: _busy || _vaultId == null || !share.hasContent ? null : _save,
                    icon: _busy
                        ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.save_alt),
                    label: const Text('Save'),
                  ),
                ]),
              ],
            ),
    );
  }
}

class _UserError implements Exception {
  _UserError(this.message);
  final String message;
}
