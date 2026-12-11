// The app's look, "Blank" (docs/superpowers/specs/2026-12-11-assistant-look-design.md): one
// sheet of paper, one blue ink, and a highlighter. Everything is printed in the ink; the
// highlighter (the pen chosen in Settings) marks only the blanks you fill in and the row you
// are on. 2px ink rules divide the sheet; only menus, dialogs, sheets and toasts float.
// One family, Archivo, variable on weight and width: both are always set through the axes.
import 'package:flutter/material.dart';

const archivo = 'Archivo';

FontWeight _nearest(double weight) => FontWeight.values[((weight / 100).round() - 1).clamp(0, 8)];

TextStyle _archivo(TextStyle? base, double weight, double width, double? size, double? height, double? spacing) =>
    (base ?? const TextStyle()).copyWith(
      fontFamily: archivo,
      fontWeight: _nearest(weight),
      fontVariations: [FontVariation.weight(weight), FontVariation.width(width)],
      fontSize: size,
      height: height,
      letterSpacing: spacing,
    );

/// [base] in Archivo at its standard width (100), the face of everything that isn't a title or
/// a head; weight on the variable axis.
TextStyle sans(TextStyle? base, {double? weight, double? size, double? height, double? spacing}) {
  final w = weight ?? (base?.fontWeight?.value.toDouble() ?? 400);
  return _archivo(base, w, 100, size, height, spacing);
}

/// Titles (page titles, a note's title, the name on sign-in): Archivo wide (125) and heavy (800),
/// tracked in by 0.02em when [size] is given.
TextStyle display(TextStyle? base, {double weight = 800, double? size, double? height, double? spacing}) {
  final px = size ?? base?.fontSize;
  return _archivo(base, weight, 125, size, height, spacing ?? (px == null ? null : -0.02 * px));
}

/// Heads (row titles, the vault name, section heads, "Use this prompt", column and spine
/// numbers): Archivo a little wide (112), bold.
TextStyle head(TextStyle? base, {double weight = 700, double? size, double? height, double? spacing}) =>
    _archivo(base, weight, 112, size, height, spacing);

/// The design tokens: colours, space, radius, type and motion (same names and values as the
/// web app's CSS variables in web/src/styles/app.css).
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
    required this.hl,
    required this.hlInk,
    required this.accentSoft,
    required this.accentSofter,
    required this.selection,
    required this.ok,
    required this.danger,
    required this.shadow,
  });

  /// The sheet (the same as [pane]: there is no grey ground).
  final Color bg;

  /// A column, the folder panel, the library.
  final Color pane;

  /// Inset areas, code blocks, spines.
  final Color pane2;

  /// Text, icons, strong rules, the main button.
  final Color ink;

  /// Secondary text; hints, counts and quiet labels; soft rules between rows.
  final Color ink2, muted, rule;

  /// The highlighter (the chosen pen) and the ink that sits on it in both schemes.
  final Color hl, hlInk;

  /// Soft swipe (hover, the selected option of a menu), pale swipe (an empty blank, search
  /// matches) and text selection: mixed from the pen in light, fixed navy tints in dark.
  final Color accentSoft, accentSofter, selection;

  /// "Saved"; delete and errors.
  final Color ok, danger;

  /// The one shadow for floating things (with a 2px ink outline: see [floatingBorder]).
  final List<BoxShadow> shadow;

  /// The 2px rules that divide the sheet.
  Color get line => ink;

  /// Kept from the old look: the accent is the ink.
  Color get accent => ink;

  /// The outline of a floating thing (menus, dialogs, sheets, the preview card).
  BorderSide get floatingBorder => BorderSide(color: ink, width: 2);

  // space
  static const space1 = 4.0;
  static const space2 = 8.0;
  static const space3 = 12.0;
  static const space4 = 16.0;
  static const space5 = 20.0;
  static const space6 = 24.0;
  static const space7 = 32.0;
  static const space8 = 44.0;

  // radius: inline chips; buttons, inputs, rows, pills and the floating button; columns, cards,
  // spines and the prompt panel; sheets, dialogs and drawers (square, like the columns).
  static const radiusChip = 2.0;
  static const radiusControl = 3.0;
  static const radiusColumn = 0.0;
  static const radiusSheet = 0.0;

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
      Theme.of(context).extension<NotesTokens>() ?? NotesTokens.light(defaultPen);

  /// Orange, the first pen (app_settings.dart `pens`).
  static const defaultPen = Color(0xFFFF9A2E);

  /// [pen] over white at [alpha] (the light scheme's swipes).
  static Color _over(Color pen, double alpha) => Color.alphaBlend(pen.withValues(alpha: alpha), const Color(0xFFFFFFFF));

  factory NotesTokens.light(Color pen) => NotesTokens(
        bg: const Color(0xFFFFFFFF),
        pane: const Color(0xFFFFFFFF),
        pane2: const Color(0xFFEEF1FF),
        ink: const Color(0xFF1A2DB8),
        ink2: const Color(0xFF3447C4),
        muted: const Color(0xFF4F5AB8),
        rule: const Color(0xFFC9D0F5),
        hl: pen,
        hlInk: const Color(0xFF0B1446),
        accentSoft: _over(pen, 0.30),
        accentSofter: _over(pen, 0.15),
        selection: _over(pen, 0.55),
        ok: const Color(0xFF0A7F3F),
        danger: const Color(0xFFC8102E),
        shadow: const [BoxShadow(color: Color(0x331A2DB8), offset: Offset(0, 14), blurRadius: 30)],
      );

  factory NotesTokens.dark(Color pen) => NotesTokens(
        bg: const Color(0xFF0B1446),
        pane: const Color(0xFF0B1446),
        pane2: const Color(0xFF131E5E),
        ink: const Color(0xFFFFFFFF),
        ink2: const Color(0xFFD5DAF7),
        muted: const Color(0xFFA0AAE0),
        rule: const Color(0xFF2B3888),
        hl: pen,
        hlInk: const Color(0xFF0B1446),
        accentSoft: const Color(0xFF24338F),
        accentSofter: const Color(0xFF18246B),
        selection: const Color(0xFF3A4BB8),
        ok: const Color(0xFF6FE0A0),
        danger: const Color(0xFFFF8F8F),
        shadow: const [BoxShadow(color: Color(0x99000000), offset: Offset(0, 14), blurRadius: 30)],
      );

  @override
  NotesTokens copyWith({Color? hl, Color? accentSoft, Color? accentSofter, Color? selection}) => NotesTokens(
        bg: bg,
        pane: pane,
        pane2: pane2,
        ink: ink,
        ink2: ink2,
        muted: muted,
        rule: rule,
        hl: hl ?? this.hl,
        hlInk: hlInk,
        accentSoft: accentSoft ?? this.accentSoft,
        accentSofter: accentSofter ?? this.accentSofter,
        selection: selection ?? this.selection,
        ok: ok,
        danger: danger,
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
      hl: c(hl, other.hl),
      hlInk: c(hlInk, other.hlInk),
      accentSoft: c(accentSoft, other.accentSoft),
      accentSofter: c(accentSofter, other.accentSofter),
      selection: c(selection, other.selection),
      ok: c(ok, other.ok),
      danger: c(danger, other.danger),
      shadow: BoxShadow.lerpList(shadow, other.shadow, t) ?? other.shadow,
    );
  }
}

/// The look for one scheme, with [pen] as the highlighter (the ink is fixed).
ThemeData buildTheme(Color pen, Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final t = dark ? NotesTokens.dark(pen) : NotesTokens.light(pen);
  final seeded = ColorScheme.fromSeed(seedColor: t.ink, brightness: brightness);

  final scheme = seeded.copyWith(
    primary: t.ink,
    onPrimary: t.pane,
    primaryContainer: t.accentSoft,
    onPrimaryContainer: t.ink,
    secondary: t.ink,
    onSecondary: t.pane,
    secondaryContainer: t.accentSoft,
    onSecondaryContainer: t.ink,
    tertiary: t.hl,
    onTertiary: t.hlInk,
    tertiaryContainer: t.hl,
    onTertiaryContainer: t.hlInk,
    error: t.danger,
    onError: t.pane,
    surface: t.pane,
    surfaceContainerLowest: t.pane,
    surfaceContainerLow: t.pane2,
    surfaceContainer: t.pane2,
    surfaceContainerHigh: t.pane2,
    surfaceContainerHighest: t.pane2,
    onSurface: t.ink,
    onSurfaceVariant: t.muted,
    outline: t.ink,
    outlineVariant: t.rule,
    inverseSurface: t.ink,
    onInverseSurface: t.pane,
    surfaceTint: Colors.transparent,
  );

  final base = ThemeData(colorScheme: scheme, brightness: brightness, useMaterial3: true, fontFamily: archivo);
  final tt = base.textTheme;
  TextStyle? f(TextStyle? s) => s == null ? null : sans(s);
  final text = TextTheme(
    displayLarge: display(tt.displayLarge),
    displayMedium: display(tt.displayMedium),
    displaySmall: display(tt.displaySmall),
    headlineLarge: display(tt.headlineLarge),
    headlineMedium: display(tt.headlineMedium),
    headlineSmall: display(tt.headlineSmall),
    titleLarge: head(tt.titleLarge, size: 21),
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
  // Floating things: square or barely rounded, a 2px ink outline and one soft shadow.
  final floating = RoundedRectangleBorder(borderRadius: BorderRadius.circular(radius), side: t.floatingBorder);
  final sheet = RoundedRectangleBorder(side: t.floatingBorder);
  final shadowColor = t.shadow.first.color;
  // Hover and press on rows, menu items and outlined buttons: the soft swipe.
  final swipe = WidgetStateProperty.resolveWith<Color?>(
    (s) => s.contains(WidgetState.pressed) || s.contains(WidgetState.hovered) || s.contains(WidgetState.focused)
        ? t.accentSoft
        : null,
  );
  final underline = UnderlineInputBorder(borderSide: BorderSide(color: t.ink, width: 2));

  return base.copyWith(
    extensions: [t],
    textTheme: text,
    scaffoldBackgroundColor: t.bg,
    canvasColor: t.pane,
    splashFactory: InkRipple.splashFactory,
    hoverColor: t.accentSoft,
    highlightColor: t.accentSoft,
    focusColor: t.accentSoft,
    visualDensity: VisualDensity.standard,
    textSelectionTheme: TextSelectionThemeData(cursorColor: t.ink, selectionColor: t.selection, selectionHandleColor: t.ink),
    appBarTheme: AppBarTheme(
      backgroundColor: t.pane,
      foregroundColor: t.ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleSpacing: 4,
      shape: Border(bottom: BorderSide(color: t.line, width: 2)),
      titleTextStyle: head(null, size: 20).copyWith(color: t.ink),
      iconTheme: IconThemeData(color: t.ink2, size: 22),
      actionsIconTheme: IconThemeData(color: t.ink2, size: 22),
    ),
    drawerTheme: DrawerThemeData(
      backgroundColor: t.pane,
      surfaceTintColor: Colors.transparent,
      width: 316,
      shape: Border(right: BorderSide(color: t.line, width: 2)),
    ),
    dividerTheme: DividerThemeData(color: t.rule, thickness: 1, space: 1),
    // The row you are on: the full highlighter.
    listTileTheme: ListTileThemeData(
      shape: rounded,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
      horizontalTitleGap: 12,
      minLeadingWidth: 20,
      minTileHeight: 48,
      iconColor: t.muted,
      textColor: t.ink,
      selectedColor: t.hlInk,
      selectedTileColor: t.hl,
    ),
    iconButtonTheme: IconButtonThemeData(
      style: ButtonStyle(
        overlayColor: swipe,
        animationDuration: NotesTokens.motionPress,
        shape: WidgetStatePropertyAll(rounded),
      ),
    ),
    // The main action: ink, with the sheet's colour on it.
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: t.ink,
        foregroundColor: t.pane,
        shape: rounded,
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
        textStyle: sans(null, weight: 650, size: 15),
        animationDuration: NotesTokens.motionPress,
      ),
    ),
    // Default: the sheet, a 1.5px ink outline.
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: ButtonStyle(
        foregroundColor: WidgetStatePropertyAll(t.ink),
        backgroundColor: WidgetStatePropertyAll(t.pane),
        overlayColor: swipe,
        shape: WidgetStatePropertyAll(rounded),
        padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 18, vertical: 12)),
        side: WidgetStatePropertyAll(BorderSide(color: t.ink, width: 1.5)),
        textStyle: WidgetStatePropertyAll(sans(null, weight: 650, size: 15)),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: ButtonStyle(
        foregroundColor: WidgetStatePropertyAll(t.ink),
        overlayColor: swipe,
        shape: WidgetStatePropertyAll(rounded),
        textStyle: WidgetStatePropertyAll(sans(null, weight: 650, size: 14)),
      ),
    ),
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: t.ink,
      foregroundColor: t.pane,
      elevation: 2,
      highlightElevation: 4,
      extendedTextStyle: sans(null, weight: 650, size: 15),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(radius),
        side: BorderSide(color: t.pane, width: 2),
      ),
    ),
    // Inputs: no box, a 2px ink underline.
    inputDecorationTheme: InputDecorationTheme(
      filled: false,
      contentPadding: const EdgeInsets.symmetric(horizontal: 2, vertical: 12),
      border: underline,
      enabledBorder: underline,
      focusedBorder: UnderlineInputBorder(borderSide: BorderSide(color: t.ink, width: 3)),
      errorBorder: UnderlineInputBorder(borderSide: BorderSide(color: t.danger, width: 2)),
      focusedErrorBorder: UnderlineInputBorder(borderSide: BorderSide(color: t.danger, width: 3)),
      floatingLabelStyle: sans(null, weight: 600).copyWith(color: t.ink),
      labelStyle: sans(null).copyWith(color: t.ink2),
      hintStyle: sans(null).copyWith(color: t.muted),
      helperStyle: sans(null, size: 12).copyWith(color: t.muted),
    ),
    cardTheme: CardThemeData(
      color: t.pane,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shape: RoundedRectangleBorder(side: BorderSide(color: t.rule)),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: t.pane,
      surfaceTintColor: Colors.transparent,
      shadowColor: shadowColor,
      elevation: 8,
      shape: sheet,
      titleTextStyle: head(null, size: 22).copyWith(color: t.ink),
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: t.pane,
      surfaceTintColor: Colors.transparent,
      elevation: 8,
      shadowColor: shadowColor,
      shape: floating,
    ),
    menuTheme: MenuThemeData(
      style: MenuStyle(
        backgroundColor: WidgetStatePropertyAll(t.pane),
        surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
        shadowColor: WidgetStatePropertyAll(shadowColor),
        shape: WidgetStatePropertyAll(floating),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: t.pane,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
      dragHandleColor: t.rule,
      shadowColor: shadowColor,
      shape: sheet,
    ),
    // Toasts: ink, with the sheet's colour on it.
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: t.ink,
      contentTextStyle: sans(null, size: 14).copyWith(color: t.pane),
      actionTextColor: dark ? t.hlInk : t.hl,
      shape: rounded,
      insetPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
    ),
    // Tags: a 1px rule outline.
    chipTheme: base.chipTheme.copyWith(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(NotesTokens.radiusControl)),
      side: BorderSide(color: t.rule),
      backgroundColor: t.pane,
      selectedColor: t.accentSoft,
      labelStyle: sans(null, size: 13).copyWith(color: t.ink),
    ),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(color: t.ink, borderRadius: BorderRadius.circular(radius)),
      textStyle: sans(null, size: 12).copyWith(color: t.pane),
      waitDuration: const Duration(milliseconds: 400),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: t.ink, strokeCap: StrokeCap.round),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: SegmentedButton.styleFrom(
        side: BorderSide(color: t.ink, width: 1.5),
        shape: rounded,
        selectedBackgroundColor: t.accentSoft,
        selectedForegroundColor: t.ink,
        foregroundColor: t.ink2,
      ),
    ),
  );
}

/// The note body as written and read: Archivo 17 on 1.65 leading, in the ink.
TextStyle noteBodyStyle(BuildContext context) {
  final t = NotesTokens.of(context);
  return sans(null, size: NotesTokens.typeBody, height: NotesTokens.bodyLineHeight).copyWith(color: t.ink);
}

/// Note headings in the preview: Archivo at its standard width, weight 650.
TextStyle noteHeadingStyle(BuildContext context, double size) {
  final t = NotesTokens.of(context);
  return sans(null, weight: 650, size: size, height: 1.25, spacing: -0.2).copyWith(color: t.ink);
}

/// A note's title at the top of its column (40 on desktop, 32 on a phone).
TextStyle noteTitleStyle(BuildContext context, {required bool phone}) {
  final t = NotesTokens.of(context);
  final size = phone ? NotesTokens.typeTitlePhone : NotesTokens.typeTitleDesktop;
  return display(null, size: size, height: 1.12).copyWith(color: t.ink);
}
