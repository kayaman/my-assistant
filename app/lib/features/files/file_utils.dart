// Attachment helpers (M5, M11b) and the upload behind the folder menu's "Upload here…":
// pick a file (file_picker, streamed), check its size, upload it into a folder. Files live
// in folders only: an upload with no folder goes to Files/ (uploadFolder in core/paths.dart),
// and a missing folder is created first (web/src/files/upload.ts does the same).
import 'package:file_picker/file_picker.dart' as fp;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart';
import '../../api/models.dart';
import '../../core/paths.dart';
import '../../providers.dart';
import '../../workspace/error_text.dart';
import '../../workspace/folder_picker.dart' show folderLabel;

export '../../workspace/folder_picker.dart' show folderLabel;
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

/// An icon for an attachment of [t] (content type) in the tree.
IconData iconForAttachment(String t) {
  if (t.startsWith('image/')) return Icons.image_outlined;
  if (t == 'application/pdf') return Icons.picture_as_pdf_outlined;
  if (t.startsWith('audio/')) return Icons.audiotrack_outlined;
  if (t.startsWith('video/')) return Icons.movie_outlined;
  if (t.startsWith('text/') || t == 'application/json') return Icons.description_outlined;
  return Icons.insert_drive_file_outlined;
}

/// The embed to paste for [f]: `![[name]]`, or `![[folder/name]]` when another file in
/// [all] has that name (so it can't resolve to the other one).
String embedFor(TreeFile f, List<TreeFile> all) {
  final twin = all.any((o) => o.id != f.id && o.name.toLowerCase() == f.name.toLowerCase());
  return '![[${twin ? f.path : f.name}]]';
}

/// Runs [write], which puts a file into [folder]; when the server answers that the folder
/// doesn't exist (404 folder_not_found), creates it and runs [write] once more. So the first
/// upload into Files/ creates that folder.
Future<T> inFolder<T>(NotesApi api, String vaultId, String folder, Future<T> Function() write) async {
  try {
    return await write();
  } on NotFoundException catch (e) {
    if (e.code != 'folder_not_found') rethrow;
  }
  await api.createFolder(vaultId, folder);
  return write();
}

/// "Upload here…": picks a file and uploads it into [folder] ('' = Files/), then refreshes
/// everything that lists attachments (the tree, embeds). Returns what to tell the user, or
/// null when the picker was cancelled. Reads through [container], so it may outlive the
/// widget that started it.
Future<String?> pickAndUpload(ProviderContainer container, String vaultId, String folder) async {
  final target = uploadFolder(folder);
  final PickedFile? picked;
  try {
    picked = await container.read(pickFileProvider)();
  } catch (e) {
    return couldnt('open the file picker', e);
  }
  if (picked == null) return null;
  final file = picked;
  final name = cleanFileName(file.name);
  // Size check first, before reading a possibly huge file or calling the API.
  final tooBig = checkFileSize(file.size);
  if (tooBig != null) return tooBig;
  final api = container.read(apiProvider);
  try {
    final stored = await inFolder(
      api,
      vaultId,
      target,
      () => api.uploadFile(vaultId, name, contentTypeFor(name), file.size, file.read, folder: target),
    );
    return 'Uploaded “${stored.name}” to ${folderLabel(stored.folder)}.';
  } on PathTakenException {
    return '$target already has a file named “$name”.';
  } on ForbiddenException {
    return 'You need editor access to upload files.';
  } catch (e) {
    return couldnt('upload “$name”', e);
  } finally {
    container.invalidate(filesProvider(vaultId));
    container.invalidate(treeProvider(vaultId));
  }
}
