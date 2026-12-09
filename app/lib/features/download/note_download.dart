// Downloading one note: the "Download" sheet of the note menu and the two formats.
// - Markdown (.md): the body as stored; works offline (the body comes from the local copy).
// - Markdown with attachments (.zip): built on the device, the note at the root and its
//   embedded files under attachments/ (download.dart buildNoteZip). Online only.
// No PDF here (the web app prints one); it would need the pdf/printing packages.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../providers.dart';
import 'download.dart';
import 'file_saver.dart';

enum NoteDownloadFormat { markdown, zip }

/// Asks which format to download; null when dismissed. The zip is offered only when the
/// note [embedsFiles], and is disabled while not [online].
Future<NoteDownloadFormat?> showNoteDownloadSheet(
  BuildContext context, {
  required bool online,
  required bool embedsFiles,
}) =>
    showModalBottomSheet<NoteDownloadFormat>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: const Icon(Icons.description_outlined),
            title: const Text('Markdown (.md)'),
            onTap: () => Navigator.of(context).pop(NoteDownloadFormat.markdown),
          ),
          if (embedsFiles)
            ListTile(
              enabled: online,
              leading: const Icon(Icons.folder_zip_outlined),
              title: const Text('Markdown with attachments (.zip)'),
              subtitle: online ? null : const Text(onlineOnlyHint),
              onTap: () => Navigator.of(context).pop(NoteDownloadFormat.zip),
            ),
        ]),
      ),
    );

/// Saves [body] as `<title>.md`.
Future<void> saveNoteMarkdown(BuildContext context, WidgetRef ref, {required String title, required String body}) =>
    saveDownload(
      ScaffoldMessenger.of(context),
      ref.read(fileSaverProvider),
      noteFileName(title),
      utf8.encode(body),
      mimeType: 'text/markdown',
    );

/// Fetches the files [body] embeds and saves the note's zip as `<title>.zip`.
Future<void> saveNoteZip(
  BuildContext context,
  WidgetRef ref, {
  required String vaultId,
  required String title,
  required String body,
  String noteFolder = '',
}) async {
  final messenger = ScaffoldMessenger.of(context);
  final api = ref.read(apiProvider);
  final fetch = ref.read(fetchBytesProvider);
  final saver = ref.read(fileSaverProvider);
  final name = noteZipName(title);
  final List<int> zip;
  try {
    final files = attachmentsFor(body, await api.listFiles(vaultId), noteFolder: noteFolder);
    final attachments = <ZipAttachment>[];
    for (final f in files) {
      attachments.add((name: f.name, bytes: await fetch(await api.fileUrl(vaultId, f.id))));
    }
    zip = buildNoteZip(noteName: noteFileName(title), body: body, attachments: attachments);
  } catch (e) {
    debugPrint('could not build $name: $e');
    messenger.showSnackBar(SnackBar(content: Text('Couldn’t save $name')));
    return;
  }
  await saveDownload(messenger, saver, name, zip, mimeType: 'application/zip');
}
