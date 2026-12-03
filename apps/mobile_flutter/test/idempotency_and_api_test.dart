import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/idempotency/pending_mutation_store.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/core/util/uuid_v7.dart';

class MockTokenProvider implements AuthTokenProvider {
  String? accessToken;
  String? refreshToken;
  bool unauthenticatedCalled = false;

  MockTokenProvider({this.accessToken, this.refreshToken});

  @override
  Future<String?> getAccessToken() async => accessToken;

  @override
  Future<String?> getRefreshToken() async => refreshToken;

  @override
  Future<void> saveTokens({required String accessToken, required String refreshToken}) async {
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
  }

  @override
  Future<void> clearTokens() async {
    accessToken = null;
    refreshToken = null;
  }

  @override
  void onUnauthenticated() {
    unauthenticatedCalled = true;
  }
}

void main() {
  group('UuidV7 Generator', () {
    test('generates valid RFC 9562 UUIDv7 strings', () {
      final id = UuidV7.generate();
      expect(UuidV7.isValid(id), isTrue);

      // Verify version nibble is 7
      expect(id[14], equals('7'));

      // Verify variant is 8, 9, a, or b
      final variantChar = id[19].toLowerCase();
      expect(['8', '9', 'a', 'b'].contains(variantChar), isTrue);
    });

    test('generates time-ordered IDs when timestamps increase', () {
      final t1 = 1700000000000;
      final t2 = 1700000001000;

      final id1 = UuidV7.generate(t1);
      final id2 = UuidV7.generate(t2);

      expect(id1.compareTo(id2), lessThan(0));
    });
  });

  group('AppConfig', () {
    test('rejects http URLs when APP_ENV is prod', () {
      expect(
        () => AppConfig(appEnv: 'prod', apiBaseUrl: 'http://api.example.com'),
        throwsA(isA<ArgumentError>()),
      );
    });

    test('allows https URLs when APP_ENV is prod', () {
      final config = AppConfig(
        appEnv: 'prod',
        apiBaseUrl: 'https://api.example.com',
      );
      expect(config.isProd, isTrue);
      expect(config.apiBaseUrl, equals('https://api.example.com'));
    });

    test('allows local and emulator http URLs when APP_ENV is dev', () {
      final configDev1 = AppConfig(
        appEnv: 'dev',
        apiBaseUrl: 'http://10.0.2.2:3000',
      );
      expect(configDev1.isDev, isTrue);

      final configDev2 = AppConfig(
        appEnv: 'dev',
        apiBaseUrl: 'http://localhost:3000',
      );
      expect(configDev2.isDev, isTrue);

      final configDev3 = AppConfig(
        appEnv: 'dev',
        apiBaseUrl: 'http://192.168.1.50:3000',
      );
      expect(configDev3.isDev, isTrue);
    });
  });

  group('PendingMutationStore', () {
    late MutationStorageAdapter adapter;
    late PendingMutationStore store;

    setUp(() {
      adapter = InMemoryMutationStorageAdapter();
      store = PendingMutationStore(storage: adapter);
    });

    test('returns stable idempotency key for same scope and fingerprint across retries', () async {
      const scopeKey = 'attendance:checkin:user_123';
      const fingerprint = 'sha256-fingerprint-payload-alpha';

      final keyFirst = await store.getOrCreateKey(scopeKey, fingerprint);
      expect(UuidV7.isValid(keyFirst), isTrue);

      // Simulate network timeout or 503 retry
      final keyRetry = await store.getOrCreateKey(scopeKey, fingerprint);
      expect(keyRetry, equals(keyFirst));
    });

    test('throws IdempotencyScopeCollisionException when fingerprint changes for active scope', () async {
      const scopeKey = 'attendance:checkin:user_123';
      const fp1 = 'fingerprint-payload-1';
      const fp2 = 'fingerprint-payload-2';

      await store.getOrCreateKey(scopeKey, fp1);

      expect(
        () => store.getOrCreateKey(scopeKey, fp2),
        throwsA(isA<IdempotencyScopeCollisionException>()),
      );
    });

    test('clears key on authoritative server response and allows fresh key for next mutation', () async {
      const scopeKey = 'attendance:checkin:user_123';
      const fp1 = 'fingerprint-payload-1';
      const fp2 = 'fingerprint-payload-2';

      final key1 = await store.getOrCreateKey(scopeKey, fp1);
      expect(key1, isNotEmpty);

      // Server returns 201 Created -> clear key
      await store.clearKey(scopeKey);

      // Next mutation for same scope with new payload creates a fresh key
      final key2 = await store.getOrCreateKey(scopeKey, fp2);
      expect(key2, isNotEmpty);
      expect(key2, isNot(equals(key1)));
    });
  });

  group('ApiClient Canonical Envelopes & Network Resilience', () {
    test('unwraps canonical success response', () async {
      final mockClient = MockClient((request) async {
        expect(request.headers['X-Request-Id'], isNotNull);
        expect(UuidV7.isValid(request.headers['X-Request-Id']!), isTrue);

        final responseBody = {
          'success': true,
          'data': {'status': 'active'},
          'meta': {'request_id': request.headers['X-Request-Id']},
        };
        return http.Response(jsonEncode(responseBody), 200, headers: {
          'content-type': 'application/json',
        });
      });

      final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      final tokenProvider = MockTokenProvider(accessToken: 'initial-access-token');
      final client = ApiClient(
        config: config,
        httpClient: mockClient,
        tokenProvider: tokenProvider,
      );

      final result = await client.get('/api/v1/test');
      expect(result.data['status'], equals('active'));
    });

    test('throws ApiException on canonical error envelope', () async {
      final mockClient = MockClient((request) async {
        final responseBody = {
          'success': false,
          'error': {
            'code': 'LAB_MISMATCH',
            'message': 'Laboratory does not match QR code',
            'retryable': false,
          },
          'meta': {'request_id': request.headers['X-Request-Id']},
        };
        return http.Response(jsonEncode(responseBody), 422, headers: {
          'content-type': 'application/json',
        });
      });

      final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      final client = ApiClient(config: config, httpClient: mockClient);

      try {
        await client.get('/api/v1/attendance/check-in');
        fail('Expected ApiException');
      } on ApiException catch (e) {
        expect(e.code, equals('LAB_MISMATCH'));
        expect(e.statusCode, equals(422));
        expect(e.retryable, isFalse);
      }
    });

    test('refreshes token transparently on 401 AUTH_INVALID and retries original request', () async {
      var callCount = 0;
      var refreshCount = 0;

      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/auth/refresh') {
          refreshCount++;
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['refresh_token'], equals('valid-refresh-token'));

          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'access_token': 'new-access-token',
                'refresh_token': 'new-refresh-token',
                'token_type': 'Bearer',
                'expires_in': 900,
                'user': {
                  'user_id': '018dc100-0000-7000-8000-000000000001',
                  'nim': '12345678',
                  'email': 'user@example.com',
                  'full_name': 'Test User',
                  'role': 'ASSISTANT',
                  'status': 'ACTIVE',
                },
              },
              'meta': {'request_id': request.headers['X-Request-Id']},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        callCount++;
        if (callCount == 1) {
          // First attempt with old access token fails with 401
          expect(request.headers['Authorization'], equals('Bearer old-access-token'));
          expect(request.headers['Idempotency-Key'], equals('idem-key-123'));
          return http.Response(
            jsonEncode({
              'success': false,
              'error': {
                'code': 'AUTH_INVALID',
                'message': 'Token expired',
                'retryable': false,
              },
              'meta': {'request_id': request.headers['X-Request-Id']},
            }),
            401,
            headers: {'content-type': 'application/json'},
          );
        }

        // Retry with new access token must preserve Idempotency-Key
        expect(request.headers['Authorization'], equals('Bearer new-access-token'));
        expect(request.headers['Idempotency-Key'], equals('idem-key-123'));
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {'verified': true},
            'meta': {'request_id': request.headers['X-Request-Id']},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      final tokenProvider = MockTokenProvider(
        accessToken: 'old-access-token',
        refreshToken: 'valid-refresh-token',
      );
      final client = ApiClient(
        config: config,
        httpClient: mockClient,
        tokenProvider: tokenProvider,
      );

      final result = await client.post(
        '/api/v1/attendance/check-in',
        headers: {'Idempotency-Key': 'idem-key-123'},
        body: {'lab_id': 'lab-1'},
      );

      expect(callCount, equals(2));
      expect(refreshCount, equals(1));
      expect(tokenProvider.accessToken, equals('new-access-token'));
      expect(tokenProvider.refreshToken, equals('new-refresh-token'));
      expect(tokenProvider.unauthenticatedCalled, isFalse);
      expect(result.data['verified'], isTrue);
    });

    test('transitions to UNAUTHENTICATED when refresh fails without clearing mutation store', () async {
      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/auth/refresh') {
          return http.Response(
            jsonEncode({
              'success': false,
              'error': {
                'code': 'AUTH_INVALID',
                'message': 'Refresh token revoked',
                'retryable': false,
              },
              'meta': {'request_id': request.headers['X-Request-Id']},
            }),
            401,
            headers: {'content-type': 'application/json'},
          );
        }

        return http.Response(
          jsonEncode({
            'success': false,
            'error': {
              'code': 'AUTH_INVALID',
              'message': 'Access token expired',
              'retryable': false,
            },
            'meta': {'request_id': request.headers['X-Request-Id']},
          }),
          401,
          headers: {'content-type': 'application/json'},
        );
      });

      final mutationAdapter = InMemoryMutationStorageAdapter();
      final mutationStore = PendingMutationStore(storage: mutationAdapter);
      await mutationStore.getOrCreateKey('scope:1', 'fingerprint:abc');

      final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      final tokenProvider = MockTokenProvider(
        accessToken: 'expired-access',
        refreshToken: 'revoked-refresh',
      );
      final client = ApiClient(
        config: config,
        httpClient: mockClient,
        tokenProvider: tokenProvider,
      );

      try {
        await client.get('/api/v1/me');
        fail('Expected ApiException');
      } on ApiException catch (e) {
        expect(e.code, equals('AUTH_INVALID'));
      }

      expect(tokenProvider.unauthenticatedCalled, isTrue);

      // PendingMutationStore must NOT be cleared on auth failure
      final record = await mutationStore.getRecord('scope:1');
      expect(record, isNotNull);
      expect(record!.fingerprint, equals('fingerprint:abc'));
    });
  });
}
