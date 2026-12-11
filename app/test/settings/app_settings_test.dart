import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/app.dart';
import 'package:notes_app/settings/app_settings.dart';
import 'package:notes_app/theme/app_theme.dart';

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
        pen: 'Pink',
        textSize: TextSize.large,
        recent: {
          'v1': ['a', 'b'],
        },
        lastShareVault: 'v1',
      ));
      final s = await store.read();
      expect(s.themeMode, ThemeMode.dark);
      expect(s.pen, 'Pink');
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
      expect((await FileSettingsStore(() async => dir).read()).pen, 'Orange');
      await f.writeAsString(jsonEncode({'themeMode': 'neon', 'pen': 'Mauve', 'textSize': 'large', 'recent': 3}));
      final s = await FileSettingsStore(() async => dir).read();
      expect(s.themeMode, ThemeMode.system);
      expect(s.pen, 'Orange');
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
      final store = MemorySettingsStore(const AppSettings(pen: 'Green'));
      final c = container(store);
      addTearDown(c.dispose);
      expect(c.read(settingsProvider).pen, 'Green');
      c.read(settingsProvider.notifier).setThemeMode(ThemeMode.dark);
      c.read(settingsProvider.notifier).setTextSize(TextSize.small);
      await Future<void>.delayed(Duration.zero);
      expect(store.value.themeMode, ThemeMode.dark);
      expect(store.value.textSize, TextSize.small);
      expect(store.value.pen, 'Green');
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
      pen: 'Pink',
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
        expect(s.pen, 'Pink');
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
      expect(s.pen, AppSettings.defaults.pen);
    });

    test('an unknown pen falls back to the default (Orange)', () {
      expect(const AppSettings(pen: 'Nope').penColor, const Color(0xFFFF9A2E));
      expect(AppSettings.defaults.penColor, const Color(0xFFFF9A2E));
    });

    test('the folder panel preference round-trips and defaults to open', () {
      expect(AppSettings.defaults.foldersOpen, isTrue);
      expect(AppSettings.fromJson(const AppSettings(foldersOpen: false).toJson()).foldersOpen, isFalse);
      expect(AppSettings.fromJson({'foldersOpen': 'x'}).foldersOpen, isTrue);
    });

    test('the pens: same names, order and colours as the web; Orange is the default', () {
      expect([for (final p in pens) (p.name, p.color)], [
        ('Orange', const Color(0xFFFF9A2E)),
        ('Yellow', const Color(0xFFFFEE33)),
        ('Pink', const Color(0xFFFF9EC4)),
        ('Green', const Color(0xFF86E29B)),
      ]);
      expect(AppSettings.defaults.pen, 'Orange');
      final json = const AppSettings(pen: 'Yellow').toJson();
      expect(json['pen'], 'Yellow');
      expect(json.containsKey('accent'), isFalse);
      expect(AppSettings.fromJson(json).pen, 'Yellow');
    });

    test('a stored pen wins over an old accent, which is not consulted', () {
      expect(AppSettings.fromJson({'pen': 'Green', 'accent': 'Rose'}).pen, 'Green');
    });
  });

  // TODO(Marco): these depend on penFromLegacyAccent, which is yours to write
  // (lib/settings/app_settings.dart, the same mapping as web/src/theme.ts). They fail until it is.
  group('settings from before the highlighter (penFromLegacyAccent)', () {
    test('gives a pen for every old accent and for junk', () {
      for (final name in [...legacyAccents, 'Mauve', '']) {
        expect(pens.map((p) => p.name), contains(penFromLegacyAccent(name)));
      }
    });

    test('is what fromJson uses when only an accent is stored, keeping mode and size', () {
      final s = AppSettings.fromJson({'themeMode': 'dark', 'accent': 'Amber', 'textSize': 'large'});
      expect(s.pen, penFromLegacyAccent('Amber'));
      expect(s.themeMode, ThemeMode.dark);
      expect(s.textSize, TextSize.large);
    });

    // TODO(Marco): one row per old accent, with the pen you chose for it.
    test('maps each old accent to the pen you chose', () {}, skip: 'TODO(Marco): fill in the expected mapping');
  });

  group('NotesApp', () {
    testWidgets('follows the theme mode, pen and text size settings', (tester) async {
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
        ..setPen('Pink')
        ..setTextSize(TextSize.large);
      await tester.pump();
      expect(app().themeMode, ThemeMode.dark);
      expect(app().darkTheme!.colorScheme.primary, isNot(app().theme!.colorScheme.primary));
      // The ink is fixed; the pen is the highlighter in both schemes.
      expect(app().theme!.colorScheme.primary, const Color(0xFF1A2DB8));
      for (final theme in [app().theme!, app().darkTheme!]) {
        expect(theme.extension<NotesTokens>()!.hl, const Color(0xFFFF9EC4));
      }
      final scaler = MediaQuery.of(tester.element(find.text('home'))).textScaler;
      expect(scaler.scale(10), closeTo(11.5, 0.01));
    });
  });
}
