import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../core/theme/app_theme.dart';
import '../../core/theme/iclabs_brand_mark.dart';
import '../../core/util/wita_time.dart';
import 'attendance_models.dart';

export 'package:flutter/painting.dart' show FontFeature;

/// Shared journal-language widgets: ruled paper background, masthead,
/// ledger rows, stamps, section labels. All visual decisions follow the
/// "lab journal" direction in AppTheme docs.
///
/// Hierarchy rules used throughout:
/// - Recorded values (times, durations) always render in Roboto Mono.
/// - Headings render in Playfair Display serif.
/// - A stamp marks a REAL state only (CHECKED_IN / PENDING / COMPLETED).
/// - Hairlines separate; boxes are the exception.

/// Full-bleed ruled-paper backdrop. Faint horizontal rules every 28px below
/// the masthead line, like a field notebook. Static (no animation), cost is
/// one CustomPainter.
class RuledPaper extends StatelessWidget {
  final Widget child;

  const RuledPaper({super.key, required this.child});

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        Positioned.fill(
          child: CustomPaint(
            painter: _RuledPainter(
              ruleColor: AppTheme.rule,
              topInset: 0,
            ),
          ),
        ),
        child,
      ],
    );
  }
}

class _RuledPainter extends CustomPainter {
  final Color ruleColor;
  final double topInset;

  _RuledPainter({required this.ruleColor, required this.topInset});

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = ruleColor
      ..strokeWidth = 1;

    // First rule sits where the first ledger line would fall.
    for (double y = topInset + 132; y < size.height; y += 28) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), paint);
    }

    // Single vertical margin rule, like a journal page.
    canvas.drawLine(
      Offset(20, topInset),
      Offset(20, size.height),
      Paint()
        ..color = ruleColor
        ..strokeWidth = 1,
    );
  }

  @override
  bool shouldRepaint(covariant _RuledPainter old) =>
      old.ruleColor != ruleColor || old.topInset != topInset;
}

/// Masthead: journal header. Name in serif, role + nim as a mono subline,
/// live WITA clock as the recorded time. Session state as an ink stamp.
/// No gradient, no avatar bubble: initials sit in a squared ink frame.
class JournalMasthead extends StatelessWidget {
  final String fullName;
  final String nim;
  final String role;
  final String sessionLabel;
  final double topInset;
  final VoidCallback? onLogout;

  const JournalMasthead({
    super.key,
    required this.fullName,
    required this.nim,
    required this.role,
    required this.sessionLabel,
    this.topInset = 0,
    this.onLogout,
  });

  @override
  Widget build(BuildContext context) {
    final initials = initialsOf(fullName);

    return Container(
      decoration: const BoxDecoration(
        border: Border(
          bottom: BorderSide(color: AppTheme.ruleStrong, width: 1.5),
        ),
      ),
      padding: EdgeInsets.fromLTRB(20, topInset + 12, 20, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const IclabsBrandMark(size: 22),
              const SizedBox(width: 8),
              Text(
                'MON ASSIS · ICLABS',
                style: AppTheme.label(color: AppTheme.inkSoft),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Squared initials frame, ink on paper.
              Container(
                width: 44,
                height: 44,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  border: Border.all(color: AppTheme.ink, width: 1.4),
                  borderRadius: BorderRadius.circular(2),
                ),
                child: Text(
                  initials,
                  style: AppTheme.display(size: 16, weight: FontWeight.w800),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      fullName,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.display(size: 19),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      'NIM $nim  ·  ${roleLabel(role)}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.dataStyle(
                        size: 10.5,
                        color: AppTheme.inkSoft,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              if (onLogout != null)
                _IconRuleButton(
                  icon: Icons.logout_rounded,
                  tooltip: 'Keluar akun',
                  onTap: onLogout!,
                ),
            ],
          ),
          const SizedBox(height: 14),
          // Recorded time line: the journal is always aware of WITA now.
          Row(
            children: [
              Flexible(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Text(
                    witaNowClock(),
                    style: AppTheme.dataStyle(size: 26, color: AppTheme.ink),
                  ),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  witaNowDateLong(),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTheme.prose(
                    size: 11.5,
                    color: AppTheme.inkSoft,
                    weight: FontWeight.w500,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Transform.rotate(
                angle: -0.06,
                child: AppTheme.stampBox(sessionLabel),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _IconRuleButton extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  const _IconRuleButton({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(2),
        child: Container(
          width: 38,
          height: 38,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            border: Border.all(color: AppTheme.ruleStrong, width: 1.2),
            borderRadius: BorderRadius.circular(2),
          ),
          child: Icon(icon, size: 17, color: AppTheme.ink),
        ),
      ),
    );
  }
}

/// Section header: tracked mono label + hairline that runs to the edge.
/// Optional trailing action rendered as underlined mono text.
class SectionRule extends StatelessWidget {
  final String title;
  final String? actionLabel;
  final VoidCallback? onAction;

  const SectionRule({super.key, required this.title, this.actionLabel, this.onAction});

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Text(title.toUpperCase(), style: AppTheme.label()),
        const SizedBox(width: 12),
        Expanded(child: Container(height: 1, color: AppTheme.rule)),
        if (actionLabel != null) ...[
          const SizedBox(width: 10),
          GestureDetector(
            onTap: onAction,
            behavior: HitTestBehavior.opaque,
            child: Text(
              actionLabel!,
              style: GoogleFonts.robotoMono(
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                color: AppTheme.stamp,
                decoration: TextDecoration.underline,
                decorationColor: AppTheme.stamp,
              ),
            ),
          ),
        ],
      ],
    );
  }
}

/// One ledger row of the recent-activity list. Left: date block (mono).
/// Middle: lab name + status stamp. Right: duration. Ruled above and below
/// by the list itself, no card box.
class LedgerRow extends StatelessWidget {
  final String title;
  final String dateLabel;
  final String timeLabel;
  final String status;
  final Duration? duration;
  final VoidCallback? onTap;

  const LedgerRow({
    super.key,
    required this.title,
    required this.dateLabel,
    required this.timeLabel,
    required this.status,
    this.duration,
    this.onTap,
  });

  Color get _statusColor {
    switch (status) {
      case 'COMPLETED':
        return AppTheme.inkSoft;
      case 'CHECKED_IN':
        return AppTheme.stamp;
      case 'PENDING_LOGBOOK':
        return AppTheme.stampDeep;
      case 'VOIDED':
        return AppTheme.inkFaint;
      default:
        return AppTheme.inkFaint;
    }
  }

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 11),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            SizedBox(
              width: 52,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    dateLabel,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTheme.dataStyle(size: 10, color: AppTheme.inkSoft),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    timeLabel,
                    style: AppTheme.dataStyle(size: 11),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTheme.prose(
                      size: 13,
                      weight: FontWeight.w600,
                      color: AppTheme.ink,
                    ),
                  ),
                  const SizedBox(height: 4),
                  AppTheme.stampBox(status, color: _statusColor),
                ],
              ),
            ),
            const SizedBox(width: 10),
            if (duration != null)
              Text(
                formatDurationShort(duration!),
                style: AppTheme.dataStyle(size: 11, color: AppTheme.inkSoft),
              ),
          ],
        ),
      ),
    );
  }
}

/// Quick action: squared outlined tile, mono label, relevant icon. Not a
/// pill, not a gradient. The scan action is visually heavier (filled ink)
/// because it is the primary task of the screen.
class ActionTile extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final bool primary;
  final VoidCallback? onTap;

  const ActionTile({
    super.key,
    required this.icon,
    required this.title,
    required this.subtitle,
    this.primary = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    final borderColor =
        primary ? AppTheme.ink : AppTheme.ruleStrong;
    final bg = primary ? AppTheme.ink : Colors.transparent;

    return Opacity(
      opacity: enabled ? 1 : 0.45,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(3),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
          decoration: BoxDecoration(
            color: bg,
            border: Border.all(color: borderColor, width: 1.2),
            borderRadius: BorderRadius.circular(3),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                icon,
                size: 18,
                color: primary ? AppTheme.paper : AppTheme.ink,
              ),
              const SizedBox(height: 8),
              Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTheme.prose(
                  size: 12,
                  weight: FontWeight.w700,
                  color: primary ? AppTheme.paper : AppTheme.ink,
                ),
              ),
              const SizedBox(height: 1),
              Text(
                subtitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTheme.dataStyle(
                  size: 9.5,
                  color: primary
                      ? AppTheme.paper.withValues(alpha: 0.75)
                      : AppTheme.inkFaint,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Big recorded value for the stats line: mono number + small label under.
/// No card box; the numbers sit directly on the ruled paper.
class DataFigure extends StatelessWidget {
  final String value;
  final String label;

  const DataFigure({super.key, required this.value, required this.label});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          value,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppTheme.dataStyle(size: 17, color: AppTheme.ink),
        ),
        const SizedBox(height: 2),
        Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppTheme.prose(size: 10.5, color: AppTheme.inkFaint),
        ),
      ],
    );
  }
}

/// Label + value detail row used in profile/logbook panes.
class DetailRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;

  const DetailRow({
    super.key,
    required this.label,
    required this.value,
    this.icon = Icons.remove,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 108,
            child: Text(
              label,
              style: AppTheme.prose(size: 12, color: AppTheme.inkSoft),
            ),
          ),
          Expanded(
            child: Text(
              value,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: AppTheme.dataStyle(size: 12, color: AppTheme.ink),
            ),
          ),
        ],
      ),
    );
  }
}

/// Status palette adapter: legacy widgets pass a status string and receive
/// journal-appropriate colors. The stamp look replaces colored pills.
class StatusPalette {
  final Color bg;
  final Color fg;
  final Color border;
  const StatusPalette(this.bg, this.fg, this.border);
}

class StatusPill {
  static Color colorFor(String status) {
    switch (status) {
      case 'COMPLETED':
        return AppTheme.inkSoft;
      case 'CHECKED_IN':
        return AppTheme.stamp;
      case 'PENDING_LOGBOOK':
        return AppTheme.stampDeep;
      case 'PROCESSING':
        return AppTheme.stampDeep;
      case 'READY_REVIEW':
        return AppTheme.ink;
      case 'MANUAL_REVIEW':
        return AppTheme.stampDeep;
      case 'VOIDED':
        return AppTheme.inkFaint;
      case 'ACTIVE':
        return AppTheme.inkSoft;
      case 'ASSISTANT':
        return AppTheme.inkSoft;
      default:
        return AppTheme.inkFaint;
    }
  }

  static Widget forStatus(String status) {
    return Transform.rotate(
      angle: -0.04,
      child: AppTheme.stampBox(status, color: colorFor(status)),
    );
  }

  /// Legacy adapter: HistoryScreen calls StatusPill.palette(status) and
  /// reads .bg/.fg/.border. Mapped onto the journal language so the ledger
  /// rows and stamps stay consistent.
  static StatusPalette palette(String status) {
    final fg = colorFor(status);
    return StatusPalette(
      Colors.transparent,
      fg,
      fg.withValues(alpha: 0.55),
    );
  }

  static String labelFor(String status) => status;
}

/// Live elapsed-session counter, mono, ticking only when LiveTicker.enabled.
class LiveElapsedText extends StatefulWidget {
  final String fromIso;
  final TextStyle? style;

  const LiveElapsedText({super.key, required this.fromIso, this.style});

  @override
  State<LiveElapsedText> createState() => _LiveElapsedTextState();
}

class _LiveElapsedTextState extends State<LiveElapsedText> {
  @override
  void initState() {
    super.initState();
    if (LiveTicker.enabled) {
      LiveTicker.instance.addListener(_tick);
    }
  }

  @override
  void dispose() {
    if (LiveTicker.enabled) {
      LiveTicker.instance.removeListener(_tick);
    }
    super.dispose();
  }

  void _tick() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final elapsed = elapsedSince(widget.fromIso);
    final h = elapsed.inHours;
    final m = elapsed.inMinutes.remainder(60);
    final s = elapsed.inSeconds.remainder(60);
    final text =
        '${h.toString().padLeft(2, '0')}:${m.toString().padLeft(2, '0')}:${s.toString().padLeft(2, '0')}';

    return Text(
      text,
      maxLines: 1,
      style: (widget.style ?? AppTheme.dataStyle()).copyWith(
        fontFeatures: [const FontFeature.tabularFigures()],
      ),
    );
  }
}

/// Live wall clock, ticking only when LiveTicker.enabled.
class LiveClockText extends StatefulWidget {
  final TextStyle? style;

  const LiveClockText({super.key, this.style});

  @override
  State<LiveClockText> createState() => _LiveClockTextState();
}

class _LiveClockTextState extends State<LiveClockText> {
  @override
  void initState() {
    super.initState();
    if (LiveTicker.enabled) {
      LiveTicker.instance.addListener(_tick);
    }
  }

  @override
  void dispose() {
    if (LiveTicker.enabled) {
      LiveTicker.instance.removeListener(_tick);
    }
    super.dispose();
  }

  void _tick() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    return Text(
      witaNowClock(),
      maxLines: 1,
      style: (widget.style ?? AppTheme.dataStyle()).copyWith(
        fontFeatures: [const FontFeature.tabularFigures()],
      ),
    );
  }
}

// ---------------------------------------------------------------- helpers

String roleLabel(String role) {
  switch (role.toUpperCase()) {
    case 'ASSISTANT':
      return 'Asisten Lab';
    case 'ADMIN':
      return 'Administrator';
    case 'KOORDINATOR':
      return 'Koordinator';
    default:
      return role;
  }
}

/// Millimetre-paper strip used behind the masthead only. The grid is the
/// identity motif; it is confined to the header so the body stays a clean
/// ledger. Reason: grid everywhere is noise, grid at the masthead reads as
/// graph paper on the desk.
class GraphPaperBand extends StatelessWidget {
  final double height;
  final Widget? child;

  const GraphPaperBand({super.key, required this.height, this.child});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: height,
      width: double.infinity,
      child: CustomPaint(
        painter: _GraphPainter(AppTheme.rule),
        child: child,
      ),
    );
  }
}

class _GraphPainter extends CustomPainter {
  final Color color;
  _GraphPainter(this.color);

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1;
    const step = 14.0;
    for (double x = 0; x < size.width; x += step) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), paint);
    }
    for (double y = 0; y < size.height; y += step) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), paint);
    }
  }

  @override
  bool shouldRepaint(covariant _GraphPainter old) => old.color != color;
}
