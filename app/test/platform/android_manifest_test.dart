import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();

  // flutter_appauth's RedirectUriReceiverActivity uses the app's default task affinity.
  // Flutter's template gives MainActivity taskAffinity="", which puts the notes://callback
  // redirect in a separate task: the auth result never reaches the waiting flow and AppAuth
  // reports "User cancelled flow".
  test('MainActivity keeps the default task affinity (AppAuth redirect)', () {
    expect(manifest, isNot(contains('android:taskAffinity=""')));
  });

  test('MainActivity stays singleTop, so a share while running reaches the same activity', () {
    expect(manifest, contains('android:launchMode="singleTop"'));
  });

  // Share into Notes: text and images, one or several (receive_sharing_intent).
  test('MainActivity receives SEND and SEND_MULTIPLE for text/* and image/*', () {
    final filters = RegExp(r'<intent-filter>(.*?)</intent-filter>', dotAll: true)
        .allMatches(manifest)
        .map((m) => m.group(1)!.replaceAll(RegExp(r'\s+'), ' '))
        .toList();
    bool has(String action, String mime) => filters.any((f) =>
        f.contains('android.intent.action.$action"') &&
        f.contains('android.intent.category.DEFAULT') &&
        f.contains('android:mimeType="$mime"'));
    for (final action in ['SEND', 'SEND_MULTIPLE']) {
      for (final mime in ['text/*', 'image/*']) {
        expect(has(action, mime), isTrue, reason: '$action $mime');
      }
    }
  });
}
