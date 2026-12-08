import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // flutter_appauth's RedirectUriReceiverActivity uses the app's default task affinity.
  // Flutter's template gives MainActivity taskAffinity="", which puts the notes://callback
  // redirect in a separate task: the auth result never reaches the waiting flow and AppAuth
  // reports "User cancelled flow".
  test('MainActivity keeps the default task affinity (AppAuth redirect)', () {
    final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
    expect(manifest, isNot(contains('android:taskAffinity=""')));
  });
}
