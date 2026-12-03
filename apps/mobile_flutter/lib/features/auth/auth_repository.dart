import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/network/api_client.dart';

/// Secure token storage interface for mobile platform keychain/keystore.
abstract class SecureTokenStorage {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
  Future<void> clear();
}

/// In-memory token storage for testing without platform plugins.
class InMemorySecureTokenStorage implements SecureTokenStorage {
  final Map<String, String> _data = {};

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async {
    _data[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    _data.remove(key);
  }

  @override
  Future<void> clear() async {
    _data.clear();
  }
}

/// Production implementation backed by FlutterSecureStorage.
class FlutterSecureTokenStorage implements SecureTokenStorage {
  final FlutterSecureStorage _storage;

  FlutterSecureTokenStorage([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> write(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<void> delete(String key) => _storage.delete(key: key);

  @override
  Future<void> clear() => _storage.deleteAll();
}

/// User profile model conforming to OpenAPI UserProfile schema.
class UserProfile {
  final String userId;
  final String nim;
  final String email;
  final String fullName;
  final String role;
  final String status;

  UserProfile({
    required this.userId,
    required this.nim,
    required this.email,
    required this.fullName,
    required this.role,
    required this.status,
  });

  factory UserProfile.fromJson(Map<String, dynamic> json) => UserProfile(
        userId: json['user_id'] as String,
        nim: json['nim'] as String,
        email: json['email'] as String,
        fullName: json['full_name'] as String,
        role: json['role'] as String,
        status: json['status'] as String,
      );

  Map<String, dynamic> toJson() => {
        'user_id': userId,
        'nim': nim,
        'email': email,
        'full_name': fullName,
        'role': role,
        'status': status,
      };
}

/// Authentication state hierarchy.
sealed class AuthState {
  const AuthState();
}

class AuthUnauthenticated extends AuthState {
  const AuthUnauthenticated();
}

class AuthAuthenticating extends AuthState {
  const AuthAuthenticating();
}

class AuthAuthenticated extends AuthState {
  final UserProfile user;
  const AuthAuthenticated(this.user);
}

class AuthErrorState extends AuthState {
  final String message;
  final String? code;
  const AuthErrorState({required this.message, this.code});
}

/// Repository coordinating login, logout, token persistence, and session state.
class AuthRepository implements AuthTokenProvider {
  final ApiClient apiClient;
  final SecureTokenStorage storage;
  final ValueNotifier<AuthState> stateNotifier;

  static const String keyAccessToken = 'saa_access_token';
  static const String keyRefreshToken = 'saa_refresh_token';
  static const String keyUserProfile = 'saa_user_profile';

  AuthRepository({
    required this.apiClient,
    SecureTokenStorage? storage,
    AuthState initialStatus = const AuthUnauthenticated(),
  })  : storage = storage ?? FlutterSecureTokenStorage(),
        stateNotifier = ValueNotifier<AuthState>(initialStatus) {
    apiClient.setTokenProvider(this);
  }

  AuthState get state => stateNotifier.value;
  ValueListenable<AuthState> get stateListenable => stateNotifier;

  @override
  Future<String?> getAccessToken() async {
    return storage.read(keyAccessToken);
  }

  @override
  Future<String?> getRefreshToken() async {
    return storage.read(keyRefreshToken);
  }

  @override
  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
  }) async {
    await storage.write(keyAccessToken, accessToken);
    await storage.write(keyRefreshToken, refreshToken);
  }

  @override
  Future<void> clearTokens() async {
    await storage.delete(keyAccessToken);
    await storage.delete(keyRefreshToken);
  }

  @override
  void onUnauthenticated() {
    clearTokens();
    storage.delete(keyUserProfile);
    stateNotifier.value = const AuthUnauthenticated();
  }

  /// Attempts to restore previously persisted user session.
  Future<bool> restoreSession() async {
    final token = await getAccessToken();
    final profileJson = await storage.read(keyUserProfile);

    if (token != null && token.isNotEmpty && profileJson != null) {
      try {
        final decoded = jsonDecode(profileJson) as Map<String, dynamic>;
        final profile = UserProfile.fromJson(decoded);
        stateNotifier.value = AuthAuthenticated(profile);
        return true;
      } catch (_) {
        // Fall through to unauthenticated on corrupt local cache
      }
    }

    stateNotifier.value = const AuthUnauthenticated();
    return false;
  }

  /// Performs login using either email or NIM along with password.
  Future<void> login({
    required String login,
    required String password,
    String? deviceLabel,
  }) async {
    stateNotifier.value = const AuthAuthenticating();

    try {
      final payload = <String, dynamic>{
        'login': login.trim(),
        'password': password,
        if (deviceLabel != null && deviceLabel.isNotEmpty)
          'device_label': deviceLabel.trim(),
      };

      final response = await apiClient.post(
        '/api/v1/auth/login',
        body: payload,
      );

      final data = response.data as Map<String, dynamic>;
      final accessToken = data['access_token'] as String;
      final refreshToken = data['refresh_token'] as String;
      final userMap = data['user'] as Map<String, dynamic>;
      final userProfile = UserProfile.fromJson(userMap);

      await saveTokens(accessToken: accessToken, refreshToken: refreshToken);
      await storage.write(keyUserProfile, jsonEncode(userProfile.toJson()));

      stateNotifier.value = AuthAuthenticated(userProfile);
    } on ApiException catch (e) {
      stateNotifier.value = AuthErrorState(message: e.message, code: e.code);
      rethrow;
    } catch (e) {
      stateNotifier.value = AuthErrorState(
        message: 'Gagal menghubungi server: $e',
        code: 'NETWORK_ERROR',
      );
      rethrow;
    }
  }

  /// Logs out the user, revoking server refresh token if possible.
  Future<void> logout() async {
    final refreshToken = await getRefreshToken();
    if (refreshToken != null && refreshToken.isNotEmpty) {
      try {
        await apiClient.post(
          '/api/v1/auth/logout',
          body: {'refresh_token': refreshToken},
        );
      } catch (_) {
        // Ignore network errors on logout
      }
    }

    await clearTokens();
    await storage.delete(keyUserProfile);
    stateNotifier.value = const AuthUnauthenticated();
  }
}
