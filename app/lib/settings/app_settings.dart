// Device-local app settings: theme mode, highlighter pen, text size, recently opened notes per vault
// and the vault last used for "Save to Notes". Kept in a JSON file next to the session file
// (lib/auth/token_store.dart pattern: atomic replace, mode 0600 on Linux/macOS).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// A highlighter pen: the fill behind the blanks you fill in and the row you are on, with
/// `hlInk` (#0B1446) on it. The ink itself is fixed.
class Pen {
  const Pen(this.name, this.color);
  final String name;
  final Color color;
}

/// Same names, order and colours as the web app (`PENS` in web/src/theme.ts); the first is the
/// default.
const pens = [
  Pen('Orange', Color(0xFFFF9A2E)),
  Pen('Yellow', Color(0xFFFFEE33)),
  Pen('Pink', Color(0xFFFF9EC4)),
  Pen('Green', Color(0xFF86E29B)),
];

/// The old "Accent" presets' names (before the highlighter); a stored `accent` is one of them.
const legacyAccents = ['Cobalt', 'Teal', 'Blue', 'Green', 'Purple', 'Rose', 'Amber'];

/// The first pen for someone whose settings file predates the highlighter: it has an `accent`
/// (one of [legacyAccents], or junk) and no `pen`. [AppSettings.fromJson] calls this only when
/// `pen` is missing or unknown, so a pen chosen later always wins. Must return the name of one
/// of [pens] for any input, junk included. The Dart port of `penFromLegacyAccent` in
/// web/src/theme.ts (which takes the web's lower-case ids): the two must map alike.
String penFromLegacyAccent(String name) {
  // TODO(Marco): decide how the old accents map to pens (Amber to Orange, Rose to Pink, Green to
  // Green? everyone on Orange?) and write it here, the same as on the web.
  // This throw is a placeholder so the rest compiles; reading the file falls back to defaults.
  throw UnimplementedError('TODO(Marco): penFromLegacyAccent("$name") is not written yet');
}

enum TextSize {
  small('S', 0.9),
  medium('M', 1.0),
  large('L', 1.15);

  const TextSize(this.label, this.factor);
  final String label;
  final double factor;
}

/// Recent notes kept per vault.
const maxRecent = 15;

class AppSettings {
  const AppSettings({
    this.themeMode = ThemeMode.system,
    this.pen = 'Orange',
    this.textSize = TextSize.medium,
    this.recent = const {},
    this.lastShareVault,
    this.foldersOpen = true,
  });

  static const defaults = AppSettings();

  final ThemeMode themeMode;

  /// A [pens] name; unknown names fall back to the first pen.
  final String pen;
  final TextSize textSize;

  /// vaultId -> note ids, most recent first, at most [maxRecent].
  final Map<String, List<String>> recent;

  /// The vault "Save to Notes" offers first.
  final String? lastShareVault;

  /// M13: the folder panel beside the columns is shown (wide screens; a device preference).
  final bool foldersOpen;

  Pen get penPreset => pens.firstWhere((p) => p.name == pen, orElse: () => pens.first);

  Color get penColor => penPreset.color;

  List<String> recentIn(String vaultId) => recent[vaultId] ?? const [];

  AppSettings copyWith({
    ThemeMode? themeMode,
    String? pen,
    TextSize? textSize,
    Map<String, List<String>>? recent,
    String? lastShareVault,
    bool? foldersOpen,
  }) =>
      AppSettings(
        themeMode: themeMode ?? this.themeMode,
        pen: pen ?? this.pen,
        textSize: textSize ?? this.textSize,
        recent: recent ?? this.recent,
        lastShareVault: lastShareVault ?? this.lastShareVault,
        foldersOpen: foldersOpen ?? this.foldersOpen,
      );

  Map<String, dynamic> toJson() => {
        'themeMode': themeMode.name,
        'pen': pen,
        'textSize': textSize.name,
        'recent': recent,
        'lastShareVault': ?lastShareVault,
        'foldersOpen': foldersOpen,
      };

  /// Lenient: unknown or malformed fields take their defaults.
  factory AppSettings.fromJson(Map<String, dynamic> j) {
    T pick<T extends Enum>(List<T> values, Object? name, T fallback) =>
        values.firstWhere((v) => v.name == name, orElse: () => fallback);
    final recent = <String, List<String>>{};
    final raw = j['recent'];
    if (raw is Map) {
      raw.forEach((k, v) {
        if (k is String && v is List) recent[k] = [for (final id in v.whereType<String>().take(maxRecent)) id];
      });
    }
    final pen = j['pen'];
    final accent = j['accent'];
    return AppSettings(
      themeMode: pick(ThemeMode.values, j['themeMode'], ThemeMode.system),
      pen: pen is String && pens.any((p) => p.name == pen)
          ? pen
          : accent is String
              ? penFromLegacyAccent(accent)
              : pens.first.name,
      textSize: pick(TextSize.values, j['textSize'], TextSize.medium),
      recent: recent,
      lastShareVault: j['lastShareVault'] is String ? j['lastShareVault'] as String : null,
      foldersOpen: j['foldersOpen'] is bool ? j['foldersOpen'] as bool : true,
    );
  }
}

abstract interface class SettingsStore {
  /// Defaults when there is no file or it can't be read.
  Future<AppSettings> read();
  Future<void> write(AppSettings settings);

  /// Forget everything (the file is deleted); reads give defaults again.
  Future<void> clear();
}

class MemorySettingsStore implements SettingsStore {
  MemorySettingsStore([this.value = AppSettings.defaults]);
  AppSettings value;
  int writes = 0;
  int cleared = 0;

  @override
  Future<AppSettings> read() async => value;

  @override
  Future<void> write(AppSettings settings) async {
    writes++;
    value = settings;
  }

  @override
  Future<void> clear() async {
    cleared++;
    value = AppSettings.defaults;
  }
}

class FileSettingsStore implements SettingsStore {
  FileSettingsStore(this._dir);

  /// Usually path_provider's getApplicationSupportDirectory.
  final Future<Directory> Function() _dir;
  static const fileName = 'settings.json';

  /// Writes run one at a time (they share the temp file).
  Future<void> _queue = Future.value();

  Future<File> _file() async => File('${(await _dir()).path}${Platform.pathSeparator}$fileName');

  @override
  Future<AppSettings> read() async {
    try {
      final f = await _file();
      if (!await f.exists()) return AppSettings.defaults;
      return AppSettings.fromJson(jsonDecode(await f.readAsString()) as Map<String, dynamic>);
    } catch (_) {
      return AppSettings.defaults;
    }
  }

  @override
  Future<void> write(AppSettings settings) {
    final next = _queue.then((_) => _write(settings));
    _queue = next.catchError((Object _) {});
    return next;
  }

  @override
  Future<void> clear() {
    final next = _queue.then((_) async {
      final f = await _file();
      for (final x in [f, File('${f.path}.tmp')]) {
        if (await x.exists()) await x.delete();
      }
    });
    _queue = next.catchError((Object _) {});
    return next;
  }

  /// Atomic: a fresh 0600 temp file replaces the settings file by rename.
  Future<void> _write(AppSettings settings) async {
    final f = await _file();
    await f.parent.create(recursive: true);
    final tmp = File('${f.path}.tmp');
    if (await tmp.exists()) await tmp.delete();
    await tmp.create(exclusive: true);
    try {
      if (Platform.isLinux || Platform.isMacOS) {
        final r = await Process.run('chmod', ['600', tmp.path]);
        if (r.exitCode != 0) throw FileSystemException('chmod 600 failed: ${r.stderr}', tmp.path);
      }
      await tmp.writeAsString(jsonEncode(settings.toJson()), flush: true);
      await tmp.rename(f.path);
    } catch (_) {
      if (await tmp.exists()) await tmp.delete();
      rethrow;
    }
  }
}

/// main.dart overrides both with the file store and what it read before runApp.
final settingsStoreProvider = Provider<SettingsStore>((ref) => MemorySettingsStore());
final initialSettingsProvider = Provider<AppSettings>((ref) => AppSettings.defaults);

final settingsProvider = NotifierProvider<SettingsController, AppSettings>(SettingsController.new);

class SettingsController extends Notifier<AppSettings> {
  @override
  AppSettings build() => ref.read(initialSettingsProvider);

  void _set(AppSettings next) {
    state = next;
    // Best effort: a failed write keeps the in-memory value for this run.
    unawaited(ref.read(settingsStoreProvider).write(next).catchError((Object e) {
      debugPrint('could not save settings: $e');
    }));
  }

  void setThemeMode(ThemeMode mode) => _set(state.copyWith(themeMode: mode));
  void setPen(String name) => _set(state.copyWith(pen: name));
  void setTextSize(TextSize size) => _set(state.copyWith(textSize: size));
  void setFoldersOpen(bool open) {
    if (state.foldersOpen != open) _set(state.copyWith(foldersOpen: open));
  }
  void setLastShareVault(String vaultId) {
    if (state.lastShareVault != vaultId) _set(state.copyWith(lastShareVault: vaultId));
  }

  /// The user signed out. The look (theme, pen, text size) belongs to the device and
  /// stays; recents and the share vault belong to the account and go. A deleted account
  /// leaves nothing behind: the settings file is removed and everything is back to defaults.
  Future<void> signedOut({required bool accountDeleted}) async {
    final store = ref.read(settingsStoreProvider);
    if (accountDeleted) {
      state = AppSettings.defaults;
      try {
        await store.clear();
      } catch (e) {
        debugPrint('could not delete settings: $e');
      }
      return;
    }
    if (state.recent.isEmpty && state.lastShareVault == null) return;
    state = AppSettings(
      themeMode: state.themeMode,
      pen: state.pen,
      textSize: state.textSize,
      foldersOpen: state.foldersOpen,
    );
    try {
      await store.write(state);
    } catch (e) {
      debugPrint('could not save settings: $e');
    }
  }

  /// [noteId] was opened in [vaultId]: move it to the front of that vault's recent list.
  void recordRecent(String vaultId, String noteId) {
    final old = state.recentIn(vaultId);
    if (old.isNotEmpty && old.first == noteId) return;
    final list = [noteId, ...old.where((id) => id != noteId)].take(maxRecent).toList();
    _set(state.copyWith(recent: {...state.recent, vaultId: list}));
  }

  void forgetRecent(String vaultId, String noteId) {
    final old = state.recentIn(vaultId);
    if (!old.contains(noteId)) return;
    _set(state.copyWith(recent: {...state.recent, vaultId: old.where((id) => id != noteId).toList()}));
  }
}
