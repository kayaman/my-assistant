// Where the session lives between launches.
//
// flutter_secure_storage would be the natural choice, but its Linux plugin needs
// libsecret at build time, which this project's dev machine lacks; so every platform uses
// a JSON file in the app support directory, readable only by the user (mode 0600). On
// Android/iOS that directory is inside the app sandbox.
import 'dart:convert';
import 'dart:io';

import 'tokens.dart';

abstract interface class TokenStore {
  Future<Tokens?> read();
  Future<void> write(Tokens tokens);
  Future<void> clear();
}

class FileTokenStore implements TokenStore {
  FileTokenStore(this._dir);

  /// Usually path_provider's getApplicationSupportDirectory.
  final Future<Directory> Function() _dir;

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

  @override
  Future<void> write(Tokens tokens) async {
    final f = await _file();
    await f.parent.create(recursive: true);
    if (!await f.exists()) {
      // Create empty and restrict before any secret is written to it. Mobile sandboxes
      // are already per-app (and iOS cannot spawn processes); Windows relies on the
      // per-user profile ACL.
      await f.create();
      if (Platform.isLinux || Platform.isMacOS) {
        final r = await Process.run('chmod', ['600', f.path]);
        if (r.exitCode != 0) throw FileSystemException('chmod 600 failed: ${r.stderr}', f.path);
      }
    }
    await f.writeAsString(jsonEncode(tokens.toJson()), flush: true);
  }

  @override
  Future<void> clear() async {
    final f = await _file();
    if (await f.exists()) await f.delete();
  }
}
