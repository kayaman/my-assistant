// The app's look: a cool slate "paper" in light mode and a deep blue-slate (not black) in
// dark mode, tinted by the user's accent; Literata for everything a note says (titles, the
// editor, the preview) and the platform sans for the chrome around it.
import 'package:flutter/material.dart';

const literata = 'Literata';

/// Literata is a variable font: weight has to be set through the `wght` axis as well.
TextStyle _serif(TextStyle? base, double weight, {double? size, double? height, double? spacing}) =>
    (base ?? const TextStyle()).copyWith(
      fontFamily: literata,
      fontWeight: FontWeight.values[((weight / 100).round() - 1).clamp(0, 8)],
      fontVariations: [FontVariation.weight(weight)],
      fontSize: size,
      height: height,
      letterSpacing: spacing,
    );

/// Surface tones (fixed, so every accent preset sits on the same calm base).
class _Tones {
  const _Tones({
    required this.surface,
    required this.lowest,
    required this.low,
    required this.mid,
    required this.high,
    required this.highest,
    required this.onSurface,
    required this.onVariant,
    required this.outline,
    required this.outlineVariant,
  });
  final Color surface, lowest, low, mid, high, highest, onSurface, onVariant, outline, outlineVariant;

  static const light = _Tones(
    surface: Color(0xFFF5F7F7),
    lowest: Color(0xFFFFFFFF),
    low: Color(0xFFEEF2F3),
    mid: Color(0xFFE8EDEE),
    high: Color(0xFFE1E8EA),
    highest: Color(0xFFD9E1E4),
    onSurface: Color(0xFF162126),
    onVariant: Color(0xFF52636B),
    outline: Color(0xFF7D8E95),
    outlineVariant: Color(0xFFD3DDE0),
  );

  static const dark = _Tones(
    surface: Color(0xFF0F171B),
    lowest: Color(0xFF0B1215),
    low: Color(0xFF131D22),
    mid: Color(0xFF17232A),
    high: Color(0xFF1C2A31),
    highest: Color(0xFF233239),
    onSurface: Color(0xFFE2E8EA),
    onVariant: Color(0xFF9AABB2),
    outline: Color(0xFF6A7C84),
    outlineVariant: Color(0xFF26363E),
  );
}

ThemeData buildTheme(Color accent, Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final t = dark ? _Tones.dark : _Tones.light;
  final seeded = ColorScheme.fromSeed(seedColor: accent, brightness: brightness);
  final scheme = seeded.copyWith(
    // Light mode keeps the exact brand accent; dark mode uses the seeded lighter tone.
    primary: dark ? seeded.primary : accent,
    onPrimary: dark ? seeded.onPrimary : Colors.white,
    surface: t.surface,
    surfaceContainerLowest: t.lowest,
    surfaceContainerLow: t.low,
    surfaceContainer: t.mid,
    surfaceContainerHigh: t.high,
    surfaceContainerHighest: t.highest,
    onSurface: t.onSurface,
    onSurfaceVariant: t.onVariant,
    outline: t.outline,
    outlineVariant: t.outlineVariant,
    surfaceTint: Colors.transparent,
  );

  final base = ThemeData(colorScheme: scheme, brightness: brightness, useMaterial3: true);
  final tt = base.textTheme;
  final text = tt.copyWith(
    displaySmall: _serif(tt.displaySmall, 600, spacing: -0.5),
    headlineLarge: _serif(tt.headlineLarge, 600, spacing: -0.4),
    headlineMedium: _serif(tt.headlineMedium, 600, spacing: -0.3),
    headlineSmall: _serif(tt.headlineSmall, 600, spacing: -0.2),
    titleLarge: _serif(tt.titleLarge, 600, size: 21, spacing: -0.1),
  ).apply(bodyColor: scheme.onSurface, displayColor: scheme.onSurface);

  const radius = 14.0;
  final rounded = RoundedRectangleBorder(borderRadius: BorderRadius.circular(radius));

  return base.copyWith(
    textTheme: text,
    scaffoldBackgroundColor: scheme.surface,
    canvasColor: scheme.surface,
    splashFactory: InkSparkle.splashFactory,
    visualDensity: VisualDensity.standard,
    appBarTheme: AppBarTheme(
      backgroundColor: scheme.surface,
      foregroundColor: scheme.onSurface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleSpacing: 4,
      titleTextStyle: _serif(tt.titleLarge, 650, size: 20, spacing: -0.1).copyWith(color: scheme.onSurface),
      iconTheme: IconThemeData(color: scheme.onSurfaceVariant, size: 22),
      actionsIconTheme: IconThemeData(color: scheme.onSurfaceVariant, size: 22),
    ),
    drawerTheme: DrawerThemeData(
      backgroundColor: scheme.surfaceContainerLow,
      surfaceTintColor: Colors.transparent,
      width: 316,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.horizontal(right: Radius.circular(24))),
    ),
    dividerTheme: DividerThemeData(color: scheme.outlineVariant, thickness: 1, space: 1),
    listTileTheme: ListTileThemeData(
      shape: const StadiumBorder(),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14),
      horizontalTitleGap: 12,
      minLeadingWidth: 20,
      iconColor: scheme.onSurfaceVariant,
      selectedColor: scheme.onPrimaryContainer,
      selectedTileColor: scheme.primaryContainer.withValues(alpha: dark ? 0.55 : 0.7),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        shape: const StadiumBorder(),
        padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 14),
        textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        shape: const StadiumBorder(),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    textButtonTheme: TextButtonThemeData(style: TextButton.styleFrom(shape: const StadiumBorder())),
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: scheme.primary,
      foregroundColor: scheme.onPrimary,
      elevation: 2,
      highlightElevation: 4,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: scheme.surfaceContainerHigh,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(radius), borderSide: BorderSide.none),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(radius), borderSide: BorderSide.none),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(radius),
        borderSide: BorderSide(color: scheme.primary, width: 1.5),
      ),
    ),
    cardTheme: CardThemeData(
      color: scheme.surfaceContainerLow,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: scheme.surfaceContainerHigh,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
      titleTextStyle: _serif(tt.headlineSmall, 600, size: 22).copyWith(color: scheme.onSurface),
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: scheme.surfaceContainerHigh,
      surfaceTintColor: Colors.transparent,
      elevation: 3,
      shape: rounded,
    ),
    menuTheme: MenuThemeData(
      style: MenuStyle(
        backgroundColor: WidgetStatePropertyAll(scheme.surfaceContainerHigh),
        surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
        shape: WidgetStatePropertyAll(rounded),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: scheme.surfaceContainerLow,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(26))),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: dark ? t.highest : const Color(0xFF1C2A31),
      contentTextStyle: TextStyle(color: dark ? t.onSurface : const Color(0xFFE2E8EA)),
      actionTextColor: dark ? scheme.primary : const Color(0xFF8FD0E6),
      shape: rounded,
      insetPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
    ),
    chipTheme: base.chipTheme.copyWith(
      shape: const StadiumBorder(),
      side: BorderSide(color: scheme.outlineVariant),
      backgroundColor: scheme.surfaceContainerLow,
    ),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(color: dark ? t.highest : const Color(0xFF1C2A31), borderRadius: BorderRadius.circular(8)),
      textStyle: TextStyle(color: dark ? t.onSurface : const Color(0xFFE2E8EA), fontSize: 12),
      waitDuration: const Duration(milliseconds: 400),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: scheme.primary, strokeCap: StrokeCap.round),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: SegmentedButton.styleFrom(side: BorderSide(color: scheme.outlineVariant)),
    ),
  );
}

/// The note body as written and read: Literata, comfortable size and leading.
TextStyle noteBodyStyle(BuildContext context) {
  final scheme = Theme.of(context).colorScheme;
  return _serif(null, 400, size: 17, height: 1.6).copyWith(color: scheme.onSurface);
}

/// Note headings in the preview.
TextStyle noteHeadingStyle(BuildContext context, double size) {
  final scheme = Theme.of(context).colorScheme;
  return _serif(null, 650, size: size, height: 1.25, spacing: -0.2).copyWith(color: scheme.onSurface);
}
