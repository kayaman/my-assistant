import 'dart:typed_data';

import 'package:notes_app/features/download/file_saver.dart';

/// Records what [saveDownload] was asked to save; answers with [result] or throws [error].
class FakeSaver implements FileSaver {
  FakeSaver({this.result = SaveResult.saved, this.error});
  final SaveResult result;
  final Object? error;
  final saved = <(String, List<int>, String)>[];

  @override
  Future<SaveResult> save(String name, Uint8List bytes, {required String mimeType}) async {
    saved.add((name, bytes, mimeType));
    if (error != null) throw error!;
    return result;
  }
}
