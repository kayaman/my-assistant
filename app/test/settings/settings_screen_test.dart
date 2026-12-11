import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/notetext.dart';
import 'package:notes_app/offline/sync_engine.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/settings/app_settings.dart';
import 'package:notes_app/settings/settings_screen.dart';

import '../features/helpers.dart';

class _FakeSettings extends Fake implements VaultSettings {}

void main() {
  late MockApi api;
  late MemorySettingsStore store;

  setUpAll(() {
    registerFallbacks();
    registerFallbackValue(_FakeSettings());
  });
  setUp(() {
    api = MockApi();
    store = MemorySettingsStore();
  });

  Future<ProviderContainer> pump(WidgetTester tester, VaultSummary? vault) async {
    tester.view.physicalSize = const Size(900, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await pumpScreen(tester, api, SettingsScreen(vault: vault), overrides: [
      settingsStoreProvider.overrideWithValue(store),
    ]);
    await tester.pumpAndSettle();
    return ProviderScope.containerOf(tester.element(find.byType(SettingsScreen)));
  }

  testWidgets('theme, highlighter and text size update the app settings and persist', (tester) async {
    final c = await pump(tester, null);
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();
    expect(find.text('Highlighter'), findsOneWidget);
    await tester.tap(find.byKey(const Key('pen-Pink')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('L'));
    await tester.pumpAndSettle();
    final s = c.read(settingsProvider);
    expect(s.themeMode, ThemeMode.dark);
    expect(s.pen, 'Pink');
    expect(s.textSize, TextSize.large);
    expect(store.value.pen, 'Pink');
    expect(find.text('Library settings'), findsNothing);
  });

  testWidgets('offline, the vault settings can’t be saved; the device look still can', (tester) async {
    tester.view.physicalSize = const Size(900, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await pumpScreen(tester, api, const SettingsScreen(vault: ownerVault), overrides: [
      settingsStoreProvider.overrideWithValue(store),
      syncStatusProvider('v1').overrideWith((ref) => Stream.value(const SyncStatus(online: false))),
    ]);
    await tester.pumpAndSettle();
    final save = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Save library settings'));
    expect(save.onPressed, isNull);
    expect(find.textContaining('available when online'), findsOneWidget);
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();
    expect(store.value.themeMode, ThemeMode.dark);
  });

  testWidgets('only the owner sees the vault section', (tester) async {
    await pump(tester, editorVault);
    expect(find.text('Library settings'), findsNothing);
    await pump(tester, viewerVault);
    expect(find.text('Library settings'), findsNothing);
  });

  testWidgets('owner edits daily settings with a live preview and saves via PATCH', (tester) async {
    VaultSettings? sent;
    when(() => api.updateVaultSettings('v1', any())).thenAnswer((inv) async {
      sent = inv.positionalArguments[1] as VaultSettings;
      return ownerVault.copyWith(settings: sent);
    });
    final c = await pump(tester, ownerVault);
    expect(find.text('Library settings'), findsOneWidget);
    final today = dailyNotePath(VaultSettings.defaults, DateTime.now());
    expect(find.textContaining(today), findsOneWidget);

    await tester.enterText(find.byKey(const Key('daily-folder')), 'Days');
    await tester.enterText(find.byKey(const Key('daily-format')), 'YYYY/MM-DD');
    await tester.pump();
    final preview = dailyNotePath(
      const VaultSettings(dailyFolder: 'Days', dailyFormat: 'YYYY/MM-DD', templatesFolder: 'Templates'),
      DateTime.now(),
    );
    expect(find.textContaining(preview), findsOneWidget);
    await tester.enterText(find.byKey(const Key('daily-template')), 'Templates/Daily');
    await tester.enterText(find.byKey(const Key('templates-folder')), 'Tpl');
    await tester.tap(find.text('Save library settings'));
    await tester.pumpAndSettle();

    expect(sent!.dailyFolder, 'Days');
    expect(sent!.dailyFormat, 'YYYY/MM-DD');
    expect(sent!.dailyTemplate, 'Templates/Daily.md');
    expect(sent!.templatesFolder, 'Tpl');
    expect(c.read(vaultSettingsOverrideProvider('v1'))!.dailyFolder, 'Days');
    expect(find.text('Library settings saved.'), findsOneWidget);
  });

  testWidgets('invalid format is refused before any request', (tester) async {
    await pump(tester, ownerVault);
    await tester.enterText(find.byKey(const Key('daily-format')), '');
    await tester.tap(find.text('Save library settings'));
    await tester.pumpAndSettle();
    expect(find.text('Enter a date format.'), findsOneWidget);
    verifyNever(() => api.updateVaultSettings(any(), any()));
  });
}
