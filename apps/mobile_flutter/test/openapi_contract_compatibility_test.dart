import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/idempotency/pending_mutation_store.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/features/attendance/attendance_repository.dart';
import 'package:mobile_flutter/features/auth/auth_repository.dart';

/// Contract compatibility tests verifying that apps/mobile_flutter/ models,
/// repositories, headers, and status enums match contracts/openapi.yaml (v1.0.0).
void main() {
  group('OpenAPI 3.1 Contract Compatibility (contracts/openapi.yaml)', () {
    test('AppConfig accepts staging HTTPS URL in prod mode', () {
      final config = AppConfig(
        appEnv: 'prod',
        apiBaseUrl: 'https://staging.farming403.my.id',
      );
      expect(config.isProd, isTrue);
      expect(config.apiBaseUrl, equals('https://staging.farming403.my.id'));
    });

    test('Full assistant flow matches exact OpenAPI endpoints, headers, and response schemas', () async {
      final seenRequests = <String>[];
      final seenIdempotencyKeys = <String, String>{};
      int checkInAttempts = 0;

      final mockHttp = MockClient((request) async {
        final routeKey = '${request.method} ${request.url.path}';
        seenRequests.add(routeKey);

        final reqId = request.headers['X-Request-Id'] ?? '019a0000-0000-7000-8000-000000000000';
        final meta = {
          'request_id': reqId,
          'server_time': '2026-12-02T04:00:00.000Z',
          'instance_id': 'api-1',
        };

        if (routeKey == 'POST /api/v1/auth/login') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['login'], equals('24061001'));
          expect(body['password'], equals('asisten123'));
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'access_token': 'jwt-access-token',
                'refresh_token': 'jwt-refresh-token',
                'token_type': 'Bearer',
                'expires_in': 900,
                'user': {
                  'user_id': '019a0002-0000-7000-8000-000000000001',
                  'nim': '24061001',
                  'email': 'dinda.pratiwi@lab.ac.id',
                  'full_name': 'Dinda Pratiwi',
                  'role': 'ASSISTANT',
                  'status': 'ACTIVE',
                  'created_at': '2026-11-10T01:00:00.000Z',
                },
              },
              'meta': meta,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        // All subsequent requests require Bearer auth
        expect(request.headers['Authorization'], equals('Bearer jwt-access-token'));

        if (routeKey == 'POST /api/v1/attendance/check-in') {
          final idemKey = request.headers['Idempotency-Key'];
          expect(idemKey, isNotNull);
          checkInAttempts++;
          if (checkInAttempts == 1) {
            seenIdempotencyKeys['check-in-1'] = idemKey!;
            return http.Response(
              jsonEncode({
                'success': false,
                'error': {
                  'code': 'DB_UNAVAILABLE',
                  'message': 'Temporary failover',
                  'retryable': true,
                },
                'meta': meta,
              }),
              503,
              headers: {'content-type': 'application/json'},
            );
          }
          // Retry MUST reuse exact same Idempotency-Key
          expect(idemKey, equals(seenIdempotencyKeys['check-in-1']));
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['qr_payload'], equals('LABQR:v1:LAB-JAR:token'));
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'attendance_id': '019a0003-0000-7000-8000-000000000001',
                'user_id': '019a0002-0000-7000-8000-000000000001',
                'lab_id': '019a0001-0000-7000-8000-000000000001',
                'lab_code': 'LAB-JAR',
                'lab_name': 'Lab Jaringan',
                'business_date': '2026-12-02',
                'checked_in_at': '2026-12-02T01:00:00.000Z',
                'checkout_scanned_at': null,
                'checked_out_at': null,
                'completed_at': null,
                'status': 'CHECKED_IN',
                'version': 1,
              },
              'meta': {...meta, 'instance_id': 'api-2'},
            }),
            201,
            headers: {'content-type': 'application/json'},
          );
        }

        if (routeKey == 'POST /api/v1/attendance/019a0003-0000-7000-8000-000000000001/check-out') {
          expect(request.headers['Idempotency-Key'], isNotNull);
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'attendance_id': '019a0003-0000-7000-8000-000000000001',
                'logbook_id': '019a0004-0000-7000-8000-000000000001',
                'status': 'PENDING_LOGBOOK',
                'checkout_scanned_at': '2026-12-02T03:00:00.000Z',
                'logbook_status': 'DRAFT',
              },
              'meta': meta,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (routeKey == 'POST /api/v1/logbooks/019a0004-0000-7000-8000-000000000001/audio') {
          expect(request.headers['Idempotency-Key'], isNotNull);
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'logbook_id': '019a0004-0000-7000-8000-000000000001',
                'job_id': '019a0005-0000-7000-8000-000000000001',
                'status': 'PROCESSING',
                'audio_content_type': 'audio/mp4',
                'audio_size_bytes': 128,
                'audio_sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
                'stored_node': 'minio-1',
              },
              'meta': meta,
            }),
            202,
            headers: {'content-type': 'application/json'},
          );
        }

        if (routeKey == 'GET /api/v1/logbooks/019a0004-0000-7000-8000-000000000001') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'logbook_id': '019a0004-0000-7000-8000-000000000001',
                'attendance_id': '019a0003-0000-7000-8000-000000000001',
                'status': 'READY_REVIEW',
                'has_audio': true,
                'audio_content_type': 'audio/mp4',
                'audio_size_bytes': 128,
                'audio_sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
                'audio_primary_node': 'minio-1',
                'replicated_to_secondary': true,
                'raw_transcript': 'hari ini bantu praktikum jaringan konfigurasi vlan',
                'ai_formatted_text': '1. Mendampingi praktikum jaringan.\n2. Membantu konfigurasi VLAN.',
                'final_text': null,
                'source': 'AI_REVIEWED',
                'stt_provider': 'router_a',
                'formatter_provider': 'router_a',
                'confirmed_at': null,
                'version': 2,
                'job': {
                  'job_id': '019a0005-0000-7000-8000-000000000001',
                  'status': 'SUCCEEDED',
                  'attempts': 1,
                  'max_attempts': 5,
                  'provider_used': 'router_a',
                  'formatter_provider_used': 'router_a',
                },
              },
              'meta': meta,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (routeKey == 'POST /api/v1/logbooks/019a0004-0000-7000-8000-000000000001/confirm') {
          expect(request.headers['Idempotency-Key'], isNotNull);
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['acknowledged'], isTrue);
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'attendance_id': '019a0003-0000-7000-8000-000000000001',
                'logbook_id': '019a0004-0000-7000-8000-000000000001',
                'attendance_status': 'COMPLETED',
                'logbook_status': 'CONFIRMED',
                'source': 'AI_REVIEWED',
                'checked_out_at': '2026-12-02T03:00:00.000Z',
                'completed_at': '2026-12-02T03:05:30.000Z',
              },
              'meta': meta,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (routeKey == 'GET /api/v1/attendance/current') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'state': 'NO_ACTIVE_ATTENDANCE',
                'attendance': null,
                'logbook': null,
                'last_completed_attendance': {
                  'attendance_id': '019a0003-0000-7000-8000-000000000001',
                  'user_id': '019a0002-0000-7000-8000-000000000001',
                  'lab_id': '019a0001-0000-7000-8000-000000000001',
                  'lab_code': 'LAB-JAR',
                  'lab_name': 'Lab Jaringan',
                  'business_date': '2026-12-02',
                  'checked_in_at': '2026-12-02T01:00:00.000Z',
                  'checkout_scanned_at': '2026-12-02T03:00:00.000Z',
                  'checked_out_at': '2026-12-02T03:00:00.000Z',
                  'completed_at': '2026-12-02T03:05:30.000Z',
                  'status': 'COMPLETED',
                  'version': 3,
                },
              },
              'meta': meta,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        fail('Unexpected route: $routeKey');
      });

      final config = AppConfig(appEnv: 'prod', apiBaseUrl: 'https://staging.farming403.my.id');
      final apiClient = ApiClient(config: config, httpClient: mockHttp);
      final authRepo = AuthRepository(
        apiClient: apiClient,
        storage: InMemorySecureTokenStorage(),
      );
      final mutationStore = PendingMutationStore(storage: InMemoryMutationStorageAdapter());
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      // 1. Login by NIM
      await authRepo.login(login: '24061001', password: 'asisten123');
      expect(authRepo.state, isA<AuthAuthenticated>());

      // 2. Check-in fails with 503 first, then retries with identical Idempotency-Key
      await expectLater(
        attendanceRepo.checkIn('LABQR:v1:LAB-JAR:token'),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'statusCode', 503)),
      );
      final checkedIn = await attendanceRepo.checkIn('LABQR:v1:LAB-JAR:token');
      expect(checkedIn.status, equals('CHECKED_IN'));
      expect(checkedIn.labCode, equals('LAB-JAR'));

      // 3. Check-out -> PENDING_LOGBOOK
      final checkedOut = await attendanceRepo.checkOut(
        checkedIn.attendanceId,
        'LABQR:v1:LAB-JAR:token',
      );
      expect(checkedOut.status, equals('PENDING_LOGBOOK'));
      expect(checkedOut.logbookStatus, equals('DRAFT'));

      // 4. Upload M4A audio -> 202 PROCESSING
      final upload = await attendanceRepo.uploadAudio(
        checkedOut.logbookId,
        List<int>.filled(128, 0),
        12,
      );
      expect(upload.status, equals('PROCESSING'));
      expect(upload.audioContentType, equals('audio/mp4'));

      // 5. Poll logbook -> READY_REVIEW with raw_transcript separate from ai_formatted_text
      final detail = await attendanceRepo.getLogbook(checkedOut.logbookId);
      expect(detail.status, equals('READY_REVIEW'));
      expect(detail.rawTranscript, isNotNull);
      expect(detail.aiFormattedText, isNotNull);
      expect(detail.rawTranscript, isNot(equals(detail.aiFormattedText)));

      // 6. Confirm logbook -> COMPLETED with separate checked_out_at and completed_at
      final confirmed = await attendanceRepo.confirmLogbook(
        checkedOut.logbookId,
        finalText: '1. Mendampingi praktikum jaringan.\n2. Membantu konfigurasi VLAN.',
        acknowledged: true,
      );
      expect(confirmed.attendanceStatus, equals('COMPLETED'));
      expect(confirmed.logbookStatus, equals('CONFIRMED'));
      expect(confirmed.source, equals('AI_REVIEWED'));
      expect(confirmed.checkedOutAt, isNot(equals(confirmed.completedAt)));

      // 7. Current state -> NO_ACTIVE_ATTENDANCE with last_completed_attendance
      final current = await attendanceRepo.getCurrentAttendance();
      expect(current.state, equals('NO_ACTIVE_ATTENDANCE'));
      expect(current.lastCompletedAttendance?.status, equals('COMPLETED'));

      expect(seenRequests.length, equals(8));
    });

    test('Manual fallback returns full LogbookDetail with MANUAL_FALLBACK source', () async {
      final mockHttp = MockClient((request) async {
        expect(request.url.path, equals('/api/v1/logbooks/lb-manual-1/manual-fallback'));
        expect(request.headers['Idempotency-Key'], isNotNull);
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'logbook_id': 'lb-manual-1',
              'attendance_id': 'att-manual-1',
              'status': 'MANUAL_REVIEW',
              'has_audio': false,
              'raw_transcript': null,
              'ai_formatted_text': null,
              'final_text': 'Mendampingi praktikum basis data secara manual.',
              'source': 'MANUAL_FALLBACK',
              'version': 2,
            },
            'meta': {
              'request_id': request.headers['X-Request-Id'],
              'server_time': '2026-12-02T04:10:00.000Z',
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:8080');
      final apiClient = ApiClient(config: config, httpClient: mockHttp);
      final repo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: PendingMutationStore(storage: InMemoryMutationStorageAdapter()),
      );

      final result = await repo.submitManualFallback(
        'lb-manual-1',
        finalText: 'Mendampingi praktikum basis data secara manual.',
      );
      expect(result.attendanceId, equals('att-manual-1'));
      expect(result.status, equals('MANUAL_REVIEW'));
      expect(result.source, equals('MANUAL_FALLBACK'));
    });
  });
}
