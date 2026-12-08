// Attachments (M5): list, upload (file_picker), open/download, copy embed, delete (editor+).
import 'package:file_picker/file_picker.dart' as fp;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../providers.dart';

/// A file chosen for upload. [size] is null when the platform can't tell without reading.
class PickedFile {
  const PickedFile({required this.name, required this.size, required this.read});
  final String name;
  final int? size;
  final Future<List<int>> Function() read;
}

/// Opens the platform file picker; null when cancelled. Overridden in tests.
final pickFileProvider = Provider<Future<PickedFile?> Function()>((ref) => () async {
      final f = await fp.FilePicker.pickFile();
      if (f == null) return null;
      return PickedFile(name: f.name, size: await f.length(), read: f.readAsBytes);
    });

/// Opens a URL outside the app (browser / system viewer). Overridden in tests.
final openUrlProvider = Provider<Future<void> Function(Uri)>((ref) => (uri) async {
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
        throw Exception('No app can open this link.');
      }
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

IconData _iconFor(FileMeta f) {
  final t = f.contentType;
  if (t.startsWith('image/')) return Icons.image_outlined;
  if (t == 'application/pdf') return Icons.picture_as_pdf_outlined;
  if (t.startsWith('audio/')) return Icons.audiotrack_outlined;
  if (t.startsWith('video/')) return Icons.movie_outlined;
  if (t.startsWith('text/') || t == 'application/json') return Icons.description_outlined;
  return Icons.insert_drive_file_outlined;
}

enum _Action { open, download, copyEmbed, delete }

/// Attachments: list, upload (file_picker), open/download, delete (editor+).
class FilesScreen extends ConsumerStatefulWidget {
  const FilesScreen({super.key, required this.vault});
  final VaultSummary vault;

  @override
  ConsumerState<FilesScreen> createState() => _FilesScreenState();
}

class _FilesScreenState extends ConsumerState<FilesScreen> {
  /// Name of the file being uploaded, or null.
  String? _uploading;

  bool get _canEdit => widget.vault.role.atLeast(Role.editor);
  String get _vaultId => widget.vault.id;

  void _snack(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _upload() async {
    // The upload may outlive this screen; note previews still watch the files list.
    final container = ProviderScope.containerOf(context, listen: false);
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
    if (picked.size != null) {
      final tooBig = checkFileSize(picked.size!);
      if (tooBig != null) return _snack(tooBig);
    }
    setState(() => _uploading = name);
    try {
      final bytes = await picked.read();
      final tooBig = checkFileSize(bytes.length);
      if (tooBig != null) {
        if (mounted) _snack(tooBig);
        return;
      }
      await container.read(apiProvider).uploadFile(_vaultId, name, contentTypeFor(name), bytes);
      if (mounted) _snack('Uploaded “$name”.');
    } on PathTakenException {
      if (mounted) _snack('A file named “$name” already exists.');
    } on ForbiddenException {
      if (mounted) _snack('You need editor access to upload files.');
    } catch (e) {
      if (mounted) _snack('Upload failed: $e');
    } finally {
      if (mounted) setState(() => _uploading = null);
      container.invalidate(filesProvider(_vaultId));
    }
  }

  Future<void> _open(FileMeta f, {bool download = false}) async {
    try {
      final openUrl = ref.read(openUrlProvider);
      final url = await ref.read(apiProvider).fileUrl(_vaultId, f.id, download: download);
      await openUrl(url);
    } catch (e) {
      if (mounted) _snack("Couldn't open “${f.name}”: $e");
    }
  }

  Future<void> _copyEmbed(FileMeta f) async {
    await Clipboard.setData(ClipboardData(text: '![[${f.name}]]'));
    if (mounted) _snack('Copied ![[${f.name}]]');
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
                container.invalidate(filesProvider(_vaultId));
              },
            ),
          ));
      }
    } catch (e) {
      if (mounted) _snack("Couldn't move “${f.name}” to the trash: $e");
    }
    container.invalidate(filesProvider(_vaultId));
  }

  void _onAction(FileMeta f, _Action a) {
    switch (a) {
      case _Action.open:
        _open(f);
      case _Action.download:
        _open(f, download: true);
      case _Action.copyEmbed:
        _copyEmbed(f);
      case _Action.delete:
        _delete(f);
    }
  }

  @override
  Widget build(BuildContext context) {
    final files = ref.watch(filesProvider(_vaultId));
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
              onPressed: _uploading == null ? _upload : null,
              icon: const Icon(Icons.upload_file),
              label: Text(_uploading == null ? 'Upload' : 'Uploading…'),
            )
          : null,
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(filesProvider(_vaultId).future).then((_) {}, onError: (_) {}),
        child: files.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (e, _) => _scrollable(Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text("Couldn't load the attachments: $e", textAlign: TextAlign.center),
              const SizedBox(height: 8),
              FilledButton(
                onPressed: () => ref.invalidate(filesProvider(_vaultId)),
                child: const Text('Retry'),
              ),
            ],
          )),
          data: (list) => list.isEmpty
              ? _scrollable(Text(
                  _canEdit ? 'No attachments yet. Upload one to embed it in a note.' : 'No attachments yet.',
                ))
              : ListView.builder(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.only(bottom: 88),
                  itemCount: list.length,
                  itemBuilder: (context, i) => _row(list[i]),
                ),
        ),
      ),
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

  Widget _row(FileMeta f) {
    final ready = f.ready;
    return ListTile(
      key: ValueKey('file-${f.id}'),
      leading: Icon(_iconFor(f)),
      title: Text(f.name, overflow: TextOverflow.ellipsis),
      subtitle: Text(ready ? formatBytes(f.size) : 'Uploading… / incomplete'),
      onTap: ready ? () => _open(f) : null,
      trailing: !ready && !_canEdit
          ? null
          : PopupMenuButton<_Action>(
        tooltip: 'Actions for ${f.name}',
        onSelected: (a) => _onAction(f, a),
        itemBuilder: (_) => [
          if (ready) ...[
            const PopupMenuItem(value: _Action.open, child: Text('Open')),
            const PopupMenuItem(value: _Action.download, child: Text('Download')),
            const PopupMenuItem(value: _Action.copyEmbed, child: Text('Copy embed')),
          ],
          if (_canEdit) const PopupMenuItem(value: _Action.delete, child: Text('Move to trash')),
        ],
      ),
    );
  }
}
