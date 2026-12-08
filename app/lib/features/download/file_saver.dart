// Saving a download on the device, behind [FileSaver] so tests can fake it.
// The platform save dialog first (file_picker: Android "Save to…" through SAF, a save dialog
// on Linux); when that fails or is unsupported, the OS share sheet with a temp file.
import 'dart:io';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart' as fp;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

enum SaveResult {
  /// Written where the user chose.
  saved,

  /// The user closed the save dialog.
  cancelled,

  /// Saving didn't work; the file went to the share sheet instead.
  shared,
}

abstract interface class FileSaver {
  /// Saves [bytes] as [name]; throws when neither saving nor sharing worked.
  Future<SaveResult> save(String name, Uint8List bytes, {required String mimeType});
}

/// Opens a save dialog for [bytes]; the saved file's Uri, or null when cancelled.
typedef SaveDialog = Future<Uri?> Function(String name, Uint8List bytes, String mimeType);

/// Shares the file at [path].
typedef ShareFile = Future<void> Function(String path);

class PlatformFileSaver implements FileSaver {
  PlatformFileSaver({SaveDialog? saveDialog, ShareFile? shareFile, Future<Directory> Function()? tempDir})
      : _saveDialog = saveDialog ?? _filePickerSave,
        _shareFile = shareFile ?? _shareXFile,
        _tempDir = tempDir ?? getTemporaryDirectory;

  final SaveDialog _saveDialog;
  final ShareFile _shareFile;
  final Future<Directory> Function() _tempDir;

  static Future<Uri?> _filePickerSave(String name, Uint8List bytes, String mimeType) =>
      fp.FilePicker.saveFile(fileName: name, bytes: bytes, mimeType: mimeType);

  static Future<void> _shareXFile(String path) async {
    await SharePlus.instance.share(ShareParams(files: [XFile(path)]));
  }

  @override
  Future<SaveResult> save(String name, Uint8List bytes, {required String mimeType}) async {
    try {
      final uri = await _saveDialog(name, bytes, mimeType);
      return uri == null ? SaveResult.cancelled : SaveResult.saved;
    } catch (e) {
      debugPrint('save dialog failed, sharing instead: $e');
    }
    // A folder of its own, so the shared file keeps its name.
    final dir = await (await _tempDir()).createTemp('download');
    final file = File('${dir.path}/$name');
    await file.writeAsBytes(bytes, flush: true);
    await _shareFile(file.path);
    return SaveResult.shared;
  }
}

final fileSaverProvider = Provider<FileSaver>((ref) => PlatformFileSaver());

/// GETs [uri] (a presigned S3 URL: no auth header) and returns the body. Throws on non-2xx.
final fetchBytesProvider = Provider<Future<Uint8List> Function(Uri uri)>((ref) => http.readBytes);

/// Saves [bytes] as [name] and tells the user: `Saved <name>` or `Couldn’t save <name>`.
/// Nothing is said when the dialog was cancelled or the share sheet took over. True when
/// the file was saved or shared.
Future<bool> saveDownload(
  ScaffoldMessengerState messenger,
  FileSaver saver,
  String name,
  List<int> bytes, {
  required String mimeType,
}) async {
  try {
    final r = await saver.save(name, bytes is Uint8List ? bytes : Uint8List.fromList(bytes), mimeType: mimeType);
    if (r == SaveResult.saved) messenger.showSnackBar(SnackBar(content: Text('Saved $name')));
    return r != SaveResult.cancelled;
  } catch (e) {
    debugPrint('could not save $name: $e');
    messenger.showSnackBar(SnackBar(content: Text('Couldn’t save $name')));
    return false;
  }
}
