import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/idempotency/pending_mutation_store.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/features/attendance/attendance_models.dart';
import 'package:mobile_flutter/features/attendance/attendance_repository.dart';
import 'package:mobile_flutter/features/attendance/dashboard_screen.dart';
import 'package:mobile_flutter/features/attendance/history_screen.dart';
import 'package:mobile_flutter/features/attendance/qr_scan_screen.dart';
import 'package:mobile_flutter/features/attendance/qr_scanner_adapter.dart';
import 'package:mobile_flutter/features/auth/auth_repository.dart';
import 'package:mobile_flutter/features/logbook/audio_recorder_adapter.dart';
import 'package:mobile_flutter/features/logbook/audio_recorder_screen.dart';
import 'package:mobile_flutter/features/logbook/logbook_review_screen.dart';
import 'package:mobile_flutter/features/logbook/manual_fallback_screen.dart';
import 'package:mobile_flutter/features/logbook/processing_poll_screen.dart';

void main() {
  group('formatWitaTimestamp', () {
    test('converts server UTC ISO string to Asia/Makassar (UTC+8) display format', () {
      // 2026-11-19 04:30 UTC -> 2026-11-19 12:30 WITA
      final formatted = formatWitaTimestamp('2026-11-19T04:30:00.000Z');
      expect(formatted, equals('2026-11-19 12:30 WITA'));

      // 2026-11-19 16:45 UTC -> 2026-11-20 00:45 WITA (cross-midnight boundary)
      final formattedMidnight = formatWitaTimestamp('2026-11-19T16:45:00Z');
      expect(formattedMidnight, equals('2026-11-20 00:45 WITA'));
    });
  });

  group('DashboardScreen UX States', () {
    late AppConfig config;
    late InMemorySecureTokenStorage tokenStorage;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;
    late AuthRepository authRepository;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      tokenStorage = InMemorySecureTokenStorage();
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('renders NO_ACTIVE_ATTENDANCE state with scan check-in button', (tester) async {
      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/attendance/current') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'state': 'NO_ACTIVE_ATTENDANCE',
                'attendance': null,
                'logbook': null,
                'last_completed_attendance': null,
              },
              'meta': {'request_id': 'req-1'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      authRepository = AuthRepository(apiClient: apiClient, storage: tokenStorage);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: DashboardScreen(
            authRepository: authRepository,
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('no_active_attendance_view')), findsOneWidget);
      expect(find.byKey(const ValueKey('scan_checkin_button')), findsOneWidget);
      expect(find.text('Scan Check-In QR'), findsOneWidget);
    });

    testWidgets('renders CHECKED_IN state with WITA check-in time and scan checkout button', (tester) async {
      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/attendance/current') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'state': 'CHECKED_IN',
                'attendance': {
                  'attendance_id': '018dc100-0000-7000-8000-000000000010',
                  'user_id': '018dc100-0000-7000-8000-000000000001',
                  'lab_id': '018dc100-0000-7000-8000-000000000099',
                  'lab_code': 'LAB-RPL',
                  'lab_name': 'Laboratorium Rekayasa Perangkat Lunak',
                  'business_date': '2026-11-19',
                  'checked_in_at': '2026-11-19T01:15:00.000Z',
                  'checkout_scanned_at': null,
                  'checked_out_at': null,
                  'completed_at': null,
                  'status': 'CHECKED_IN',
                  'version': 1,
                },
                'logbook': null,
                'last_completed_attendance': null,
              },
              'meta': {'request_id': 'req-2'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      authRepository = AuthRepository(apiClient: apiClient, storage: tokenStorage);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: DashboardScreen(
            authRepository: authRepository,
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('checked_in_view')), findsOneWidget);
      expect(find.text('Laboratorium Rekayasa Perangkat Lunak'), findsOneWidget);
      // 01:15 UTC + 8 hours = 09:15 WITA
      expect(find.textContaining('2026-11-19 09:15 WITA'), findsOneWidget);
      expect(find.byKey(const ValueKey('scan_checkout_button')), findsOneWidget);
    });

    testWidgets('renders PENDING_LOGBOOK state and allows resuming logbook flow', (tester) async {
      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/attendance/current') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'state': 'PENDING_LOGBOOK',
                'attendance': {
                  'attendance_id': '018dc100-0000-7000-8000-000000000020',
                  'user_id': '018dc100-0000-7000-8000-000000000001',
                  'lab_id': '018dc100-0000-7000-8000-000000000099',
                  'lab_code': 'LAB-RPL',
                  'lab_name': 'Lab RPL',
                  'business_date': '2026-11-19',
                  'checked_in_at': '2026-11-19T01:00:00.000Z',
                  'checkout_scanned_at': '2026-11-19T05:00:00.000Z',
                  'checked_out_at': null,
                  'completed_at': null,
                  'status': 'PENDING_LOGBOOK',
                  'version': 2,
                },
                'logbook': {
                  'logbook_id': '018dc100-0000-7000-8000-000000000030',
                  'attendance_id': '018dc100-0000-7000-8000-000000000020',
                  'status': 'DRAFT',
                  'has_audio': false,
                  'audio_content_type': null,
                  'audio_size_bytes': null,
                  'raw_transcript': null,
                  'ai_formatted_text': null,
                  'final_text': null,
                  'source': null,
                  'confirmed_at': null,
                  'version': 1,
                },
                'last_completed_attendance': null,
              },
              'meta': {'request_id': 'req-3'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      authRepository = AuthRepository(apiClient: apiClient, storage: tokenStorage);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: DashboardScreen(
            authRepository: authRepository,
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('pending_logbook_view')), findsOneWidget);
      expect(find.byKey(const ValueKey('resume_logbook_button')), findsOneWidget);
    });
  });

  group('QrScanScreen & Idempotency Retry Guarantee', () {
    late AppConfig config;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('check-in 503 error retains exact same Idempotency-Key and shows retry banner', (tester) async {
      final capturedIdempotencyKeys = <String>[];
      var attempts = 0;

      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/attendance/check-in') {
          attempts++;
          final key = request.headers['Idempotency-Key'];
          if (key != null) capturedIdempotencyKeys.add(key);

          if (attempts == 1) {
            return http.Response(
              jsonEncode({
                'success': false,
                'error': {
                  'code': 'SHEETS_UPSTREAM_ERROR',
                  'message': 'Layanan Google Sheets sedang sibuk, silakan coba lagi',
                  'retryable': true,
                },
                'meta': {'request_id': 'err-1'},
              }),
              503,
              headers: {'content-type': 'application/json'},
            );
          } else {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'attendance_id': '018dc100-0000-7000-8000-000000000050',
                  'user_id': '018dc100-0000-7000-8000-000000000001',
                  'lab_id': '018dc100-0000-7000-8000-000000000099',
                  'lab_code': 'LAB-RPL',
                  'lab_name': 'Lab RPL',
                  'business_date': '2026-11-19',
                  'checked_in_at': '2026-11-19T02:00:00.000Z',
                  'checkout_scanned_at': null,
                  'checked_out_at': null,
                  'completed_at': null,
                  'status': 'CHECKED_IN',
                  'version': 1,
                },
                'meta': {'request_id': 'succ-1'},
              }),
              201,
              headers: {'content-type': 'application/json'},
            );
          }
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      final fakeScanner = FakeQrScannerAdapter();

      await tester.pumpWidget(
        MaterialApp(
          home: QrScanScreen(
            type: QrScanType.checkIn,
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
            scannerAdapter: fakeScanner,
          ),
        ),
      );

      await tester.pumpAndSettle();

      // Trigger QR scan
      fakeScanner.simulateScan('LAB-QR-PAYLOAD-001');
      await tester.pumpAndSettle();

      // Verify 503 error handled: Retry banner shown, UI in scan screen
      expect(find.byKey(const ValueKey('retry_banner')), findsOneWidget);
      expect(find.textContaining('Layanan Google Sheets sedang sibuk'), findsOneWidget);
      expect(find.byKey(const ValueKey('retry_button')), findsOneWidget);
      expect(capturedIdempotencyKeys.length, equals(1));

      // Tap Retry button
      await tester.tap(find.byKey(const ValueKey('retry_button')));
      await tester.pumpAndSettle();

      // Verify second attempt used identical Idempotency-Key
      expect(capturedIdempotencyKeys.length, equals(2));
      expect(capturedIdempotencyKeys[0], equals(capturedIdempotencyKeys[1]));
    });
  });

  group('AudioRecorderScreen Flow & Constraints', () {
    late AppConfig config;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('displays explicit AI consent banner, records audio, and uploads to processing', (tester) async {
      var uploadCalled = false;
      String? sentIdempotencyKey;

      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000077/audio') {
          uploadCalled = true;
          sentIdempotencyKey = request.headers['Idempotency-Key'];
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'logbook_id': '018dc100-0000-7000-8000-000000000077',
                'job_id': '018dc100-0000-7000-8000-000000000088',
                'status': 'PROCESSING',
                'audio_content_type': 'audio/m4a',
                'audio_size_bytes': 10240,
                'audio_sha256': 'mocksha256',
              },
              'meta': {'request_id': 'up-1'},
            }),
            202,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      final fakeRecorder = FakeAudioRecorderAdapter();

      await tester.pumpWidget(
        MaterialApp(
          home: AudioRecorderScreen(
            logbookId: '018dc100-0000-7000-8000-000000000077',
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
            recorderAdapter: fakeRecorder,
          ),
        ),
      );

      await tester.pumpAndSettle();

      // Check explicit AI consent banner
      expect(find.byKey(const ValueKey('ai_consent_banner')), findsOneWidget);
      expect(find.textContaining('kecerdasan buatan (AI)'), findsOneWidget);

      // Start recording
      expect(find.byKey(const ValueKey('record_button')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('record_button')));
      await tester.pump();

      expect(fakeRecorder.isRecording, isTrue);

      // Stop recording
      await tester.tap(find.byKey(const ValueKey('stop_button')));
      await tester.pumpAndSettle();

      expect(fakeRecorder.isRecording, isFalse);
      expect(find.byKey(const ValueKey('play_preview_button')), findsOneWidget);
      expect(find.byKey(const ValueKey('upload_audio_button')), findsOneWidget);

      // Upload audio
      await tester.tap(find.byKey(const ValueKey('upload_audio_button')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(uploadCalled, isTrue);
      expect(sentIdempotencyKey, isNotNull);
    });
  });

  group('ProcessingPollScreen & Review / Fallback Transitions', () {
    late AppConfig config;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('polls logbook and transitions to review screen on READY_REVIEW', (tester) async {
      var pollCount = 0;

      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000077') {
          pollCount++;
          if (pollCount < 2) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'logbook_id': '018dc100-0000-7000-8000-000000000077',
                  'attendance_id': '018dc100-0000-7000-8000-000000000020',
                  'status': 'PROCESSING',
                  'has_audio': true,
                  'audio_content_type': 'audio/m4a',
                  'audio_size_bytes': 10240,
                  'raw_transcript': null,
                  'ai_formatted_text': null,
                  'final_text': null,
                  'source': null,
                  'confirmed_at': null,
                  'version': 1,
                },
                'meta': {'request_id': 'poll-$pollCount'},
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          } else {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'logbook_id': '018dc100-0000-7000-8000-000000000077',
                  'attendance_id': '018dc100-0000-7000-8000-000000000020',
                  'status': 'READY_REVIEW',
                  'has_audio': true,
                  'audio_content_type': 'audio/m4a',
                  'audio_size_bytes': 10240,
                  'raw_transcript': 'Halo saya mendampingi praktikum jaringan di Lab RPL',
                  'ai_formatted_text': '- Mendampingi praktikum jaringan di Lab RPL\n- Mengonfigurasi router',
                  'final_text': null,
                  'source': 'AI_REVIEWED',
                  'confirmed_at': null,
                  'version': 2,
                },
                'meta': {'request_id': 'poll-$pollCount'},
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: ProcessingPollScreen(
            logbookId: '018dc100-0000-7000-8000-000000000077',
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
            pollInterval: const Duration(milliseconds: 100),
          ),
        ),
      );

      await tester.pump();
      expect(find.byKey(const ValueKey('polling_progress_indicator')), findsOneWidget);
      expect(find.byKey(const ValueKey('polling_counter')), findsOneWidget);

      // Advance timer for polling
      await tester.pump(const Duration(milliseconds: 150));
      await tester.pumpAndSettle();

      // Navigated to LogbookReviewScreen
      expect(find.byKey(const ValueKey('logbook_review_view')), findsOneWidget);
    });
  });

  group('LogbookReviewScreen Validation & Confirmation', () {
    late AppConfig config;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('requires acknowledgment checkbox before allowing confirm', (tester) async {
      var confirmCalled = false;

      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000077/confirm') {
          confirmCalled = true;
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'attendance_id': '018dc100-0000-7000-8000-000000000020',
                'logbook_id': '018dc100-0000-7000-8000-000000000077',
                'attendance_status': 'COMPLETED',
                'logbook_status': 'CONFIRMED',
                'source': 'AI_REVIEWED',
                'checked_out_at': '2026-11-19T05:00:00.000Z',
                'completed_at': '2026-11-19T05:05:00.000Z',
              },
              'meta': {'request_id': 'conf-1'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      final initialLogbook = LogbookDetail(
        logbookId: '018dc100-0000-7000-8000-000000000077',
        attendanceId: '018dc100-0000-7000-8000-000000000020',
        status: 'READY_REVIEW',
        hasAudio: true,
        rawTranscript: 'Transkrip mentah asisten',
        aiFormattedText: 'Logbook rapi terstruktur',
        version: 2,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: LogbookReviewScreen(
            logbookId: '018dc100-0000-7000-8000-000000000077',
            initialDetail: initialLogbook,
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Transkrip mentah asisten'), findsOneWidget);
      expect(find.byKey(const ValueKey('ai_formatted_field')), findsOneWidget);

      final confirmBtn = tester.widget<ElevatedButton>(find.byKey(const ValueKey('confirm_button')));
      expect(confirmBtn.onPressed, isNull); // Disabled until checked

      // Check the checkbox
      await tester.ensureVisible(find.byKey(const ValueKey('confirm_checkbox')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('confirm_checkbox')));
      await tester.pumpAndSettle();

      final confirmBtnEnabled = tester.widget<ElevatedButton>(find.byKey(const ValueKey('confirm_button')));
      expect(confirmBtnEnabled.onPressed, isNotNull); // Enabled

      // Tap confirm
      await tester.ensureVisible(find.byKey(const ValueKey('confirm_button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('confirm_button')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(confirmCalled, isTrue);
    });
  });

  group('ManualFallbackScreen Flow', () {
    late AppConfig config;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('submits manual fallback text and navigates forward', (tester) async {
      var fallbackSubmitted = false;

      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000077/manual-fallback') {
          fallbackSubmitted = true;
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['final_text'], equals('Kegiatan praktikum pembersihan lab'));
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'logbook_id': '018dc100-0000-7000-8000-000000000077',
                'status': 'MANUAL_REVIEW',
                'source': 'MANUAL_FALLBACK',
                'final_text': body['final_text'],
              },
              'meta': {'request_id': 'man-1'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: ManualFallbackScreen(
            logbookId: '018dc100-0000-7000-8000-000000000077',
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('manual_fallback_banner')), findsOneWidget);
      await tester.enterText(
        find.byKey(const ValueKey('manual_text_field')),
        'Kegiatan praktikum pembersihan lab',
      );
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const ValueKey('submit_manual_button')));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('submit_manual_button')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(fallbackSubmitted, isTrue);
    });

    testWidgets('Coba Lagi Proses AI calls POST /retry with Idempotency-Key and navigates to ProcessingPollScreen',
        (tester) async {
      var retryCalled = false;
      String? capturedIdempotencyKey;

      final mockClient = MockClient((request) async {
        if (request.method == 'POST' &&
            request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000078/retry') {
          retryCalled = true;
          capturedIdempotencyKey = request.headers['Idempotency-Key'];
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'logbook_id': '018dc100-0000-7000-8000-000000000078',
                'attendance_id': '018dc100-0000-7000-8000-000000000020',
                'status': 'PROCESSING',
                'has_audio': true,
                'source': 'AI_REVIEWED',
              },
              'meta': {'request_id': 'retry-1'},
            }),
            202,
            headers: {'content-type': 'application/json'},
          );
        }
        if (request.method == 'GET' &&
            request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000078') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'logbook_id': '018dc100-0000-7000-8000-000000000078',
                'attendance_id': '018dc100-0000-7000-8000-000000000020',
                'status': 'PROCESSING',
                'has_audio': true,
              },
              'meta': {'request_id': 'poll-1'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: ManualFallbackScreen(
            logbookId: '018dc100-0000-7000-8000-000000000078',
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
            audioAvailable: true,
            pollInterval: const Duration(hours: 1),
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('retry_ai_button')), findsOneWidget);
      expect(find.text('Coba Lagi Proses AI'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('retry_ai_button')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));

      expect(retryCalled, isTrue);
      expect(capturedIdempotencyKey, isNotNull);
      expect(capturedIdempotencyKey, isNotEmpty);
      expect(find.byType(ProcessingPollScreen), findsOneWidget);
    });

    testWidgets('Coba Lagi Proses AI displays server error message when audio is missing (422)',
        (tester) async {
      final mockClient = MockClient((request) async {
        if (request.method == 'POST' &&
            request.url.path == '/api/v1/logbooks/018dc100-0000-7000-8000-000000000079/retry') {
          return http.Response(
            jsonEncode({
              'success': false,
              'error': {
                'code': 'AUDIO_MISSING',
                'message': 'Rekaman audio tidak ditemukan. Silakan rekam ulang atau isi manual.',
                'retryable': false,
              },
              'meta': {'request_id': 'retry-err-1'},
            }),
            422,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: ManualFallbackScreen(
            logbookId: '018dc100-0000-7000-8000-000000000079',
            attendanceRepository: attendanceRepo,
            mutationStore: mutationStore,
            audioAvailable: true,
          ),
        ),
      );

      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('retry_ai_button')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(find.byKey(const ValueKey('manual_error_text')), findsOneWidget);
      expect(find.textContaining('Rekaman audio tidak ditemukan'), findsOneWidget);
    });
  });

  group('HistoryScreen Paginated Display', () {
    late AppConfig config;
    late InMemoryMutationStorageAdapter mutationStorage;
    late PendingMutationStore mutationStore;

    setUp(() {
      config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
      mutationStorage = InMemoryMutationStorageAdapter();
      mutationStore = PendingMutationStore(storage: mutationStorage);
    });

    testWidgets('renders attendance history list with formatted WITA timestamps', (tester) async {
      final mockClient = MockClient((request) async {
        if (request.url.path == '/api/v1/attendance/history') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'items': [
                  {
                    'attendance_id': '018dc100-0000-7000-8000-000000000091',
                    'user_id': '018dc100-0000-7000-8000-000000000001',
                    'lab_id': '018dc100-0000-7000-8000-000000000099',
                    'lab_code': 'LAB-RPL',
                    'lab_name': 'Lab Rekayasa Perangkat Lunak',
                    'business_date': '2026-11-18',
                    'checked_in_at': '2026-11-18T00:30:00.000Z',
                    'checkout_scanned_at': '2026-11-18T04:30:00.000Z',
                    'checked_out_at': '2026-11-18T04:30:00.000Z',
                    'completed_at': '2026-11-18T04:35:00.000Z',
                    'status': 'COMPLETED',
                    'version': 3,
                  }
                ],
                'pagination': {
                  'page': 1,
                  'limit': 20,
                  'total_items': 1,
                  'total_pages': 1,
                },
              },
              'meta': {'request_id': 'hist-1'},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('', 404);
      });

      final apiClient = ApiClient(config: config, httpClient: mockClient);
      final attendanceRepo = AttendanceRepository(
        apiClient: apiClient,
        mutationStore: mutationStore,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: HistoryScreen(
            attendanceRepository: attendanceRepo,
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Lab Rekayasa Perangkat Lunak'), findsOneWidget);
      // 00:30 UTC + 8 hours = 08:30 WITA
      expect(find.textContaining('2026-11-18 08:30 WITA'), findsOneWidget);
      expect(find.text('COMPLETED'), findsOneWidget);
    });
  });
}
