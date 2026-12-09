// Opening an attachment (M5, M11b local first): the copy kept on the device when there is
// one, else the short-lived download link, else (offline) nothing.
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/models.dart';
import '../../providers.dart';
import '../download/download.dart' show sanitizeFileName;

/// Opens a URL outside the app (browser / system viewer). Overridden in tests.
final openUrlProvider = Provider<Future<void> Function(Uri)>((ref) => (uri) async {
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
        throw Exception('No app can open this link.');
      }
    });

/// Opens the local copy at [path] of the attachment [name] in another app. The copy is
/// stored under its id, so it is copied to a temp file with its real name first; desktop
/// opens it with the system viewer, phones hand it over through the share sheet ("Open
/// with…"). Overridden in tests.
final openLocalFileProvider = Provider<Future<void> Function(String path, String name, String contentType)>(
  (ref) => (path, name, contentType) async {
    final dir = Directory('${(await getTemporaryDirectory()).path}${Platform.pathSeparator}attachments');
    await dir.create(recursive: true);
    final copy = await File(path).copy('${dir.path}${Platform.pathSeparator}${sanitizeFileName(name, fallback: 'file')}');
    if (Platform.isLinux || Platform.isMacOS || Platform.isWindows) {
      if (await launchUrl(Uri.file(copy.path))) return;
    }
    await SharePlus.instance.share(ShareParams(files: [XFile(copy.path, mimeType: contentType, name: name)]));
  },
);

/// Whether [f] can be opened now: kept on the device, or [online].
bool canOpenAttachment(WidgetRef ref, String vaultId, FileMeta f, {required bool online}) =>
    online || ref.read(attachmentStateProvider(vaultId)).value?.held[f.id] != null;

/// Opens [f]: the device's copy when kept, else its download link ([download]: as an
/// attachment). Throws when neither works (offline, the file is gone…).
Future<void> openAttachment(WidgetRef ref, String vaultId, FileMeta f, {bool download = false}) async {
  final local = ref.read(attachmentStateProvider(vaultId)).value?.held[f.id];
  if (local != null) return ref.read(openLocalFileProvider)(local, f.name, f.contentType);
  final url = await ref.read(apiProvider).fileUrl(vaultId, f.id, download: download);
  await ref.read(openUrlProvider)(url);
}
