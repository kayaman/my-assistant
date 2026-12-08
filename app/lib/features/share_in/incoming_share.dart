// Share into Notes (Android): text and images other apps send with ACTION_SEND /
// SEND_MULTIPLE (intent filters in android/app/src/main/AndroidManifest.xml), received
// through receive_sharing_intent. A share waits in [pendingShareProvider] until someone is
// signed in; the HomeScreen then opens the "Save to Notes" screen. Other platforms have no
// inbox (main.dart only creates one on Android).
import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:receive_sharing_intent/receive_sharing_intent.dart';

/// An image (or other file) shared into the app: a copy in the app's cache.
class SharedFile {
  const SharedFile({required this.path, this.mimeType});
  final String path;
  final String? mimeType;

  String get name => path.split(Platform.pathSeparator).last;
}

class IncomingShare {
  const IncomingShare({this.text = '', this.images = const []});
  final String text;
  final List<SharedFile> images;

  bool get isEmpty => text.trim().isEmpty && images.isEmpty;
}

/// The content of a shared text file at [path], or null when [path] is not a file (the
/// plugin puts EXTRA_TEXT and a text/* stream's cached copy in the same field).
Future<String?> readSharedTextFile(String path) async {
  if (!path.startsWith('/')) return null;
  final f = File(path);
  return await f.exists() ? f.readAsString() : null;
}

/// What the receive_sharing_intent plugin delivered, as an [IncomingShare]; null when
/// nothing usable came (videos and other files are not taken).
Future<IncomingShare?> shareFromMedia(
  List<SharedMediaFile> media, {
  Future<String?> Function(String path) readText = readSharedTextFile,
}) async {
  final texts = <String>[];
  final images = <SharedFile>[];
  Future<void> addText(String pathOrText) async {
    String? content;
    try {
      content = await readText(pathOrText);
    } catch (e) {
      debugPrint('could not read the shared text file: $e');
      return;
    }
    final t = (content ?? pathOrText).trim();
    if (t.isNotEmpty) texts.add(t);
  }

  for (final m in media) {
    switch (m.type) {
      case SharedMediaType.url:
        if (m.path.trim().isNotEmpty) texts.add(m.path.trim());
      case SharedMediaType.text:
        await addText(m.path);
      case SharedMediaType.file when (m.mimeType ?? '').startsWith('text/'):
        await addText(m.path);
      case SharedMediaType.image:
        images.add(SharedFile(path: m.path, mimeType: m.mimeType));
      case SharedMediaType.file || SharedMediaType.video:
        break;
    }
  }
  final share = IncomingShare(text: texts.join('\n\n'), images: images);
  return share.isEmpty ? null : share;
}

/// The platform side; null on platforms without share-in.
abstract interface class ShareInbox {
  /// The share that launched the app (cold start), if any.
  Future<IncomingShare?> initial();

  /// Shares received while the app runs.
  Stream<IncomingShare> get incoming;

  /// The pending intent was handled; don't deliver it again.
  Future<void> reset();
}

class ReceiveSharingIntentInbox implements ShareInbox {
  final _plugin = ReceiveSharingIntent.instance;

  @override
  Future<IncomingShare?> initial() async => shareFromMedia(await _plugin.getInitialMedia());

  @override
  Stream<IncomingShare> get incoming => _plugin
      .getMediaStream()
      .asyncMap(shareFromMedia)
      .where((s) => s != null)
      .cast<IncomingShare>();

  @override
  Future<void> reset() => _plugin.reset();
}

final shareInboxProvider = Provider<ShareInbox?>((ref) => null);

/// The share waiting to be saved (the latest wins).
final pendingShareProvider = NotifierProvider<PendingShare, IncomingShare?>(PendingShare.new);

class PendingShare extends Notifier<IncomingShare?> {
  @override
  IncomingShare? build() => null;

  void offer(IncomingShare share) => state = share;

  /// Hands the pending share over (once) and clears it.
  IncomingShare? take() {
    final s = state;
    state = null;
    if (s != null) unawaited(ref.read(shareInboxProvider)?.reset().catchError((Object _) {}));
    return s;
  }
}

/// Feeds [inbox] into [pendingShareProvider]: the cold-start share and every later one.
StreamSubscription<IncomingShare> listenForShares(ProviderContainer container, ShareInbox inbox) {
  unawaited(inbox.initial().then((s) {
    if (s != null) container.read(pendingShareProvider.notifier).offer(s);
  }).catchError((Object e) => debugPrint('share-in: $e')));
  return inbox.incoming.listen(
    (s) => container.read(pendingShareProvider.notifier).offer(s),
    onError: (Object e) => debugPrint('share-in: $e'),
  );
}
