// Platform side effects of the note menu, behind providers so tests can observe them.
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

/// Opens the OS share sheet with [text].
typedef ShareText = Future<void> Function(String text, {String? subject});

final shareTextProvider = Provider<ShareText>((ref) => (text, {subject}) async {
      await SharePlus.instance.share(ShareParams(text: text, subject: subject, title: subject));
    });

/// Puts [text] on the clipboard.
final copyTextProvider = Provider<Future<void> Function(String text)>(
  (ref) => (text) => Clipboard.setData(ClipboardData(text: text)),
);
