import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/features/auth/auth_repository.dart';
import 'package:mobile_flutter/features/auth/login_screen.dart';

void main() {
  group('AuthRepository', () {
    late AppConfig config;
    late InMemorySecureTokenStorage storage;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      storage = InMemorySecureTokenStorage();
    });

    test('login with email succeeds and persists credentials', () async {
      final mockClient = MockClient((request) async {
        expect(request.url.path, equals('/api/v1/auth/login'));
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['login'], equals('assistant@univ.ac.id'));
        expect(body['password'], equals('secret123'));

        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'access_token': 'jwt-access-token',
              'refresh_token': 'jwt-refresh-token',
              'token_type': 'Bearer',
              'expires_in': 900,
              'user': {
                'user_id': '018dc100-0000-7000-8000-000000000001',
                'nim': '2024101001',
                'email': 'assistant@univ.ac.id',
                'full_name': 'Ahmad Fauzi',
                'role': 'ASSISTANT',
                'status': 'ACTIVE',
              },
            },
            'meta': {'request_id': request.headers['X-Request-Id']},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      expect(repo.state, isA<AuthUnauthenticated>());

      await repo.login(
        login: 'assistant@univ.ac.id',
        password: 'secret123',
      );

      expect(repo.state, isA<AuthAuthenticated>());
      final authState = repo.state as AuthAuthenticated;
      expect(authState.user.email, equals('assistant@univ.ac.id'));
      expect(authState.user.nim, equals('2024101001'));
      expect(authState.user.role, equals('ASSISTANT'));

      expect(await storage.read(AuthRepository.keyAccessToken), equals('jwt-access-token'));
      expect(await storage.read(AuthRepository.keyRefreshToken), equals('jwt-refresh-token'));
    });

    test('login with NIM succeeds', () async {
      final mockClient = MockClient((request) async {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['login'], equals('2024101002'));

        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'access_token': 'jwt-access-nim',
              'refresh_token': 'jwt-refresh-nim',
              'token_type': 'Bearer',
              'expires_in': 900,
              'user': {
                'user_id': '018dc100-0000-7000-8000-000000000002',
                'nim': '2024101002',
                'email': 'siti@univ.ac.id',
                'full_name': 'Siti Rahma',
                'role': 'ASSISTANT',
                'status': 'ACTIVE',
              },
            },
            'meta': {'request_id': request.headers['X-Request-Id']},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      await repo.login(login: '2024101002', password: 'password456');
      expect(repo.state, isA<AuthAuthenticated>());
      final authState = repo.state as AuthAuthenticated;
      expect(authState.user.fullName, equals('Siti Rahma'));
    });

    test('login failure sets AuthErrorState', () async {
      final mockClient = MockClient((request) async {
        return http.Response(
          jsonEncode({
            'success': false,
            'error': {
              'code': 'AUTH_INVALID',
              'message': 'Kombinasi email/NIM dan kata sandi salah',
              'retryable': false,
            },
            'meta': {'request_id': request.headers['X-Request-Id']},
          }),
          401,
          headers: {'content-type': 'application/json'},
        );
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      try {
        await repo.login(login: 'wrong@univ.ac.id', password: 'wrong');
        fail('Expected exception');
      } catch (_) {
        // Expected
      }

      expect(repo.state, isA<AuthErrorState>());
      final err = repo.state as AuthErrorState;
      expect(err.code, equals('AUTH_INVALID'));
      expect(err.message, contains('kata sandi salah'));
    });

    test('logout revokes session and clears tokens', () async {
      var logoutCalled = false;
      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/auth/logout') {
          logoutCalled = true;
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {'revoked': true},
              'meta': {'request_id': request.headers['X-Request-Id']},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      await storage.write(AuthRepository.keyAccessToken, 'token');
      await storage.write(AuthRepository.keyRefreshToken, 'refresh');
      await storage.write(
        AuthRepository.keyUserProfile,
        jsonEncode({
          'user_id': 'id-1',
          'nim': '123',
          'email': 'a@b.com',
          'full_name': 'User',
          'role': 'ASSISTANT',
          'status': 'ACTIVE',
        }),
      );

      await repo.logout();

      expect(logoutCalled, isTrue);
      expect(await storage.read(AuthRepository.keyAccessToken), isNull);
      expect(await storage.read(AuthRepository.keyRefreshToken), isNull);
      expect(repo.state, isA<AuthUnauthenticated>());
    });

    test('restoreSession recovers authenticated state from storage', () async {
      final apiClient = ApiClient(config: config);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      await storage.write(AuthRepository.keyAccessToken, 'cached-token');
      await storage.write(AuthRepository.keyRefreshToken, 'cached-refresh');
      await storage.write(
        AuthRepository.keyUserProfile,
        jsonEncode({
          'user_id': '018dc100-0000-7000-8000-000000000003',
          'nim': '2024101003',
          'email': 'budi@univ.ac.id',
          'full_name': 'Budi Santoso',
          'role': 'ASSISTANT',
          'status': 'ACTIVE',
        }),
      );

      final restored = await repo.restoreSession();
      expect(restored, isTrue);
      expect(repo.state, isA<AuthAuthenticated>());
      final user = (repo.state as AuthAuthenticated).user;
      expect(user.fullName, equals('Budi Santoso'));
    });
  });

  group('LoginScreen Widget Tests', () {
    late AppConfig config;
    late InMemorySecureTokenStorage storage;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      storage = InMemorySecureTokenStorage();
    });

    testWidgets('renders inputs and validates empty form submission', (tester) async {
      final apiClient = ApiClient(config: config);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      await tester.pumpWidget(
        MaterialApp(
          home: LoginScreen(authRepository: repo),
        ),
      );

      expect(find.byKey(const ValueKey('login_field')), findsOneWidget);
      expect(find.byKey(const ValueKey('password_field')), findsOneWidget);
      expect(find.byKey(const ValueKey('login_button')), findsOneWidget);

      // Tap submit with empty fields
      await tester.tap(find.byKey(const ValueKey('login_button')));
      await tester.pumpAndSettle();

      expect(find.text('Email atau NIM wajib diisi'), findsOneWidget);
      expect(find.text('Kata sandi wajib diisi'), findsOneWidget);
    });

    testWidgets('displays error message when in AuthErrorState', (tester) async {
      final mockClient = MockClient((request) async {
        return http.Response(
          jsonEncode({
            'success': false,
            'error': {
              'code': 'AUTH_INVALID',
              'message': 'Kredensial tidak valid',
              'retryable': false,
            },
            'meta': {'request_id': request.headers['X-Request-Id']},
          }),
          401,
          headers: {'content-type': 'application/json'},
        );
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final repo = AuthRepository(apiClient: apiClient, storage: storage);

      await tester.pumpWidget(
        MaterialApp(
          home: LoginScreen(authRepository: repo),
        ),
      );

      await tester.enterText(
        find.byKey(const ValueKey('login_field')),
        'wrong@univ.ac.id',
      );
      await tester.enterText(
        find.byKey(const ValueKey('password_field')),
        'badpassword',
      );

      await tester.tap(find.byKey(const ValueKey('login_button')));
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('auth_error_text')), findsOneWidget);
      expect(find.text('Kredensial tidak valid'), findsOneWidget);
    });
  });
}
