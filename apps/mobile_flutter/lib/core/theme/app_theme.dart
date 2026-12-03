import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// Design system for Smart Assistant Attendance.
///
/// Visual language: "lab journal". Warm paper, ink, ruled lines, a single
/// stamp-red accent. Decisions and their reasons:
/// - Paper base #F6F1E4: warm off-white reads as physical logbook paper.
/// - Ink #232920 for text: near-black with green undertone, like iron-gall ink.
/// - Stamp red #B3402A as the ONLY accent, reserved for the live session
///   state and the primary scan action. One deliberate accent, never spread.
/// - Hairline rules (#232920 at low alpha) replace card borders: the ledger
///   look comes from lines, not from boxes.
/// - Radii stay small (2-4px) and flat: journal entries are not pills.
/// - Shadow only on elements that physically float above the page (sheets,
///   the scan CTA), never as a default on every card.
class AppTheme {
  // ---- Core palette (2 cores + 1 accent + neutrals) ----
  static const Color paper = Color(0xFFF6F1E4);
  static const Color paperDeep = Color(0xFFEFE8D6); // recessed wells
  static const Color ink = Color(0xFF232920);
  static const Color inkSoft = Color(0xFF4A5245); // secondary text
  static const Color inkFaint = Color(0xFF8B9184); // tertiary/hints
  static const Color rule = Color(0x33232920); // hairline, ~20% ink
  static const Color ruleStrong = Color(0x55232920); // ~33% ink
  static const Color stamp = Color(0xFFB3402A); // the one accent
  static const Color stampDeep = Color(0xFF8C2F1D);
  static const Color stampWash = Color(0xFFF4E3DC); // red washed on paper

  // ---- Semantic aliases (existing widgets reference these) ----
  static const Color creamBg = paper;
  static const Color creamSurface = paperDeep;
  static const Color creamBorder = Color(0x33232920);
  static const Color slate900 = ink;
  static const Color slate800 = ink;
  static const Color slate700 = inkSoft;
  static const Color slate600 = inkSoft;
  static const Color slate500 = inkFaint;
  static const Color slate400 = inkFaint;
  static const Color slate200 = Color(0x33232920);
  static const Color slate100 = paperDeep;
  static const Color slate50 = paper;

  static const Color indigo600 = stamp;
  static const Color indigo500 = stamp;
  static const Color indigo50 = stampWash;

  static const Color peachPrimary = stamp;
  static const Color peachLight = stampWash;
  static const Color peachDark = stampDeep;

  static const Color mintAccent = inkSoft;
  static const Color mintLight = paperDeep;
  static const Color mintDark = ink;

  static const Color emerald600 = inkSoft;
  static const Color emerald50 = paperDeep;
  static const Color emerald900 = ink;

  static const Color amber600 = stampDeep;
  static const Color amber50 = stampWash;
  static const Color amber900 = stampDeep;

  static const Color blue600 = inkSoft;
  static const Color blue50 = paperDeep;
  static const Color blue900 = ink;

  static const Color rose600 = stamp;
  static const Color rose50 = stampWash;
  static const Color rose900 = stampDeep;

  // Gradients kept as tokens because widgets still reference them; remapped
  // to flat ink/stamp so nothing in the journal look depends on a gradient.
  static const LinearGradient peachGradient = LinearGradient(
    colors: [stamp, stampDeep],
  );
  static const LinearGradient mintGradient = LinearGradient(
    colors: [inkSoft, ink],
  );

  /// Elevation reason: only for content that physically floats (bottom
  /// sheet, sticky CTA). Not a default for cards.
  static List<BoxShadow> get softShadow => [
        BoxShadow(
          color: const Color(0x14232920),
          blurRadius: 10,
          offset: const Offset(0, 3),
        ),
      ];

  // ---- Typography ----
  // Serif display for headings (journal voice), monospace for recorded
  // values (timestamps, durations, IDs: they are data, not prose).
  // Families are loaded via google_fonts in main(); these getters resolve
  // the real family names at runtime so styles always have a typeface.
  static TextStyle display(
          {double? fontSize, double? size, FontWeight? weight}) =>
      GoogleFonts.playfairDisplay(
        fontSize: fontSize ?? size ?? 22,
        fontWeight: weight ?? FontWeight.w700,
        color: ink,
        height: 1.15,
        letterSpacing: -0.2,
      );

  static TextStyle dataStyle({double? size, Color? color}) =>
      GoogleFonts.robotoMono(
        fontSize: size ?? 13,
        fontWeight: FontWeight.w500,
        color: color ?? ink,
        height: 1.3,
      );

  /// UI prose face.
  static TextStyle prose(
          {double? size, Color? color, FontWeight? weight, double? height}) =>
      GoogleFonts.inter(
        fontSize: size ?? 13,
        fontWeight: weight ?? FontWeight.w400,
        color: color ?? ink,
        height: height ?? 1.4,
      );

  /// Small tracked-uppercase label, used sparingly (section headers).
  static TextStyle label({Color color = inkFaint}) => GoogleFonts.robotoMono(
        fontSize: 10.5,
        fontWeight: FontWeight.w700,
        letterSpacing: 1.6,
        color: color,
      );

  /// Ink stamp: squared border, uppercase mono, no glow. Marks real states
  /// only (session state, record status). Caller may rotate it slightly to
  /// suggest a hand-stamped mark.
  static Widget stampBox(String text, {Color color = stamp}) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(
        border: Border.all(color: color, width: 1.4),
        borderRadius: BorderRadius.circular(2),
      ),
      child: Text(
        text.toUpperCase(),
        style: GoogleFonts.robotoMono(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          letterSpacing: 1.1,
          color: color,
        ),
      ),
    );
  }

  /// Hairline divider, the structural element of the whole design.
  static Widget ruleH({double strong = 0}) => Container(
        height: strong > 0 ? 1.5 : 1,
        color: strong > 0 ? ruleStrong : rule,
      );

  static ThemeData get lightTheme {
    final baseColorScheme = ColorScheme.fromSeed(
      seedColor: stamp,
      brightness: Brightness.light,
      primary: stamp,
      onPrimary: paper,
      primaryContainer: stampWash,
      onPrimaryContainer: stampDeep,
      surface: paper,
      onSurface: ink,
      error: stamp,
      onError: paper,
    );

    final displayTtf = GoogleFonts.playfairDisplay();
    final dataTtf = GoogleFonts.robotoMono();
    final proseTtf = GoogleFonts.inter();

    return ThemeData(
      useMaterial3: true,
      colorScheme: baseColorScheme,
      scaffoldBackgroundColor: paper,
      fontFamily: proseTtf.fontFamily,
      appBarTheme: AppBarTheme(
        backgroundColor: paper,
        foregroundColor: ink,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        titleTextStyle: displayTtf.copyWith(
          fontSize: 17,
          fontWeight: FontWeight.w700,
          color: ink,
          letterSpacing: -0.2,
        ),
        iconTheme: const IconThemeData(color: ink),
      ),
      cardTheme: CardThemeData(
        color: paper,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(3),
          side: const BorderSide(color: Color(0x33232920), width: 1),
        ),
        margin: EdgeInsets.zero,
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: ink,
          foregroundColor: paper,
          minimumSize: const Size.fromHeight(50),
          elevation: 0,
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(3),
          ),
          textStyle: dataTtf.copyWith(
            fontSize: 13.5,
            fontWeight: FontWeight.w700,
            letterSpacing: 1.4,
            color: paper,
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ink,
          minimumSize: const Size.fromHeight(50),
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
          side: const BorderSide(color: Color(0x55232920), width: 1.2),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(3),
          ),
          textStyle: dataTtf.copyWith(
            fontSize: 13.5,
            fontWeight: FontWeight.w600,
            letterSpacing: 1.2,
            color: ink,
          ),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: paperDeep,
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(3),
          borderSide: const BorderSide(color: Color(0x55232920), width: 1),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(3),
          borderSide: const BorderSide(color: Color(0x55232920), width: 1),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(3),
          borderSide: const BorderSide(color: stamp, width: 1.6),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(3),
          borderSide: const BorderSide(color: stamp, width: 1),
        ),
        labelStyle: proseTtf.copyWith(color: inkSoft, fontSize: 14),
        hintStyle: proseTtf.copyWith(color: inkFaint, fontSize: 14),
      ),
      dividerTheme: const DividerThemeData(
        color: Color(0x33232920),
        thickness: 1,
        space: 20,
      ),
      navigationBarTheme: const NavigationBarThemeData(
        backgroundColor: paper,
        indicatorColor: stampWash,
        elevation: 0,
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: ink,
        contentTextStyle: dataTtf.copyWith(color: paper),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }
}
