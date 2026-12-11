// Vault export and import (M9): asynchronous server jobs, polled until done.
// Export: start -> poll -> open the zip's download URL in the browser.
// Folder download: the same export job with a folder -> poll -> fetch the zip and save it
// on the device (FileSaver).
// Import: pick a .zip -> size check -> presigned POST -> start -> poll -> stats.
import 'dart:async';

import 'package:file_picker/file_picker.dart' as fp;
import 'package:flutter/material.dart';

import '../../workspace/error_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../providers.dart';
import '../download/download.dart' show folderZipName;
import '../download/file_saver.dart';
import '../files/files_screen.dart' show formatBytes, openUrlProvider;

/// A zip chosen for import.
class PickedZip {
  const PickedZip({required this.name, required this.size, required this.read});
  final String name;
  final int size;
  final Stream<List<int>> Function() read;
}

/// Opens the platform picker for a .zip; null when cancelled. Overridden in tests.
final pickZipProvider = Provider<Future<PickedZip?> Function()>((ref) => () async {
      final f = await fp.FilePicker.pickFile(type: fp.FileType.custom, allowedExtensions: const ['zip']);
      if (f == null) return null;
      final size = f.lengthSync() ?? await f.length() ?? 0;
      return PickedZip(name: f.name, size: size, read: f.readAsByteStream);
    });

/// How often a running job is polled.
final jobPollIntervalProvider = Provider<Duration>((ref) => const Duration(seconds: 2));

/// Error text for a zip of [size] bytes, or null when it can be imported.
String? checkImportSize(int size) {
  if (size < 1) return 'That file is empty.';
  if (size > maxImportBytes) {
    return 'That zip is ${formatBytes(size)}. Imports can be up to ${formatBytes(maxImportBytes)}.';
  }
  return null;
}

/// User-facing text for a job or start error [code].
String jobErrorText(String? code) => switch (code) {
      'invalid_archive' => 'That file isn’t a zip the server can read.',
      'import_too_large' => 'That zip is too large to import.',
      'job_running' => 'An export or import is already in progress in this library. Try again in a few minutes.',
      null || '' => 'The job failed.',
      final c => 'The job failed ($c).',
    };

Future<void> exportVault(BuildContext context, VaultSummary vault) => showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => JobDialog(
        title: 'Export “${vault.name}”',
        vaultId: vault.id,
        start: (api) => api.startExport(vault.id),
      ),
    );

/// Exports [folder] of [vault] (any role) and saves the zip as `<folder name>.zip`.
Future<void> exportFolder(BuildContext context, VaultSummary vault, String folder) {
  final name = folderZipName(folder);
  return showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => JobDialog(
      title: 'Download “${name.substring(0, name.length - 4)}”',
      vaultId: vault.id,
      start: (api) => api.startExport(vault.id, folder: folder),
      saveAs: name,
    ),
  );
}

/// Picks a zip and imports it into [vault] (editor+).
Future<void> importVault(BuildContext context, WidgetRef ref, VaultSummary vault) async {
  final messenger = ScaffoldMessenger.of(context);
  final PickedZip? zip;
  try {
    zip = await ref.read(pickZipProvider)();
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(couldnt('open the file picker', e))));
    return;
  }
  if (zip == null || !context.mounted) return;
  if (!zip.name.toLowerCase().endsWith('.zip')) {
    messenger.showSnackBar(const SnackBar(content: Text('Choose a .zip file (for example an Obsidian vault).')));
    return;
  }
  final tooBig = checkImportSize(zip.size);
  if (tooBig != null) {
    messenger.showSnackBar(SnackBar(content: Text(tooBig)));
    return;
  }
  await showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => JobDialog(
      title: 'Import into “${vault.name}”',
      vaultId: vault.id,
      start: (api) => api.startImport(vault.id, zip!.size, zip.read),
    ),
  );
}

/// Starts a job, polls it until it finishes and shows the outcome. A finished export is
/// opened in the browser, or with [saveAs] fetched and saved on the device under that name
/// (the dialog closes once it is saved).
class JobDialog extends ConsumerStatefulWidget {
  const JobDialog({super.key, required this.title, required this.vaultId, required this.start, this.saveAs});
  final String title;
  final String vaultId;
  final Future<Job> Function(NotesApi api) start;
  final String? saveAs;

  @override
  ConsumerState<JobDialog> createState() => _JobDialogState();
}

class _JobDialogState extends ConsumerState<JobDialog> {
  Job? _job;
  String? _error;
  bool _cancelled = false;
  bool _saving = false;
  /// Kept while mounted: the "Saved" snack bar is shown as the dialog closes.
  late ScaffoldMessengerState _messenger;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _messenger = ScaffoldMessenger.of(context);
  }

  @override
  void initState() {
    super.initState();
    unawaited(_run());
  }

  @override
  void dispose() {
    _cancelled = true;
    super.dispose();
  }

  Future<void> _run() async {
    final api = ref.read(apiProvider);
    final interval = ref.read(jobPollIntervalProvider);
    try {
      var job = await widget.start(api);
      while (!_cancelled) {
        if (mounted) setState(() => _job = job);
        if (job.status.finished) break;
        await Future<void>.delayed(interval);
        if (_cancelled) return;
        job = await api.job(widget.vaultId, job.id);
      }
      if (_cancelled) return;
      if (job.status == JobStatus.done) {
        if (job.kind == 'import') {
          ref.invalidate(treeProvider(widget.vaultId));
          ref.invalidate(filesProvider(widget.vaultId));
        } else if (job.url != null) {
          await (widget.saveAs != null ? _save(job.url!) : _download(job.url!));
        }
      }
    } on UnauthorizedException {
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? jobErrorText(e.code) : friendlyError(e));
    }
  }

  Future<void> _download(String url) async {
    try {
      await ref.read(openUrlProvider)(Uri.parse(url));
    } catch (e) {
      if (mounted) setState(() => _error = couldnt('open the download', e));
    }
  }

  Future<void> _save(String url) async {
    final name = widget.saveAs!;
    setState(() => _saving = true);
    var ok = false;
    try {
      final bytes = await ref.read(fetchBytesProvider)(Uri.parse(url));
      if (!mounted) return;
      ok = await saveDownload(_messenger, ref.read(fileSaverProvider), name, bytes, mimeType: 'application/zip');
    } catch (e) {
      debugPrint('could not fetch $name: $e');
      _messenger.showSnackBar(SnackBar(content: Text('Couldn’t save $name')));
    }
    if (!mounted) return;
    if (ok) return Navigator.of(context).pop();
    setState(() => _saving = false);
  }

  @override
  Widget build(BuildContext context) {
    final job = _job;
    final done = _error != null || (job?.status.finished ?? false);
    final Widget body;
    if (_error != null) {
      body = Text(_error!);
    } else if (job == null) {
      body = const _Working('Starting…');
    } else {
      body = switch (job.status) {
        JobStatus.queued => const _Working('Waiting to start…'),
        JobStatus.running => _Working(job.kind == 'import' ? 'Importing…' : 'Preparing the zip…'),
        JobStatus.failed => Text(jobErrorText(job.error)),
        JobStatus.done => job.kind == 'import'
            ? Text(_stats(job.stats))
            : widget.saveAs == null
                ? const Text('Your zip is ready. It downloads in your browser; the link works for a day.')
                : _saving
                    ? const _Working('Saving…')
                    : const Text('Your zip is ready.'),
      };
    }
    final url = job?.url;
    return AlertDialog(
      title: Text(widget.title),
      content: body,
      actions: [
        if (job != null && job.status == JobStatus.done && job.kind == 'export' && url != null && !_saving)
          widget.saveAs != null
              ? TextButton(onPressed: () => _save(url), child: const Text('Save again'))
              : TextButton(onPressed: () => _download(url), child: const Text('Download again')),
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(done ? 'Close' : 'Hide'),
        ),
      ],
    );
  }

  static String _stats(JobStats? s) {
    if (s == null) return 'Import finished.';
    final parts = [
      'Imported ${s.notes} note${s.notes == 1 ? '' : 's'} and ${s.files} attachment${s.files == 1 ? '' : 's'}.',
      if (s.renamed > 0) '${s.renamed} renamed to avoid clashes.',
      if (s.skipped > 0) '${s.skipped} skipped.',
    ];
    return parts.join(' ');
  }
}

class _Working extends StatelessWidget {
  const _Working(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Row(children: [
        const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: 16),
        Flexible(child: Text(text)),
      ]);
}
