// Share into Notes (Android): text and images other apps send with ACTION_SEND /
// SEND_MULTIPLE (intent filters in android/app/src/main/AndroidManifest.xml), received
// through receive_sharing_intent. A share waits in [pendingShareProvider] until someone is
// signed in; the HomeScreen then opens the "Save to Notes" screen. Other platforms have no
// inbox (main.dart only creates one on Android).
import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:receive_sharing_intent/receive_sharing_intent.dart';

/// An image (or other file) shared into the app: a copy in the app's cache, by its
/// canonical path (admitted by [SharedPathPolicy]).
class SharedFile {
  const SharedFile({required this.path, this.mimeType});
  final String path;
  final String? mimeType;

  String get name => path.split(Platform.pathSeparator).last;
}

class IncomingShare {
  const IncomingShare({this.text = '', this.images = const [], this.skipped = 0});
  final String text;
  final List<SharedFile> images;

  /// Shared files refused because they were not in the share cache (see [SharedPathPolicy]).
  final int skipped;

  bool get hasContent => text.trim().isNotEmpty || images.isNotEmpty;
  bool get isEmpty => !hasContent && skipped == 0;
}

/// Which local files a share may make the app read. receive_sharing_intent (1.9.0,
/// FileDirectory.getDataColumn) copies every content:// stream into the app's cache dir
/// (Context.getCacheDir(), path_provider's getTemporaryDirectory()); file:// URIs and some
/// document URIs come through as the raw path the sender chose, which could name the app's
/// own private files (the session and settings live in getApplicationSupportDirectory()).
/// So a shared file is read only when its canonical path (symlinks and `..` resolved) is
/// inside a [readable] dir and not inside a [private] one.
class SharedPathPolicy {
  SharedPathPolicy({required List<String> readable, required List<String> private})
      : _readable = readable.map(_canonicalDir).whereType<String>().toList(),
        _private = private.map(_canonicalDir).whereType<String>().toList();

  final List<String> _readable;
  final List<String> _private;

  static String? _canonicalDir(String dir) {
    try {
      return Directory(dir).resolveSymbolicLinksSync();
    } on FileSystemException {
      return null; // a dir that doesn't exist holds nothing to admit (or to protect)
    }
  }

  static bool _inside(String dir, String path) =>
      path.startsWith(dir.endsWith('/') ? dir : '$dir/');

  /// The canonical path of the file at [path] when a share may read it, else null.
  String? admit(String path) {
    if (!path.startsWith('/')) return null;
    final String canonical;
    try {
      canonical = File(path).resolveSymbolicLinksSync();
    } on FileSystemException {
      return null; // missing (or a dangling link)
    }
    if (FileSystemEntity.typeSync(canonical, followLinks: false) != FileSystemEntityType.file) return null;
    if (_private.any((d) => _inside(d, canonical))) return null;
    return _readable.any((d) => _inside(d, canonical)) ? canonical : null;
  }

  /// The share cache (and the system temp dir) readable; app support and documents private.
  static Future<SharedPathPolicy> forPlatform() async {
    final cache = await getTemporaryDirectory();
    final private = <String>[];
    for (final dir in [getApplicationSupportDirectory, getApplicationDocumentsDirectory]) {
      try {
        private.add((await dir()).path);
      } catch (_) {
        // not available on this platform: nothing there to protect
      }
    }
    return SharedPathPolicy(readable: [cache.path, Directory.systemTemp.path], private: private);
  }
}

/// The content of the shared text file at [path] (already admitted by the policy).
Future<String?> readSharedTextFile(String path) => File(path).readAsString();

/// What the receive_sharing_intent plugin delivered, as an [IncomingShare]; null when
/// nothing came (videos and other files are not taken). Files are read only when [policy]
/// admits them; refused ones are counted in [IncomingShare.skipped].
///
/// The plugin puts EXTRA_TEXT and a text/* stream's cached copy in the same `path` field
/// (type text), so such an item is read as a file only when it names an admitted file;
/// anything else, a private or arbitrary path included, stays literal text.
Future<IncomingShare?> shareFromMedia(
  List<SharedMediaFile> media, {
  required SharedPathPolicy policy,
  Future<String?> Function(String path) readText = readSharedTextFile,
}) async {
  final texts = <String>[];
  final images = <SharedFile>[];
  var skipped = 0;
  void addLiteral(String text) {
    final t = text.trim();
    if (t.isNotEmpty) texts.add(t);
  }

  Future<void> addFile(String canonical) async {
    try {
      addLiteral(await readText(canonical) ?? '');
    } catch (e) {
      debugPrint('could not read the shared text file: $e');
      skipped++;
    }
  }

  for (final m in media) {
    switch (m.type) {
      case SharedMediaType.url:
        addLiteral(m.path);
      case SharedMediaType.text:
        final file = policy.admit(m.path);
        if (file != null) {
          await addFile(file);
        } else {
          addLiteral(m.path);
        }
      case SharedMediaType.file when (m.mimeType ?? '').startsWith('text/'):
        final file = policy.admit(m.path);
        if (file != null) {
          await addFile(file);
        } else {
          skipped++;
        }
      case SharedMediaType.image:
        final file = policy.admit(m.path);
        if (file != null) {
          images.add(SharedFile(path: file, mimeType: m.mimeType));
        } else {
          skipped++;
        }
      case SharedMediaType.file || SharedMediaType.video:
        break;
    }
  }
  final share = IncomingShare(text: texts.join('\n\n'), images: images, skipped: skipped);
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
  late final Future<SharedPathPolicy> _policy = SharedPathPolicy.forPlatform();

  Future<IncomingShare?> _convert(List<SharedMediaFile> media) async =>
      shareFromMedia(media, policy: await _policy);

  @override
  Future<IncomingShare?> initial() async => _convert(await _plugin.getInitialMedia());

  @override
  Stream<IncomingShare> get incoming => _plugin
      .getMediaStream()
      .asyncMap(_convert)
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
