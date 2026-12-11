import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'core/brand.dart';
import 'settings/app_settings.dart';
import 'shell/auth_gate.dart';
import 'theme/app_theme.dart';

/// The app shell: theme mode, accent and text size come from [settingsProvider].
class NotesApp extends ConsumerWidget {
  const NotesApp({super.key, this.home = const AuthGate()});

  /// The root route (the AuthGate; tests swap it).
  final Widget home;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(settingsProvider);
    final seed = s.accentColor;
    final darkSeed = s.accentPreset.dark;
    return MaterialApp(
      title: brand,
      debugShowCheckedModeBanner: false,
      theme: buildTheme(seed, Brightness.light),
      darkTheme: buildTheme(seed, Brightness.dark, darkAccent: darkSeed),
      themeMode: s.themeMode,
      // The chosen size multiplies the system text scale (accessibility settings still apply).
      builder: (context, child) {
        final mq = MediaQuery.of(context);
        final base = mq.textScaler.scale(100) / 100;
        return MediaQuery(
          data: mq.copyWith(textScaler: TextScaler.linear(base * s.textSize.factor)),
          child: child ?? const SizedBox.shrink(),
        );
      },
      home: home,
    );
  }
}
