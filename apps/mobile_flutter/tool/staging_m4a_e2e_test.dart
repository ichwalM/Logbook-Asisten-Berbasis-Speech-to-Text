import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/idempotency/pending_mutation_store.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/features/attendance/attendance_models.dart';
import 'package:mobile_flutter/features/attendance/attendance_repository.dart';
import 'package:mobile_flutter/features/auth/auth_repository.dart';

String _resolveAudioFixturePath() {
  final override = Platform.environment['STAGING_AUDIO_PATH']?.trim();
  if (override != null && override.isNotEmpty) {
    return override;
  }
  const candidates = [
    '../../tests/e2e/fixtures/sample-logbook.m4a',
    'tests/e2e/fixtures/sample-logbook.m4a',
  ];
  for (final candidate in candidates) {
    if (File(candidate).existsSync()) {
      return candidate;
    }
  }
  return candidates.first;
}

String _randomSuffix() {
  final rand = Random.secure();
  final n = rand.nextInt(0xFFFFFF);
  return n.toRadixString(16).padLeft(6, '0');
}

/// Real network Flutter E2E harness for Stage 3 test #7 ("Flutter Android M4A via 9Router A").
///
/// Uses apps/mobile_flutter's actual AppConfig, ApiClient, AuthRepository,
/// PendingMutationStore, and AttendanceRepository against a live HTTPS staging
/// (or local) API endpoint with tests/e2e/fixtures/sample-logbook.m4a.
///
/// Placed under tool/ so normal `flutter test` never runs or fails when staging is offline.
void main() {
  // Ensure dart:io uses real OS TCP/TLS sockets instead of TestHttpOverrides.
  HttpOverrides.global = null;

  const compileEnv = String.fromEnvironment('APP_ENV', defaultValue: '');
  const compileBaseUrl = String.fromEnvironment('API_BASE_URL', defaultValue: '');

  final appEnv = (Platform.environment['STAGING_APP_ENV'] ??
          (compileEnv.isNotEmpty ? compileEnv : 'prod'))
      .trim();
  final apiBaseUrl = (Platform.environment['STAGING_API_BASE_URL'] ??
          (compileBaseUrl.isNotEmpty
              ? compileBaseUrl
              : 'https://staging.farming403.my.id'))
      .trim()
      .replaceAll(RegExp(r'/+$'), '');

  final assistantLoginEnv =
      Platform.environment['STAGING_ASSISTANT_LOGIN']?.trim() ?? '';
  final assistantPasswordEnv =
      Platform.environment['STAGING_ASSISTANT_PASSWORD'] ?? '';
  final labQrPayloadEnv =
      Platform.environment['STAGING_LAB_QR_PAYLOAD']?.trim() ?? '';

  final adminLoginEnv = Platform.environment['STAGING_ADMIN_LOGIN']?.trim() ?? '';
  final adminPasswordEnv = Platform.environment['STAGING_ADMIN_PASSWORD'] ?? '';

  final pollTimeoutSec = int.tryParse(
        Platform.environment['STAGING_POLL_TIMEOUT_SEC']?.trim() ?? '',
      ) ??
      150;

  final explicitEnable = Platform.environment['RUN_STAGING_E2E'] == '1' ||
      const bool.fromEnvironment('RUN_STAGING_E2E', defaultValue: false);
  final hasCredentials =
      (assistantLoginEnv.isNotEmpty && assistantPasswordEnv.isNotEmpty) ||
          (adminLoginEnv.isNotEmpty && adminPasswordEnv.isNotEmpty);
  final shouldRun = explicitEnable || hasCredentials;

  test('Flutter live E2E: login, QR check-in/out, M4A upload, STT review, confirm', () async {
    final config = AppConfig(appEnv: appEnv, apiBaseUrl: apiBaseUrl);
    if (config.isProd) {
      expect(Uri.parse(config.apiBaseUrl).scheme, equals('https'));
    }

    if (compileEnv.isNotEmpty && compileBaseUrl.isNotEmpty) {
      final envConfig = AppConfig.fromEnvironment();
      expect(envConfig.apiBaseUrl, equals(config.apiBaseUrl));
    }

    final audioPath = _resolveAudioFixturePath();
    final audioFile = File(audioPath);
    expect(
      audioFile.existsSync(),
      isTrue,
      reason: 'Sample M4A fixture not found at $audioPath',
    );
    final audioBytes = await audioFile.readAsBytes();
    final expectedSha256 = sha256.convert(audioBytes).toString();
    expect(audioBytes.length, greaterThan(1000));

    // 1. Health check via ApiClient
    final probeClient = ApiClient(config: config);
    final healthResp = await probeClient.get('/api/v1/health');
    final healthMap = healthResp.data as Map<String, dynamic>;
    expect(healthMap['db'], equals('ok'));
    // ignore: avoid_print
    print(
      '[flutter-e2e] health ok: url=${config.apiBaseUrl} env=${config.appEnv} '
      'instance=${healthMap['instance_id']} db=${healthMap['db']}',
    );

    // 2. Resolve assistant credentials and active lab QR payload
    String assistantLogin = assistantLoginEnv;
    String assistantPassword = assistantPasswordEnv;
    String labQrPayload = labQrPayloadEnv;
    String? ephemeralUserId;

    ApiClient? adminClient;
    if (adminLoginEnv.isNotEmpty && adminPasswordEnv.isNotEmpty) {
      adminClient = ApiClient(config: config);
      final adminAuth = AuthRepository(
        apiClient: adminClient,
        storage: InMemorySecureTokenStorage(),
      );
      await adminAuth.login(login: adminLoginEnv, password: adminPasswordEnv);
      expect(adminAuth.state, isA<AuthAuthenticated>());

      if (labQrPayload.isEmpty) {
        final labsResp = await adminClient.get('/api/v1/admin/laboratories?status=ACTIVE&limit=20');
        final labsData = labsResp.data as Map<String, dynamic>;
        final items = labsData['items'] as List<dynamic>? ?? const [];
        if (items.isNotEmpty) {
          final firstLab = items.first as Map<String, dynamic>;
          labQrPayload = firstLab['qr_payload'] as String;
        } else {
          final suffix = _randomSuffix();
          final createdLab = await adminClient.post(
            '/api/v1/admin/laboratories',
            body: {
              'lab_code': 'LAB-FL-$suffix',
              'name': 'Lab Flutter E2E $suffix',
              'room': 'Ruang Uji',
            },
          );
          final createdMap = createdLab.data as Map<String, dynamic>;
          labQrPayload = createdMap['qr_payload'] as String;
        }
      }

      if (assistantLogin.isEmpty || assistantPassword.isEmpty) {
        final suffix = _randomSuffix();
        final generatedNim = 'FL${DateTime.now().millisecondsSinceEpoch % 100000000}$suffix'.substring(0, 12);
        final generatedEmail = 'flutter.e2e.$suffix@lab.example.edu';
        final generatedPassword = 'FlTest#${suffix}99!';
        final createdUserResp = await adminClient.post(
          '/api/v1/admin/users',
          body: {
            'nim': generatedNim,
            'email': generatedEmail,
            'full_name': 'Flutter Staging E2E $suffix',
            'password': generatedPassword,
            'role': 'ASSISTANT',
          },
        );
        final createdUserMap = createdUserResp.data as Map<String, dynamic>;
        ephemeralUserId = createdUserMap['user_id'] as String?;
        assistantLogin = generatedEmail;
        assistantPassword = generatedPassword;
        // ignore: avoid_print
        print('[flutter-e2e] provisioned ephemeral assistant nim=$generatedNim email=$generatedEmail');
      }
    }

    expect(
      assistantLogin.isNotEmpty && assistantPassword.isNotEmpty,
      isTrue,
      reason:
          'Set STAGING_ASSISTANT_LOGIN + STAGING_ASSISTANT_PASSWORD (or STAGING_ADMIN_LOGIN + STAGING_ADMIN_PASSWORD).',
    );
    expect(
      labQrPayload.isNotEmpty,
      isTrue,
      reason: 'Set STAGING_LAB_QR_PAYLOAD (or STAGING_ADMIN_LOGIN + STAGING_ADMIN_PASSWORD to auto-discover).',
    );

    // 3. Assistant login using Flutter AuthRepository
    final apiClient = ApiClient(config: config);
    final authRepo = AuthRepository(
      apiClient: apiClient,
      storage: InMemorySecureTokenStorage(),
    );
    final mutationStore = PendingMutationStore(
      storage: InMemoryMutationStorageAdapter(),
    );
    final attendanceRepo = AttendanceRepository(
      apiClient: apiClient,
      mutationStore: mutationStore,
    );

    await authRepo.login(
      login: assistantLogin,
      password: assistantPassword,
      deviceLabel: 'flutter-staging-e2e',
    );
    expect(authRepo.state, isA<AuthAuthenticated>());
    final user = (authRepo.state as AuthAuthenticated).user;
    // ignore: avoid_print
    print('[flutter-e2e] assistant logged in: user_id=${user.userId} role=${user.role}');

    // 4. Verify initial state is NO_ACTIVE_ATTENDANCE
    final initialState = await attendanceRepo.getCurrentAttendance();
    expect(
      initialState.state,
      equals('NO_ACTIVE_ATTENDANCE'),
      reason: 'Assistant already has active state=${initialState.state} '
          'attendance=${initialState.attendance?.attendanceId}',
    );

    // 5. QR Check-in
    final checkedIn = await attendanceRepo.checkIn(labQrPayload);
    expect(checkedIn.status, equals('CHECKED_IN'));
    expect(checkedIn.attendanceId, isNotEmpty);
    // ignore: avoid_print
    print(
      '[flutter-e2e] check-in ok: attendance_id=${checkedIn.attendanceId} '
      'lab=${checkedIn.labCode} checked_in_at=${checkedIn.checkedInAt}',
    );

    // 6. QR Check-out with same lab QR -> PENDING_LOGBOOK
    final checkedOut = await attendanceRepo.checkOut(
      checkedIn.attendanceId,
      labQrPayload,
    );
    expect(checkedOut.status, equals('PENDING_LOGBOOK'));
    expect(checkedOut.logbookStatus, equals('DRAFT'));
    expect(checkedOut.logbookId, isNotEmpty);
    // ignore: avoid_print
    print(
      '[flutter-e2e] check-out ok: logbook_id=${checkedOut.logbookId} '
      'checkout_scanned_at=${checkedOut.checkoutScannedAt}',
    );

    // 7. Upload M4A audio via AttendanceRepository.uploadAudio
    final uploadResult = await attendanceRepo.uploadAudio(
      checkedOut.logbookId,
      audioBytes,
      12,
    );
    expect(uploadResult.logbookId, equals(checkedOut.logbookId));
    expect(uploadResult.status, equals('PROCESSING'));
    expect(uploadResult.audioContentType, equals('audio/mp4'));
    expect(uploadResult.audioSizeBytes, equals(audioBytes.length));
    expect(uploadResult.audioSha256, equals(expectedSha256));
    // ignore: avoid_print
    print(
      '[flutter-e2e] M4A upload ok: job_id=${uploadResult.jobId} '
      'bytes=${uploadResult.audioSizeBytes} sha256=${uploadResult.audioSha256}',
    );

    // 8. Poll logbook until READY_REVIEW
    final deadline = DateTime.now().add(Duration(seconds: pollTimeoutSec));
    LogbookDetail? detail;
    while (DateTime.now().isBefore(deadline)) {
      detail = await attendanceRepo.getLogbook(checkedOut.logbookId);
      if (detail.status == 'READY_REVIEW') {
        break;
      }
      if (detail.status == 'MANUAL_REVIEW') {
        fail(
          'Logbook entered MANUAL_REVIEW instead of READY_REVIEW (STT/formatter pipeline failed). '
          'logbook_id=${detail.logbookId}',
        );
      }
      await Future<void>.delayed(const Duration(seconds: 2));
    }

    expect(detail, isNotNull);
    expect(
      detail!.status,
      equals('READY_REVIEW'),
      reason: 'Timed out after ${pollTimeoutSec}s waiting for READY_REVIEW (last=${detail.status})',
    );
    expect(detail.rawTranscript, isNotNull);
    expect(detail.rawTranscript!.trim(), isNotEmpty);
    expect(detail.aiFormattedText, isNotNull);
    expect(detail.aiFormattedText!.trim(), isNotEmpty);
    expect(detail.rawTranscript, isNot(equals(detail.aiFormattedText)));

    // Inspect raw JSON response as well to report non-secret stt/formatter provider metadata
    final rawLogbookResp = await apiClient.get('/api/v1/logbooks/${checkedOut.logbookId}');
    final rawLogbookMap = rawLogbookResp.data as Map<String, dynamic>;
    // ignore: avoid_print
    print(
      '[flutter-e2e] STT + formatter ready: stt_provider=${rawLogbookMap['stt_provider']} '
      'formatter_provider=${rawLogbookMap['formatter_provider']} '
      'raw_len=${detail.rawTranscript!.length} ai_len=${detail.aiFormattedText!.length}',
    );

    // 9. Assistant edits draft slightly and confirms
    final editedFinalText =
        '${detail.aiFormattedText!.trim()}\n- Diverifikasi via Flutter E2E harness.';
    final confirmed = await attendanceRepo.confirmLogbook(
      checkedOut.logbookId,
      finalText: editedFinalText,
      acknowledged: true,
    );
    expect(confirmed.attendanceStatus, equals('COMPLETED'));
    expect(confirmed.logbookStatus, equals('CONFIRMED'));
    expect(confirmed.source, equals('AI_REVIEWED'));
    expect(confirmed.checkedOutAt, equals(checkedOut.checkoutScannedAt));
    expect(confirmed.completedAt, isNot(equals(confirmed.checkedOutAt)));
    // ignore: avoid_print
    print(
      '[flutter-e2e] confirm ok: attendance_status=${confirmed.attendanceStatus} '
      'source=${confirmed.source} checked_out_at=${confirmed.checkedOutAt} '
      'completed_at=${confirmed.completedAt}',
    );

    // 10. Verify post-confirm current session and history
    final afterState = await attendanceRepo.getCurrentAttendance();
    expect(afterState.state, equals('NO_ACTIVE_ATTENDANCE'));
    expect(afterState.lastCompletedAttendance?.attendanceId, equals(checkedIn.attendanceId));
    expect(afterState.lastCompletedAttendance?.status, equals('COMPLETED'));

    final history = await attendanceRepo.getHistory(page: 1, limit: 10);
    expect(
      history.items.any((r) => r.attendanceId == checkedIn.attendanceId && r.status == 'COMPLETED'),
      isTrue,
    );

    // 11. Verify raw_transcript & ai_formatted_text were preserved untouched separately from final_text
    final postConfirmDetail = await attendanceRepo.getLogbook(checkedOut.logbookId);
    expect(postConfirmDetail.rawTranscript, equals(detail.rawTranscript));
    expect(postConfirmDetail.aiFormattedText, equals(detail.aiFormattedText));
    expect(postConfirmDetail.finalText, equals(editedFinalText));

    // 12. Optional admin private-audio SHA-256 verification if admin credentials were supplied
    if (adminClient != null) {
      final adminLbResp = await adminClient.get('/api/v1/admin/logbooks/${checkedOut.logbookId}');
      final adminLb = adminLbResp.data as Map<String, dynamic>;
      expect(adminLb['raw_transcript'], equals(detail.rawTranscript));
      expect(adminLb['final_text'], equals(editedFinalText));
      expect(adminLb['audio_sha256'], equals(expectedSha256));

      final audioUri = Uri.parse('${config.apiBaseUrl}/api/v1/admin/logbooks/${checkedOut.logbookId}/audio');
      final adminAccessToken = await adminClient.tokenProvider!.getAccessToken();
      final httpClient = HttpClient();
      try {
        final req = await httpClient.getUrl(audioUri);
        req.headers.set('Authorization', 'Bearer $adminAccessToken');
        final res = await req.close();
        expect(res.statusCode, equals(200));
        final downloadedBytes = await res.fold<List<int>>(<int>[], (acc, chunk) => acc..addAll(chunk));
        expect(sha256.convert(downloadedBytes).toString(), equals(expectedSha256));
      } finally {
        httpClient.close(force: true);
      }
      // ignore: avoid_print
      print('[flutter-e2e] admin logbook + private audio SHA-256 verified');

      if (Platform.environment['STAGING_DISABLE_EPHEMERAL'] == '1' &&
          ephemeralUserId != null) {
        final patchClient = HttpClient();
        try {
          final patchReq = await patchClient.openUrl(
            'PATCH',
            Uri.parse('${config.apiBaseUrl}/api/v1/admin/users/$ephemeralUserId'),
          );
          patchReq.headers.set('Authorization', 'Bearer $adminAccessToken');
          patchReq.headers.set('Content-Type', 'application/json');
          patchReq.write(jsonEncode({'status': 'DISABLED'}));
          final patchRes = await patchReq.close();
          await patchRes.drain<void>();
          expect(patchRes.statusCode, equals(200));
          // ignore: avoid_print
          print('[flutter-e2e] disabled ephemeral assistant user_id=$ephemeralUserId');
        } finally {
          patchClient.close(force: true);
        }
      }
    }

    await authRepo.logout();
    // ignore: avoid_print
    print(jsonEncode({
      'ok': true,
      'api_base_url': config.apiBaseUrl,
      'app_env': config.appEnv,
      'attendance_id': checkedIn.attendanceId,
      'logbook_id': checkedOut.logbookId,
      'audio_sha256': expectedSha256,
      'stt_provider': rawLogbookMap['stt_provider'],
      'formatter_provider': rawLogbookMap['formatter_provider'],
    }));
  },
      timeout: Timeout(Duration(seconds: pollTimeoutSec + 60)),
      skip: shouldRun
          ? false
          : 'Opt-in live E2E test: set STAGING_ADMIN_LOGIN+STAGING_ADMIN_PASSWORD or STAGING_ASSISTANT_LOGIN+STAGING_ASSISTANT_PASSWORD+STAGING_LAB_QR_PAYLOAD');
}
