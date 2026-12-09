// Attachments (M5, M11b): list by folder, upload into a folder (file_picker, streamed),
// open/download (the device's copy first), copy embed, move to a folder, delete (editor+).
import 'package:file_picker/file_picker.dart' as fp;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../providers.dart';
import 'attachment_open.dart';

export 'attachment_open.dart' show openLocalFileProvider, openUrlProvider;

/// A file chosen for upload: its size and a way to stream it (never read whole: files go
/// up to [maxFileBytes]).
class PickedFile {
  const PickedFile({required this.name, required this.size, required this.read});
  final String name;
  final int size;
  final Stream<List<int>> Function() read;
}

/// Opens the platform file picker; null when cancelled. Overridden in tests.
final pickFileProvider = Provider<Future<PickedFile?> Function()>((ref) => () async {
      final f = await fp.FilePicker.pickFile();
      if (f == null) return null;
      final size = f.lengthSync() ?? await f.length();
      if (size == null) throw Exception('couldn’t read the size of “${f.name}”');
      return PickedFile(name: f.name, size: size, read: f.readAsByteStream);
    });


String formatBytes(int n) {
  if (n < 1024) return '$n B';
  const units = ['KB', 'MB', 'GB'];
  var v = n / 1024;
  var i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return '${v < 10 ? v.toStringAsFixed(1) : v.round()} ${units[i]}';
}

const _contentTypes = {
  'png': 'image/png',
  'jpg': 'image/jpeg',
  'jpeg': 'image/jpeg',
  'gif': 'image/gif',
  'webp': 'image/webp',
  'svg': 'image/svg+xml',
  'heic': 'image/heic',
  'pdf': 'application/pdf',
  'txt': 'text/plain',
  'md': 'text/markdown',
  'csv': 'text/csv',
  'json': 'application/json',
  'zip': 'application/zip',
  'mp3': 'audio/mpeg',
  'wav': 'audio/wav',
  'm4a': 'audio/mp4',
  'mp4': 'video/mp4',
  'mov': 'video/quicktime',
  'webm': 'video/webm',
};

/// Content type from the file extension; application/octet-stream when unknown.
String contentTypeFor(String name) {
  final dot = name.lastIndexOf('.');
  if (dot <= 0) return 'application/octet-stream';
  return _contentTypes[name.substring(dot + 1).toLowerCase()] ?? 'application/octet-stream';
}

/// A name the server accepts and a ![[wikilink]] can hold (port of web cleanFileName):
/// no path separators, control characters or [ ] | # ^.
String cleanFileName(String raw) {
  final name = raw.replaceAll(RegExp(r'[/\\|#^\[\]\x00-\x1f\x7f-\x9f]'), '-').trim();
  return name.isEmpty ? 'file' : name;
}

/// Error text when a file of [size] bytes can't be uploaded; null when it can.
String? checkFileSize(int size) {
  if (size < 1) return 'That file is empty.';
  if (size > maxFileBytes) {
    return 'That file is ${formatBytes(size)}. Attachments can be up to ${formatBytes(maxFileBytes)}.';
  }
  return null;
}

/// An icon for an attachment of [t] (content type), here and in the tree.
IconData iconForAttachment(String t) {
  if (t.startsWith('image/')) return Icons.image_outlined;
  if (t == 'application/pdf') return Icons.picture_as_pdf_outlined;
  if (t.startsWith('audio/')) return Icons.audiotrack_outlined;
  if (t.startsWith('video/')) return Icons.movie_outlined;
  if (t.startsWith('text/') || t == 'application/json') return Icons.description_outlined;
  return Icons.insert_drive_file_outlined;
}

enum _Action { open, download, copyEmbed, move, delete }

/// `![[name]]`, or `![[folder/name]]` when another folder has a file of that name (so it
/// can't resolve to the other one).
String embedFor(FileMeta f, List<FileMeta> all) {
  final twin = all.any((o) => o.id != f.id && o.name.toLowerCase() == f.name.toLowerCase());
  return '![[${twin ? f.path : f.name}]]';
}

/// How a folder is named in lists: its path, or "Vault root".
String folderLabel(String folder) => folder.isEmpty ? 'Vault root' : folder;

/// Attachments: list (by folder), upload into a folder, open/download, move, delete
/// (editor+). M11b: offline it lists the tree's files; those kept on the device open, the
/// others wait for the network.
class FilesScreen extends ConsumerStatefulWidget {
  const FilesScreen({super.key, required this.vault, this.folder = ''});
  final VaultSummary vault;

  /// Where uploads go unless a folder is picked in the filter: the open note's folder.
  final String folder;

  @override
  ConsumerState<FilesScreen> createState() => _FilesScreenState();
}

class _FilesScreenState extends ConsumerState<FilesScreen> {
  /// Name of the file being uploaded, or null.
  String? _uploading;

  /// The folder shown, null = every folder.
  String? _filter;

  bool get _canEdit => widget.vault.role.atLeast(Role.editor);
  String get _vaultId => widget.vault.id;
  String get _uploadFolder => _filter ?? widget.folder;

  void _snack(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  /// Everything that lists attachments: this screen, embeds, the tree.
  static void _refresh(ProviderContainer c, String vaultId) {
    c.invalidate(filesProvider(vaultId));
    c.invalidate(treeProvider(vaultId));
  }

  Future<void> _upload() async {
    // The upload may outlive this screen; note previews still watch the files list.
    final container = ProviderScope.containerOf(context, listen: false);
    final folder = _uploadFolder;
    final PickedFile? picked;
    try {
      picked = await ref.read(pickFileProvider)();
    } catch (e) {
      if (mounted) _snack("Couldn't open the file picker: $e");
      return;
    }
    if (picked == null || !mounted) return;
    final name = cleanFileName(picked.name);
    // Size check first, before reading a possibly huge file or calling the API.
    final tooBig = checkFileSize(picked.size);
    if (tooBig != null) return _snack(tooBig);
    setState(() => _uploading = name);
    try {
      await container
          .read(apiProvider)
          .uploadFile(_vaultId, name, contentTypeFor(name), picked.size, picked.read, folder: folder);
      if (mounted) _snack(folder.isEmpty ? 'Uploaded “$name”.' : 'Uploaded “$name” to $folder.');
    } on PathTakenException {
      if (mounted) {
        _snack(folder.isEmpty ? 'A file named “$name” already exists.' : '$folder already has a file named “$name”.');
      }
    } on NotFoundException catch (e) {
      if (mounted) _snack(e.code == 'folder_not_found' ? 'The folder “$folder” no longer exists.' : 'Upload failed: $e');
    } on ForbiddenException {
      if (mounted) _snack('You need editor access to upload files.');
    } catch (e) {
      if (mounted) _snack('Upload failed: $e');
    } finally {
      if (mounted) setState(() => _uploading = null);
      _refresh(container, _vaultId);
    }
  }

  Future<void> _open(FileMeta f, {bool download = false}) async {
    try {
      await openAttachment(ref, _vaultId, f, download: download);
    } catch (e) {
      if (mounted) _snack("Couldn't open “${f.name}”: $e");
    }
  }

  Future<void> _copyEmbed(FileMeta f, List<FileMeta> all) async {
    final embed = embedFor(f, all);
    await Clipboard.setData(ClipboardData(text: embed));
    if (mounted) _snack('Copied $embed');
  }

  /// Every folder of the vault (the tree's, plus those files are in), root first.
  List<String> _folders(List<FileMeta> files) {
    final tree = ref.read(treeProvider(_vaultId)).value;
    final seen = <String, String>{'': ''};
    for (final f in [...?tree?.folders, ...files.map((f) => f.folder)]) {
      seen.putIfAbsent(f.toLowerCase(), () => f);
    }
    return seen.values.toList()..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));
  }

  Future<void> _move(FileMeta f, List<FileMeta> all) async {
    final container = ProviderScope.containerOf(context, listen: false);
    final targets = [for (final d in _folders(all)) if (d.toLowerCase() != f.folder.toLowerCase()) d];
    final to = await showDialog<String>(
      context: context,
      builder: (context) => SimpleDialog(
        title: Text('Move “${f.name}” to'),
        children: [
          for (final d in targets)
            SimpleDialogOption(
              onPressed: () => Navigator.of(context).pop(d),
              child: Row(children: [
                Icon(d.isEmpty ? Icons.home_outlined : Icons.folder_outlined, size: 20),
                const SizedBox(width: 12),
                Flexible(child: Text(folderLabel(d), overflow: TextOverflow.ellipsis)),
              ]),
            ),
        ],
      ),
    );
    if (to == null || !mounted) return;
    try {
      await container.read(apiProvider).moveFile(_vaultId, f.id, to);
      if (mounted) _snack('Moved “${f.name}” to ${folderLabel(to)}.');
    } on PathTakenException {
      if (mounted) _snack('${folderLabel(to)} already has a file named “${f.name}”.');
    } on NotFoundException catch (e) {
      if (mounted) _snack(e.code == 'folder_not_found' ? 'That folder no longer exists.' : "Couldn't move “${f.name}”: $e");
    } catch (e) {
      if (mounted) _snack("Couldn't move “${f.name}”: $e");
    }
    _refresh(container, _vaultId);
  }

  /// Moves the file to the trash (restorable for 30 days); the snack bar offers Undo.
  Future<void> _delete(FileMeta f) async {
    final container = ProviderScope.containerOf(context, listen: false);
    final api = container.read(apiProvider);
    try {
      await api.deleteFile(_vaultId, f.id);
      if (mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(SnackBar(
            content: Text('Moved “${f.name}” to the trash.'),
            action: SnackBarAction(
              label: 'Undo',
              onPressed: () async {
                try {
                  final restored = await api.restoreFile(_vaultId, f.id);
                  if (mounted && restored.name != f.name) _snack('Restored as “${restored.name}”.');
                } catch (e) {
                  if (mounted) _snack("Couldn't restore “${f.name}”: $e");
                }
                _refresh(container, _vaultId);
              },
            ),
          ));
      }
    } catch (e) {
      if (mounted) _snack("Couldn't move “${f.name}” to the trash: $e");
    }
    _refresh(container, _vaultId);
  }

  void _onAction(FileMeta f, _Action a, List<FileMeta> all) {
    switch (a) {
      case _Action.open:
        _open(f);
      case _Action.download:
        _open(f, download: true);
      case _Action.copyEmbed:
        _copyEmbed(f, all);
      case _Action.move:
        _move(f, all);
      case _Action.delete:
        _delete(f);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Before the status stream says anything, the engine's own view (no needless request).
    final online = ref.watch(syncStatusProvider(_vaultId)).value?.online ??
        ref.read(vaultSyncProvider(_vaultId))?.status.online ??
        true;
    final held = ref.watch(attachmentStateProvider(_vaultId)).value?.held ?? const <String, String>{};
    // Kept alive for the folder list; offline it is the list itself (the tree's files).
    final tree = ref.watch(treeProvider(_vaultId));
    final AsyncValue<List<FileMeta>> files;
    if (online) {
      files = ref.watch(filesProvider(_vaultId));
    } else {
      files = switch (tree) {
        AsyncData(:final value) when value.filesListed =>
          AsyncData([for (final f in value.files) FileMeta.fromTree(f)]),
        AsyncLoading() => const AsyncLoading(),
        _ => AsyncError('Attachments are $onlineOnlyHint.', StackTrace.empty),
      };
    }
    final canUpload = _canEdit && online && _uploading == null;
    final target = _uploadFolder;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Attachments'),
        bottom: _uploading == null
            ? null
            : const PreferredSize(
                preferredSize: Size.fromHeight(2),
                child: LinearProgressIndicator(minHeight: 2),
              ),
      ),
      floatingActionButton: _canEdit
          ? FloatingActionButton.extended(
              tooltip: online ? 'Upload to ${folderLabel(target)}' : 'Upload ($onlineOnlyHint)',
              onPressed: canUpload ? _upload : null,
              icon: const Icon(Icons.upload_file),
              label: Text(_uploading == null ? 'Upload' : 'Uploading…'),
            )
          : null,
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _filterBar(files.value ?? const []),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () => online
                  ? ref.refresh(filesProvider(_vaultId).future).then((_) {}, onError: (_) {})
                  : Future<void>.value(),
              child: files.when(
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (e, _) => _scrollable(Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(online ? "Couldn't load the attachments: $e" : 'Attachments are $onlineOnlyHint.',
                        textAlign: TextAlign.center),
                    if (online) ...[
                      const SizedBox(height: 8),
                      FilledButton(
                        onPressed: () => ref.invalidate(filesProvider(_vaultId)),
                        child: const Text('Retry'),
                      ),
                    ],
                  ],
                )),
                data: (all) {
                  final shown = [
                    for (final f in all)
                      if (_filter == null || f.folder.toLowerCase() == _filter!.toLowerCase()) f,
                  ];
                  if (shown.isEmpty) {
                    return _scrollable(Text(
                      _canEdit ? 'No attachments yet. Upload one to embed it in a note.' : 'No attachments yet.',
                    ));
                  }
                  return ListView.builder(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.only(bottom: 88),
                    itemCount: shown.length,
                    itemBuilder: (context, i) => _row(shown[i], all, online: online, local: held[shown[i].id]),
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _filterBar(List<FileMeta> files) {
    final folders = _folders(files);
    final current = _filter;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      child: Row(children: [
        const Icon(Icons.folder_outlined, size: 20),
        const SizedBox(width: 12),
        Expanded(
          child: DropdownButton<String?>(
            key: const Key('folder-filter'),
            isExpanded: true,
            underline: const SizedBox.shrink(),
            value: current == null || folders.contains(current) ? current : null,
            onChanged: (v) => setState(() => _filter = v),
            items: [
              const DropdownMenuItem<String?>(value: null, child: Text('All folders')),
              for (final d in folders) DropdownMenuItem<String?>(value: d, child: Text(folderLabel(d))),
            ],
          ),
        ),
      ]),
    );
  }

  /// Centered content that still allows pull-to-refresh.
  Widget _scrollable(Widget child) => LayoutBuilder(
        builder: (context, c) => SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: c.maxHeight),
            child: Center(child: Padding(padding: const EdgeInsets.all(24), child: child)),
          ),
        ),
      );

  Widget _row(FileMeta f, List<FileMeta> all, {required bool online, required String? local}) {
    final ready = f.ready;
    final usable = ready && (online || local != null);
    final size = formatBytes(f.size);
    final where = f.folder.isEmpty ? size : '${f.folder} · $size';
    final subtitle = !ready
        ? 'Uploading… / incomplete'
        : !usable
            ? '$where · $onlineOnlyHint'
            : where;
    return ListTile(
      key: ValueKey('file-${f.id}'),
      enabled: ready && usable,
      leading: Icon(iconForAttachment(f.contentType)),
      title: Text(f.name, overflow: TextOverflow.ellipsis),
      subtitle: Text(subtitle),
      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
        if (local != null)
          const Tooltip(
            message: 'Kept on this device',
            child: Icon(Icons.offline_pin_outlined, size: 18),
          ),
        if (ready || _canEdit)
          PopupMenuButton<_Action>(
            tooltip: 'Actions for ${f.name}',
            onSelected: (a) => _onAction(f, a, all),
            itemBuilder: (_) => [
              if (ready) ...[
                PopupMenuItem(value: _Action.open, enabled: usable, child: const Text('Open')),
                if (online) const PopupMenuItem(value: _Action.download, child: Text('Download')),
                const PopupMenuItem(value: _Action.copyEmbed, child: Text('Copy embed')),
                if (_canEdit && online) const PopupMenuItem(value: _Action.move, child: Text('Move to folder…')),
              ],
              if (_canEdit && online) const PopupMenuItem(value: _Action.delete, child: Text('Move to trash')),
            ],
          ),
      ]),
      onTap: usable ? () => _open(f) : null,
    );
  }
}
