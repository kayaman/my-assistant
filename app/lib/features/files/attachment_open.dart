// Opening an attachment (M5, M11b local first): the copy kept on the device when there is
// one, else the short-lived download link, else (offline) nothing.
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/models.dart';
import '../../providers.dart';
import '../download/download.dart' show sanitizeFileName;
import '../download/file_saver.dart' show fetchBytesProvider;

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

/// Hands an attachment to the OS share sheet under its real name: the device's copy at
/// [path], or downloaded [bytes]. Overridden in tests.
final shareAttachmentProvider = Provider<
    Future<void> Function({String? path, Uint8List? bytes, required String name, required String contentType})>(
  (ref) => ({path, bytes, required name, required contentType}) async {
    final dir = await Directory('${(await getTemporaryDirectory()).path}${Platform.pathSeparator}attachments')
        .create(recursive: true);
    final target = '${dir.path}${Platform.pathSeparator}${sanitizeFileName(name, fallback: 'file')}';
    final copy = path != null ? await File(path).copy(target) : await File(target).writeAsBytes(bytes!, flush: true);
    await SharePlus.instance.share(ShareParams(files: [XFile(copy.path, mimeType: contentType, name: name)]));
  },
);

/// Shares [f] (web "Share…"): the device's copy when kept, else its bytes from the server.
Future<void> shareAttachment(WidgetRef ref, String vaultId, FileMeta f) async {
  final share = ref.read(shareAttachmentProvider);
  final local = ref.read(attachmentStateProvider(vaultId)).value?.held[f.id];
  if (local != null) return share(path: local, name: f.name, contentType: f.contentType);
  final url = await ref.read(apiProvider).fileUrl(vaultId, f.id);
  final bytes = await ref.read(fetchBytesProvider)(url);
  await share(bytes: bytes, name: f.name, contentType: f.contentType);
}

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
