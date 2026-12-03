import 'dart:math';

/// Generates RFC 9562 compliant UUID version 7 strings.
class UuidV7 {
  static final Random _secureRandom = Random.secure();

  /// Generates a UUIDv7 string.
  /// If [timestampMs] is provided, uses it as unix_ts_ms; otherwise uses current UTC epoch ms.
  static String generate([int? timestampMs]) {
    final int ts = timestampMs ?? DateTime.now().toUtc().millisecondsSinceEpoch;

    // 48-bit timestamp in milliseconds
    final int ts48 = ts & 0xFFFFFFFFFFFF;
    final String timeHex = ts48.toRadixString(16).padLeft(12, '0');
    final String timeHigh = timeHex.substring(0, 8);
    final String timeMid = timeHex.substring(8, 12);

    // 12-bit random for rand_a
    final int randA = _secureRandom.nextInt(0x1000);
    final String timeHiAndVersion = '7${randA.toRadixString(16).padLeft(3, '0')}';

    // 2-bit variant 10 + 14-bit random for rand_b high
    final int varAndRandB = 0x8000 | (_secureRandom.nextInt(0x4000));
    final String clockSeq = varAndRandB.toRadixString(16).padLeft(4, '0');

    // 48-bit random for rand_b low
    final int nodeHigh = _secureRandom.nextInt(0x10000);
    final int nodeMid = _secureRandom.nextInt(0x10000);
    final int nodeLow = _secureRandom.nextInt(0x10000);
    final String node = nodeHigh.toRadixString(16).padLeft(4, '0') +
        nodeMid.toRadixString(16).padLeft(4, '0') +
        nodeLow.toRadixString(16).padLeft(4, '0');

    return '$timeHigh-$timeMid-$timeHiAndVersion-$clockSeq-$node'.toLowerCase();
  }

  /// Validates whether [uuid] is a valid RFC 9562 UUIDv7.
  static bool isValid(String uuid) {
    final RegExp regex = RegExp(
      r'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
      caseSensitive: false,
    );
    return regex.hasMatch(uuid);
  }
}
