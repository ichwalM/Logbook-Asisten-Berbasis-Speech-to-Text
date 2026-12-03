import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../util/uuid_v7.dart';

/// Pluggable storage adapter interface for pending mutation state.
abstract class MutationStorageAdapter {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
  Future<void> clear();
}

/// In-memory storage adapter for unit testing.
class InMemoryMutationStorageAdapter implements MutationStorageAdapter {
  final Map<String, String> _memory = {};

  @override
  Future<String?> read(String key) async => _memory[key];

  @override
  Future<void> write(String key, String value) async {
    _memory[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    _memory.remove(key);
  }

  @override
  Future<void> clear() async {
    _memory.clear();
  }
}

/// SharedPreferences storage adapter for production runtime persistence.
class SharedPreferencesMutationStorageAdapter implements MutationStorageAdapter {
  final SharedPreferences _prefs;
  final String prefix;

  SharedPreferencesMutationStorageAdapter(
    this._prefs, {
    this.prefix = 'saa_mutation_',
  });

  @override
  Future<String?> read(String key) async {
    return _prefs.getString('$prefix$key');
  }

  @override
  Future<void> write(String key, String value) async {
    await _prefs.setString('$prefix$key', value);
  }

  @override
  Future<void> delete(String key) async {
    await _prefs.remove('$prefix$key');
  }

  @override
  Future<void> clear() async {
    final matchingKeys =
        _prefs.getKeys().where((k) => k.startsWith(prefix)).toList();
    for (final k in matchingKeys) {
      await _prefs.remove(k);
    }
  }
}

/// Thrown when an active uncommitted mutation scope is invoked with a different payload.
class IdempotencyScopeCollisionException implements Exception {
  final String scopeKey;
  final String existingFingerprint;
  final String newFingerprint;

  IdempotencyScopeCollisionException({
    required this.scopeKey,
    required this.existingFingerprint,
    required this.newFingerprint,
  });

  @override
  String toString() =>
      'IdempotencyScopeCollisionException: Scope key "$scopeKey" already has uncommitted mutation with fingerprint "$existingFingerprint", cannot reuse with different fingerprint "$newFingerprint".';
}

/// Persistent record storing the idempotency key and its payload fingerprint.
class PendingMutationRecord {
  final String key;
  final String fingerprint;

  PendingMutationRecord({required this.key, required this.fingerprint});

  Map<String, dynamic> toJson() => {
    'key': key,
    'fingerprint': fingerprint,
  };

  factory PendingMutationRecord.fromJson(Map<String, dynamic> json) =>
      PendingMutationRecord(
        key: json['key'] as String,
        fingerprint: json['fingerprint'] as String,
      );
}

/// Calculates SHA-256 fingerprint for strings, maps, or objects.
String computePayloadFingerprint(dynamic payload) {
  final String serialized =
      payload is String ? payload : jsonEncode(payload);
  return sha256.convert(utf8.encode(serialized)).toString();
}

/// Manages client-side persistent idempotency keys for mutations.
class PendingMutationStore {
  final MutationStorageAdapter storage;
  final String Function()? keyGenerator;

  PendingMutationStore({
    required this.storage,
    this.keyGenerator,
  });

  /// Retrieves an existing idempotency key for [scopeKey] if fingerprint matches,
  /// or creates and stores a new UUIDv7 key.
  /// Throws [IdempotencyScopeCollisionException] if the fingerprint differs for an active scope.
  Future<String> getOrCreateKey(String scopeKey, String payloadFingerprint) async {
    final raw = await storage.read(scopeKey);
    if (raw != null) {
      try {
        final decoded = jsonDecode(raw) as Map<String, dynamic>;
        final record = PendingMutationRecord.fromJson(decoded);
        if (record.fingerprint != payloadFingerprint) {
          throw IdempotencyScopeCollisionException(
            scopeKey: scopeKey,
            existingFingerprint: record.fingerprint,
            newFingerprint: payloadFingerprint,
          );
        }
        return record.key;
      } on FormatException {
        // Fall through on corrupt format to recreate key
      }
    }

    final newKey = keyGenerator != null ? keyGenerator!() : UuidV7.generate();
    final newRecord = PendingMutationRecord(
      key: newKey,
      fingerprint: payloadFingerprint,
    );
    await storage.write(scopeKey, jsonEncode(newRecord.toJson()));
    return newKey;
  }

  /// Removes the persisted idempotency key upon authoritative server response (200, 201, 202).
  Future<void> clearKey(String scopeKey) async {
    await storage.delete(scopeKey);
  }

  /// Retrieves the persisted record for [scopeKey], if any.
  Future<PendingMutationRecord?> getRecord(String scopeKey) async {
    final raw = await storage.read(scopeKey);
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      return PendingMutationRecord.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }
}
