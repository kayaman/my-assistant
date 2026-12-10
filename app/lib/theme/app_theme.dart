// The app's look (M13 "Trail", docs/superpowers/specs/2026-12-10-m13-redesign-design.md):
// cool grey behind the columns, white (or deep slate) panes, Cobalt by default. Figtree for the
// UI and the note body, Bricolage Grotesque for titles, headings, column numbers and spines.
// Both are variable fonts, so weight is always set through the `wght` axis as well.
import 'dart:ui' show lerpDouble;

import 'package:flutter/material.dart';

const figtree = 'Figtree';
const bricolage = 'Bricolage Grotesque';

FontWeight _nearest(double weight) => FontWeight.values[((weight / 100).round() - 1).clamp(0, 8)];

/// [base] in Figtree with its weight on the variable axis.
TextStyle sans(TextStyle? base, {double? weight, double? size, double? height, double? spacing}) {
  final b = base ?? const TextStyle();
  final w = weight ?? (b.fontWeight?.value.toDouble() ?? 400);
  return b.copyWith(
    fontFamily: figtree,
    fontWeight: _nearest(w),
    fontVariations: [FontVariation.weight(w)],
    fontSize: size,
    height: height,
    letterSpacing: spacing,
  );
}

/// [base] in Bricolage Grotesque (titles, headings, column numbers, spine labels).
TextStyle display(TextStyle? base, {double weight = 650, double? size, double? height, double? spacing}) =>
    (base ?? const TextStyle()).copyWith(
      fontFamily: bricolage,
      fontWeight: _nearest(weight),
      fontVariations: [FontVariation.weight(weight)],
      fontSize: size,
      height: height,
      letterSpacing: spacing,
    );

/// The design tokens: colours, space, radius, type and motion (same names and values as the
/// web app's CSS variables).
@immutable
class NotesTokens extends ThemeExtension<NotesTokens> {
  const NotesTokens({
    required this.bg,
    required this.pane,
    required this.pane2,
    required this.ink,
    required this.ink2,
    required this.muted,
    required this.rule,
    required this.accent,
    required this.accentSoft,
    required this.ok,
    required this.shadow,
  });

  /// Behind the columns.
  final Color bg;

  /// A column.
  final Color pane;

  /// Inset areas, spines, chips.
  final Color pane2;
  final Color ink, ink2, muted, rule, accent, accentSoft;

  /// "Saved".
  final Color ok;

  /// The one shadow for floating things (preview card, palette, sheets).
  final List<BoxShadow> shadow;

  // space
  static const space1 = 4.0;
  static const space2 = 8.0;
  static const space3 = 12.0;
  static const space4 = 16.0;
  static const space5 = 20.0;
  static const space6 = 24.0;
  static const space7 = 32.0;
  static const space8 = 44.0;

  // radius
  static const radiusChip = 4.0;
  static const radiusControl = 8.0;
  static const radiusColumn = 12.0;
  static const radiusSheet = 20.0;

  // type
  static const type12 = 12.0;
  static const type13 = 13.0;
  static const type15 = 15.0;
  static const typeBody = 17.0;
  static const type20 = 20.0;
  static const typeH2 = 24.0;
  static const typeTitlePhone = 32.0;
  static const typeTitleDesktop = 40.0;
  static const bodyLineHeight = 1.65;

  // motion (all off under reduced motion: see [motion])
  static const motionPress = Duration(milliseconds: 120);
  static const motionOpen = Duration(milliseconds: 200);
  static const motionSlide = Duration(milliseconds: 280);

  // shell sizes
  static const railWidth = 56.0;
  static const folderPanelWidth = 280.0;
  static const spineWidth = 52.0;
  static const stripHeight = 52.0;

  /// Focus mode measure: 44rem.
  static const focusMeasure = 44 * 16.0;

  /// [d], or zero when the platform asks for reduced motion.
  static Duration motion(BuildContext context, Duration d) =>
      MediaQuery.maybeDisableAnimationsOf(context) ?? false ? Duration.zero : d;

  static NotesTokens of(BuildContext context) =>
      Theme.of(context).extension<NotesTokens>() ?? NotesTokens.light(const Color(0xFF2545D3));

  factory NotesTokens.light(Color accent, {Color? soft}) => NotesTokens(
        bg: const Color(0xFFE9ECEF),
        pane: const Color(0xFFFFFFFF),
        pane2: const Color(0xFFF6F7F9),
        ink: const Color(0xFF14181C),
        ink2: const Color(0xFF3E4954),
        muted: const Color(0xFF5B6672),
        rule: const Color(0xFFD5DAE0),
        accent: accent,
        accentSoft: soft ?? Color.alphaBlend(accent.withValues(alpha: 0.12), const Color(0xFFFFFFFF)),
        ok: const Color(0xFF1F9D6B),
        shadow: const [BoxShadow(color: Color(0x290F193C), offset: Offset(0, 12), blurRadius: 36)],
      );

  factory NotesTokens.dark(Color accent, {Color? soft}) => NotesTokens(
        bg: const Color(0xFF0D0F12),
        pane: const Color(0xFF16191E),
        pane2: const Color(0xFF1B1F25),
        ink: const Color(0xFFECEFF3),
        ink2: const Color(0xFFB9C1CB),
        muted: const Color(0xFF8C96A2),
        rule: const Color(0xFF2A3038),
        accent: accent,
        accentSoft: soft ?? Color.alphaBlend(accent.withValues(alpha: 0.16), const Color(0xFF16191E)),
        ok: const Color(0xFF4FC08D),
        shadow: const [BoxShadow(color: Color(0x80000000), offset: Offset(0, 12), blurRadius: 36)],
      );

  @override
  NotesTokens copyWith({Color? accent, Color? accentSoft}) => NotesTokens(
        bg: bg,
        pane: pane,
        pane2: pane2,
        ink: ink,
        ink2: ink2,
        muted: muted,
        rule: rule,
        accent: accent ?? this.accent,
        accentSoft: accentSoft ?? this.accentSoft,
        ok: ok,
        shadow: shadow,
      );

  @override
  NotesTokens lerp(NotesTokens? other, double t) {
    if (other == null) return this;
    Color c(Color a, Color b) => Color.lerp(a, b, t)!;
    return NotesTokens(
      bg: c(bg, other.bg),
      pane: c(pane, other.pane),
      pane2: c(pane2, other.pane2),
      ink: c(ink, other.ink),
      ink2: c(ink2, other.ink2),
      muted: c(muted, other.muted),
      rule: c(rule, other.rule),
      accent: c(accent, other.accent),
      accentSoft: c(accentSoft, other.accentSoft),
      ok: c(ok, other.ok),
      shadow: BoxShadow.lerpList(shadow, other.shadow, t) ?? other.shadow,
    );
  }
}

/// [accent] is the preset's colour; [darkAccent] its dark-mode tone when it has one (Cobalt).
ThemeData buildTheme(Color accent, Brightness brightness, {Color? darkAccent}) {
  final dark = brightness == Brightness.dark;
  final seeded = ColorScheme.fromSeed(seedColor: accent, brightness: brightness);
  final isCobalt = accent.toARGB32() == 0xFF2545D3;
  final primary = dark ? (darkAccent ?? seeded.primary) : accent;
  final tokens = dark
      ? NotesTokens.dark(primary, soft: isCobalt ? const Color(0xFF1E2748) : null)
      : NotesTokens.light(primary, soft: isCobalt ? const Color(0xFFE4E9FB) : null);
  final high = Color.alphaBlend(tokens.rule.withValues(alpha: 0.45), tokens.pane2);

  final scheme = seeded.copyWith(
    primary: primary,
    onPrimary: dark ? const Color(0xFF0D0F12) : Colors.white,
    primaryContainer: tokens.accentSoft,
    onPrimaryContainer: dark ? tokens.ink : Color.lerp(accent, Colors.black, 0.35),
    secondaryContainer: tokens.accentSoft,
    onSecondaryContainer: tokens.ink,
    surface: tokens.pane,
    surfaceContainerLowest: tokens.pane,
    surfaceContainerLow: tokens.pane2,
    surfaceContainer: tokens.pane2,
    surfaceContainerHigh: high,
    surfaceContainerHighest: tokens.bg,
    onSurface: tokens.ink,
    onSurfaceVariant: tokens.muted,
    outline: tokens.muted,
    outlineVariant: tokens.rule,
    surfaceTint: Colors.transparent,
  );

  final base = ThemeData(colorScheme: scheme, brightness: brightness, useMaterial3: true, fontFamily: figtree);
  final tt = base.textTheme;
  TextStyle? f(TextStyle? s) => s == null ? null : sans(s);
  final text = TextTheme(
    displayLarge: display(tt.displayLarge, weight: 650, spacing: -1),
    displayMedium: display(tt.displayMedium, weight: 650, spacing: -0.8),
    displaySmall: display(tt.displaySmall, weight: 650, spacing: -0.6),
    headlineLarge: display(tt.headlineLarge, weight: 650, spacing: -0.5),
    headlineMedium: display(tt.headlineMedium, weight: 650, spacing: -0.4),
    headlineSmall: display(tt.headlineSmall, weight: 650, spacing: -0.3),
    titleLarge: display(tt.titleLarge, weight: 650, size: 21, spacing: -0.2),
    titleMedium: f(tt.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
    titleSmall: f(tt.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
    bodyLarge: f(tt.bodyLarge),
    bodyMedium: f(tt.bodyMedium),
    bodySmall: f(tt.bodySmall),
    labelLarge: f(tt.labelLarge?.copyWith(fontWeight: FontWeight.w600)),
    labelMedium: f(tt.labelMedium),
    labelSmall: f(tt.labelSmall),
  ).apply(bodyColor: scheme.onSurface, displayColor: scheme.onSurface);

  const radius = NotesTokens.radiusControl;
  final rounded = RoundedRectangleBorder(borderRadius: BorderRadius.circular(radius));
  final pressed = WidgetStateProperty.resolveWith<Color?>(
    (s) => s.contains(WidgetState.pressed) ? scheme.onSurface.withValues(alpha: 0.12) : null,
  );
  final floatingBg = dark ? tokens.pane2 : const Color(0xFF14181C);
  final floatingFg = dark ? tokens.ink : const Color(0xFFECEFF3);

  return base.copyWith(
    extensions: [tokens],
    textTheme: text,
    scaffoldBackgroundColor: tokens.bg,
    canvasColor: tokens.pane,
    splashFactory: InkSparkle.splashFactory,
    visualDensity: VisualDensity.standard,
    appBarTheme: AppBarTheme(
      backgroundColor: tokens.pane,
      foregroundColor: tokens.ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleSpacing: 4,
      titleTextStyle: display(null, weight: 650, size: 20, spacing: -0.2).copyWith(color: tokens.ink),
      iconTheme: IconThemeData(color: tokens.muted, size: 22),
      actionsIconTheme: IconThemeData(color: tokens.muted, size: 22),
    ),
    drawerTheme: DrawerThemeData(
      backgroundColor: tokens.pane,
      surfaceTintColor: Colors.transparent,
      width: 316,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.horizontal(right: Radius.circular(NotesTokens.radiusSheet)),
      ),
    ),
    dividerTheme: DividerThemeData(color: tokens.rule, thickness: 1, space: 1),
    listTileTheme: ListTileThemeData(
      shape: rounded,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
      horizontalTitleGap: 12,
      minLeadingWidth: 20,
      minTileHeight: 48,
      iconColor: tokens.muted,
      selectedColor: dark ? tokens.ink : scheme.onPrimaryContainer,
      selectedTileColor: tokens.accentSoft,
    ),
    iconButtonTheme: IconButtonThemeData(
      style: ButtonStyle(
        overlayColor: pressed,
        animationDuration: NotesTokens.motionPress,
        shape: WidgetStatePropertyAll(rounded),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        shape: rounded,
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
        textStyle: sans(null, weight: 600, size: 15),
        animationDuration: NotesTokens.motionPress,
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        shape: rounded,
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
        side: BorderSide(color: tokens.rule),
        textStyle: sans(null, weight: 600, size: 15),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(shape: rounded, textStyle: sans(null, weight: 600, size: 14)),
    ),
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: scheme.primary,
      foregroundColor: scheme.onPrimary,
      elevation: 2,
      highlightElevation: 4,
      extendedTextStyle: sans(null, weight: 600, size: 15),
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(NotesTokens.radiusSheet))),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: tokens.pane2,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(radius), borderSide: BorderSide(color: tokens.rule)),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(radius),
        borderSide: BorderSide(color: tokens.rule),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(radius),
        borderSide: BorderSide(color: scheme.primary, width: 1.5),
      ),
    ),
    cardTheme: CardThemeData(
      color: tokens.pane,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(NotesTokens.radiusColumn),
        side: BorderSide(color: tokens.rule),
      ),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: tokens.pane,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(NotesTokens.radiusSheet)),
      titleTextStyle: display(null, weight: 650, size: 22).copyWith(color: tokens.ink),
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: tokens.pane,
      surfaceTintColor: Colors.transparent,
      elevation: 6,
      shadowColor: Colors.black.withValues(alpha: dark ? 0.5 : 0.2),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(NotesTokens.radiusColumn),
        side: BorderSide(color: tokens.rule),
      ),
    ),
    menuTheme: MenuThemeData(
      style: MenuStyle(
        backgroundColor: WidgetStatePropertyAll(tokens.pane),
        surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
        shape: WidgetStatePropertyAll(rounded),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: tokens.pane,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(NotesTokens.radiusSheet)),
      ),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: floatingBg,
      contentTextStyle: sans(null, size: 14).copyWith(color: floatingFg),
      actionTextColor: dark ? scheme.primary : const Color(0xFF8FA5FF),
      shape: rounded,
      insetPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
    ),
    chipTheme: base.chipTheme.copyWith(
      shape: const StadiumBorder(),
      side: BorderSide(color: tokens.rule),
      backgroundColor: tokens.pane2,
    ),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(color: floatingBg, borderRadius: BorderRadius.circular(6)),
      textStyle: sans(null, size: 12).copyWith(color: floatingFg),
      waitDuration: const Duration(milliseconds: 400),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: scheme.primary, strokeCap: StrokeCap.round),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: SegmentedButton.styleFrom(side: BorderSide(color: tokens.rule)),
    ),
  );
}

/// The note body as written and read: Figtree 17 on 1.65 leading.
TextStyle noteBodyStyle(BuildContext context) {
  final t = NotesTokens.of(context);
  return sans(null, size: NotesTokens.typeBody, height: NotesTokens.bodyLineHeight).copyWith(color: t.ink);
}

/// Note headings in the preview: Bricolage Grotesque.
TextStyle noteHeadingStyle(BuildContext context, double size) {
  final t = NotesTokens.of(context);
  return display(null, weight: 650, size: size, height: 1.25, spacing: -0.2).copyWith(color: t.ink);
}

/// A note's title at the top of its column (40 on desktop, 32 on a phone).
TextStyle noteTitleStyle(BuildContext context, {required bool phone}) {
  final t = NotesTokens.of(context);
  final size = phone ? NotesTokens.typeTitlePhone : NotesTokens.typeTitleDesktop;
  return display(null, weight: 700, size: size, height: 1.12, spacing: lerpDouble(-0.6, -1.0, phone ? 0 : 1))
      .copyWith(color: t.ink);
}
