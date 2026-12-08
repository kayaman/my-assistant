// Where the session lives between launches.
//
// flutter_secure_storage would be the natural choice, but its Linux plugin needs
// libsecret at build time, which this project's dev machine lacks; so every platform uses
// a JSON file in the app support directory, readable only by the user (mode 0600). On
// Android/iOS that directory is inside the app sandbox.
//
// The refresh token must not leave the device in a backup:
// - Android: AndroidManifest.xml disables backup (allowBackup, fullBackupContent,
//   dataExtractionRules -> res/xml/data_extraction_rules.xml).
// - iOS: after every write the file is flagged isExcludedFromBackup through
//   [FileTokenStore.backupChannel], handled in ios/Runner/AppDelegate.swift.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'tokens.dart';

abstract interface class TokenStore {
  Future<Tokens?> read();
  Future<void> write(Tokens tokens);
  Future<void> clear();
}

class FileTokenStore implements TokenStore {
  /// [excludeFromBackup] defaults to true on iOS, the only platform with a handler.
  FileTokenStore(this._dir, {bool? excludeFromBackup}) : _excludeFromBackup = excludeFromBackup ?? Platform.isIOS;

  /// Native side: AppDelegate.swift, method `excludeFromBackup` with `{path}`.
  static const backupChannel = MethodChannel('notes_app/backup');

  /// Usually path_provider's getApplicationSupportDirectory.
  final Future<Directory> Function() _dir;
  final bool _excludeFromBackup;

  static const fileName = 'session.json';

  Future<File> _file() async => File('${(await _dir()).path}${Platform.pathSeparator}$fileName');

  @override
  Future<Tokens?> read() async {
    final f = await _file();
    if (!await f.exists()) return null;
    try {
      return Tokens.fromJson(jsonDecode(await f.readAsString()) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  /// Atomic: the tokens go to a fresh temp file, restricted to 0600 before any secret is
  /// written, which then replaces the session file by rename. A crash mid-write leaves the
  /// previous session intact, and the mode is enforced on every write.
  @override
  Future<void> write(Tokens tokens) async {
    final f = await _file();
    await f.parent.create(recursive: true);
    final tmp = File('${f.path}.tmp');
    // A leftover from a crash may have any mode: never reuse it.
    if (await tmp.exists()) await tmp.delete();
    await tmp.create(exclusive: true);
    try {
      // Mobile sandboxes are already per-app (and iOS cannot spawn processes); Windows
      // relies on the per-user profile ACL.
      if (Platform.isLinux || Platform.isMacOS) {
        final r = await Process.run('chmod', ['600', tmp.path]);
        if (r.exitCode != 0) throw FileSystemException('chmod 600 failed: ${r.stderr}', tmp.path);
      }
      await tmp.writeAsString(jsonEncode(tokens.toJson()), flush: true);
      await tmp.rename(f.path);
    } catch (_) {
      if (await tmp.exists()) await tmp.delete();
      rethrow;
    }
    if (_excludeFromBackup) await _exclude(f);
  }

  /// Best effort: a missing handler (tests, other embedders) or a native failure must
  /// not break sign-in.
  Future<void> _exclude(File f) async {
    try {
      await backupChannel.invokeMethod<void>('excludeFromBackup', {'path': f.path});
    } on MissingPluginException {
      // no native side on this platform
    } on PlatformException catch (e) {
      debugPrint('could not exclude ${f.path} from backup: ${e.message}');
    }
  }

  @override
  Future<void> clear() async {
    final f = await _file();
    if (await f.exists()) await f.delete();
  }
}
