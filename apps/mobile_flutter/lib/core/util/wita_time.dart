import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

/// Global switch for widgets that repaint on a periodic timer (live clock,
/// elapsed session counter).
///
/// Enabled from `main()` so the running app gets a ticking clock; left disabled
/// under widget tests so `pumpAndSettle` can reach a settled frame instead of
/// spinning on a 1-second timer forever.
class LiveTicker {
  LiveTicker._();

  static bool enabled = false;
  static Duration interval = const Duration(seconds: 1);

  /// Change notifier driven by a single periodic timer while enabled.
  /// Widgets listen instead of each owning a Timer, so enabling/disabling
  /// is one switch (test determinism).
  static final LiveTicker instance = LiveTicker._();
  final ValueNotifier<int> _notifier = ValueNotifier<int>(0);
  int _listenerCount = 0;
  bool _timerActive = false;

  void addListener(VoidCallback listener) {
    _notifier.addListener(listener);
    _listenerCount++;
    _ensureTimer();
  }

  void removeListener(VoidCallback listener) {
    _notifier.removeListener(listener);
    _listenerCount = math.max(0, _listenerCount - 1);
    if (_listenerCount == 0 && _timerActive) {
      _timer?.cancel();
      _timerActive = false;
    }
  }

  void notify() => _notifier.value++;

  Timer? _timer;
  void _ensureTimer() {
    if (!enabled || _timerActive || _listenerCount == 0) return;
    _timerActive = true;
    _timer = Timer.periodic(interval, (_) => notify());
  }
}

/// `HH:mm:ss` WITA wall clock right now.
String witaNowClock() {
  final wita = witaNow();
  return '${_two(wita.hour)}:${_two(wita.minute)}:${_two(wita.second)}';
}

/// `Jumat, 20 November 2026` for right now in WITA.
String witaNowDateLong() => formatWitaDateLong(witaNow());

/// Elapsed duration between a server timestamp and now.
Duration elapsedSince(String? fromIso) {
  final d = elapsedBetween(fromIso, null);
  return d ?? Duration.zero;
}

/// Current wall-clock time in Asia/Makassar (WITA, UTC+8).
DateTime witaNow() => DateTime.now().toUtc().add(const Duration(hours: 8));

String _two(int value) => value.toString().padLeft(2, '0');

const List<String> _dayNames = [
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
  'Minggu',
];

const List<String> _monthNames = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const List<String> _monthShort = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

/// `HH:mm` or `HH:mm:ss` for a WITA wall-clock [DateTime].
String formatWitaClock(DateTime wita, {bool withSeconds = false}) {
  final base = '${_two(wita.hour)}:${_two(wita.minute)}';
  return withSeconds ? '$base:${_two(wita.second)}' : base;
}

/// `HH:mm` (WITA) from a server UTC ISO timestamp, or `--:--` when unparsable.
String formatWitaHm(String? utcIso) {
  if (utcIso == null || utcIso.isEmpty) return '--:--';
  final parsed = DateTime.tryParse(utcIso);
  if (parsed == null) return '--:--';
  return formatWitaClock(parsed.toUtc().add(const Duration(hours: 8)));
}

/// `Jumat, 20 November 2026`
String formatWitaDateLong(DateTime wita) =>
    '${_dayNames[wita.weekday - 1]}, ${wita.day} ${_monthNames[wita.month - 1]} ${wita.year}';

/// `20 Nov 2026`
String formatWitaDateShort(DateTime wita) =>
    '${wita.day} ${_monthShort[wita.month - 1]} ${wita.year}';

/// `18 Nov 2026` from an OpenAPI `business_date` (`YYYY-MM-DD`) value.
String formatBusinessDate(String businessDate) {
  final parts = businessDate.split('-');
  if (parts.length != 3) return businessDate;
  final year = int.tryParse(parts[0]);
  final month = int.tryParse(parts[1]);
  final day = int.tryParse(parts[2]);
  if (year == null || month == null || day == null || month < 1 || month > 12) {
    return businessDate;
  }
  return '$day ${_monthShort[month - 1]} $year';
}

String greetingForHour(int hour) {
  if (hour < 11) return 'Selamat pagi';
  if (hour < 15) return 'Selamat siang';
  if (hour < 18) return 'Selamat sore';
  return 'Selamat malam';
}

/// Two-letter monogram derived from the assistant's full name.
String initialsOf(String name) {
  final parts = name
      .trim()
      .split(RegExp(r'\s+'))
      .where((part) => part.isNotEmpty)
      .toList();
  if (parts.isEmpty) return 'AL';
  if (parts.length == 1) return parts.first.substring(0, 1).toUpperCase();
  return (parts.first.substring(0, 1) + parts.last.substring(0, 1))
      .toUpperCase();
}

/// `2j 15m`, `45m`, `3j` — compact duration for stat tiles and badges.
String formatDurationShort(Duration duration) {
  if (duration.inMinutes <= 0) return '0m';
  final hours = duration.inHours;
  final minutes = duration.inMinutes % 60;
  if (hours == 0) return '${minutes}m';
  if (minutes == 0) return '${hours}j';
  return '${hours}j ${minutes}m';
}

/// Difference between two server timestamps. A null [toIso] means "now".
Duration? elapsedBetween(String? fromIso, [String? toIso]) {
  if (fromIso == null || fromIso.isEmpty) return null;
  final from = DateTime.tryParse(fromIso);
  if (from == null) return null;

  final DateTime to;
  if (toIso == null) {
    to = DateTime.now().toUtc();
  } else {
    final parsed = DateTime.tryParse(toIso);
    if (parsed == null) return null;
    to = parsed;
  }

  final diff = to.difference(from);
  return diff.isNegative ? Duration.zero : diff;
}
