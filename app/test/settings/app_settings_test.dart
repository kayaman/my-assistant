import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/app.dart';
import 'package:notes_app/settings/app_settings.dart';

void main() {
  group('FileSettingsStore', () {
    late Directory dir;
    setUp(() async => dir = await Directory.systemTemp.createTemp('settings_test'));
    tearDown(() async => dir.delete(recursive: true));

    test('defaults without a file; round-trips; 0600 on Linux', () async {
      final store = FileSettingsStore(() async => dir);
      expect((await store.read()).themeMode, ThemeMode.system);
      await store.write(const AppSettings(
        themeMode: ThemeMode.dark,
        accent: 'Rose',
        textSize: TextSize.large,
        recent: {
          'v1': ['a', 'b'],
        },
        lastShareVault: 'v1',
      ));
      final s = await store.read();
      expect(s.themeMode, ThemeMode.dark);
      expect(s.accent, 'Rose');
      expect(s.textSize, TextSize.large);
      expect(s.recentIn('v1'), ['a', 'b']);
      expect(s.lastShareVault, 'v1');
      final f = File('${dir.path}/settings.json');
      if (Platform.isLinux) expect(f.statSync().mode & 0x1ff, 0x180); // 0600
      expect(File('${f.path}.tmp').existsSync(), isFalse);
    });

    test('clear deletes the file, after any pending write', () async {
      final store = FileSettingsStore(() async => dir);
      unawaited(store.write(const AppSettings(lastShareVault: 'v1')));
      await store.clear();
      expect(File('${dir.path}/settings.json').existsSync(), isFalse);
      expect(File('${dir.path}/settings.json.tmp').existsSync(), isFalse);
      expect((await store.read()).lastShareVault, isNull);
      await store.clear(); // no file: fine
    });

    test('concurrent writes are serialized; the last one wins', () async {
      final store = FileSettingsStore(() async => dir);
      await Future.wait([
        for (final m in [ThemeMode.light, ThemeMode.dark, ThemeMode.system, ThemeMode.light])
          store.write(AppSettings(themeMode: m)),
      ]);
      expect((await store.read()).themeMode, ThemeMode.light);
    });

    test('a corrupt or odd file reads as defaults / per-field defaults', () async {
      final f = File('${dir.path}/settings.json');
      await f.writeAsString('{nope');
      expect((await FileSettingsStore(() async => dir).read()).accent, 'Cobalt');
      await f.writeAsString(jsonEncode({'themeMode': 'neon', 'accent': 'Mauve', 'textSize': 'large', 'recent': 3}));
      final s = await FileSettingsStore(() async => dir).read();
      expect(s.themeMode, ThemeMode.system);
      expect(s.accent, 'Cobalt');
      expect(s.textSize, TextSize.large);
      expect(s.recent, isEmpty);
    });
  });

  group('SettingsController', () {
    ProviderContainer container(MemorySettingsStore store) => ProviderContainer(overrides: [
          settingsStoreProvider.overrideWithValue(store),
          initialSettingsProvider.overrideWithValue(store.value),
        ]);

    test('starts from the initial settings and persists every change', () async {
      final store = MemorySettingsStore(const AppSettings(accent: 'Green'));
      final c = container(store);
      addTearDown(c.dispose);
      expect(c.read(settingsProvider).accent, 'Green');
      c.read(settingsProvider.notifier).setThemeMode(ThemeMode.dark);
      c.read(settingsProvider.notifier).setTextSize(TextSize.small);
      await Future<void>.delayed(Duration.zero);
      expect(store.value.themeMode, ThemeMode.dark);
      expect(store.value.textSize, TextSize.small);
      expect(store.value.accent, 'Green');
    });

    test('recent: most recent first, no duplicates, capped at 15, per vault', () async {
      final store = MemorySettingsStore();
      final c = container(store);
      addTearDown(c.dispose);
      final n = c.read(settingsProvider.notifier);
      for (var i = 0; i < 20; i++) {
        n.recordRecent('v1', 'n$i');
      }
      n.recordRecent('v1', 'n10');
      n.recordRecent('v2', 'x');
      final s = c.read(settingsProvider);
      expect(s.recentIn('v1').first, 'n10');
      expect(s.recentIn('v1'), hasLength(maxRecent));
      expect(s.recentIn('v1').where((id) => id == 'n10'), hasLength(1));
      expect(s.recentIn('v2'), ['x']);
      n.forgetRecent('v1', 'n10');
      expect(c.read(settingsProvider).recentIn('v1'), isNot(contains('n10')));
    });

    const used = AppSettings(
      themeMode: ThemeMode.dark,
      accent: 'Rose',
      textSize: TextSize.large,
      recent: {
        'v1': ['a'],
      },
      lastShareVault: 'v1',
    );

    test('sign-out forgets recents and the share vault, keeps the look', () async {
      final store = MemorySettingsStore(used);
      final c = container(store);
      addTearDown(c.dispose);
      await c.read(settingsProvider.notifier).signedOut(accountDeleted: false);
      for (final s in [c.read(settingsProvider), store.value]) {
        expect(s.recent, isEmpty);
        expect(s.lastShareVault, isNull);
        expect(s.themeMode, ThemeMode.dark);
        expect(s.accent, 'Rose');
        expect(s.textSize, TextSize.large);
      }
      expect(store.cleared, 0);
    });

    test('account deletion removes the settings entirely', () async {
      final store = MemorySettingsStore(used);
      final c = container(store);
      addTearDown(c.dispose);
      await c.read(settingsProvider.notifier).signedOut(accountDeleted: true);
      expect(store.cleared, 1);
      final s = c.read(settingsProvider);
      expect(s.recent, isEmpty);
      expect(s.lastShareVault, isNull);
      expect(s.themeMode, ThemeMode.system);
      expect(s.accent, AppSettings.defaults.accent);
    });

    test('unknown accent falls back to the default color', () {
      expect(const AppSettings(accent: 'Nope').accentColor, const Color(0xFF2545D3));
      expect(AppSettings.defaults.accentColor, const Color(0xFF2545D3));
    });

    test('the folder panel preference round-trips and defaults to open', () {
      expect(AppSettings.defaults.foldersOpen, isTrue);
      expect(AppSettings.fromJson(const AppSettings(foldersOpen: false).toJson()).foldersOpen, isFalse);
      expect(AppSettings.fromJson({'foldersOpen': 'x'}).foldersOpen, isTrue);
    });

    test('Cobalt comes first and is the default; stored older presets still resolve', () {
      expect(accentPresets.first.name, 'Cobalt');
      expect(AppSettings.defaults.accent, 'Cobalt');
      expect(AppSettings.fromJson({'accent': 'Teal'}).accent, 'Teal');
      expect(AppSettings.fromJson({'accent': 'Teal'}).accentColor, const Color(0xFF1F5D77));
      expect(AppSettings.defaults.accentPreset.dark, const Color(0xFF8FA5FF));
    });
  });

  group('NotesApp', () {
    testWidgets('follows the theme mode, accent and text size settings', (tester) async {
      final store = MemorySettingsStore();
      await tester.pumpWidget(ProviderScope(
        overrides: [settingsStoreProvider.overrideWithValue(store)],
        child: const NotesApp(home: Text('home')),
      ));
      MaterialApp app() => tester.widget<MaterialApp>(find.byType(MaterialApp));
      expect(app().themeMode, ThemeMode.system);
      final container = ProviderScope.containerOf(tester.element(find.text('home')));
      container.read(settingsProvider.notifier)
        ..setThemeMode(ThemeMode.dark)
        ..setAccent('Rose')
        ..setTextSize(TextSize.large);
      await tester.pump();
      expect(app().themeMode, ThemeMode.dark);
      expect(app().darkTheme!.colorScheme.primary, isNot(app().theme!.colorScheme.primary));
      // Light mode uses the exact accent preset as its primary colour.
      expect(app().theme!.colorScheme.primary, const Color(0xFFBE185D));
      final scaler = MediaQuery.of(tester.element(find.text('home'))).textScaler;
      expect(scaler.scale(10), closeTo(11.5, 0.01));
    });
  });
}
