import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/idempotency/pending_mutation_store.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/core/theme/app_theme.dart';
import 'package:mobile_flutter/features/attendance/attendance_repository.dart';
import 'package:mobile_flutter/features/attendance/dashboard_screen.dart';
import 'package:mobile_flutter/features/auth/auth_repository.dart';

const _profile = {
  'user_id': '018dc100-0000-7000-8000-000000000001',
  'nim': '20240101',
  'email': 'asisten@lab.ac.id',
  'full_name': 'Nurul Aisyah Ramadhani',
  'role': 'ASSISTANT',
  'status': 'ACTIVE',
};

Map<String, dynamic> _record({
  required String id,
  required String date,
  required String inIso,
  String? outIso,
  String? completedIso,
  required String status,
}) =>
    {
      'attendance_id': id,
      'user_id': '018dc100-0000-7000-8000-000000000001',
      'lab_id': '018dc100-0000-7000-8000-000000000099',
      'lab_code': 'LAB-RPL',
      'lab_name': 'Laboratorium Rekayasa Perangkat Lunak',
      'business_date': date,
      'checked_in_at': inIso,
      'checkout_scanned_at': outIso,
      'checked_out_at': outIso,
      'completed_at': completedIso,
      'status': status,
      'version': 3,
    };

class _Harness {
  late final ApiClient apiClient;
  late final AuthRepository authRepository;
  late final AttendanceRepository attendanceRepository;
  late final PendingMutationStore mutationStore;

  _Harness(String state) {
    final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/api/v1/attendance/current') {
        Map<String, dynamic>? attendance;
        Map<String, dynamic>? logbook;

        if (state == 'CHECKED_IN') {
          attendance = _record(
            id: 'a1',
            date: '2026-11-20',
            inIso: '2026-11-20T01:15:00.000Z',
            status: 'CHECKED_IN',
          );
        } else if (state == 'PENDING_LOGBOOK') {
          attendance = _record(
            id: 'a2',
            date: '2026-11-20',
            inIso: '2026-11-20T00:30:00.000Z',
            outIso: '2026-11-20T08:10:00.000Z',
            status: 'PENDING_LOGBOOK',
          );
          logbook = {
            'logbook_id': 'lb1',
            'attendance_id': 'a2',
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
          };
        }

        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'state': state,
              'attendance': attendance,
              'logbook': logbook,
              'last_completed_attendance': null,
            },
            'meta': {'request_id': 'r1'},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }

      if (path == '/api/v1/attendance/history') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'items': [
                _record(
                  id: 'h1',
                  date: '2026-11-18',
                  inIso: '2026-11-18T00:30:00.000Z',
                  outIso: '2026-11-18T04:30:00.000Z',
                  completedIso: '2026-11-18T04:35:00.000Z',
                  status: 'COMPLETED',
                ),
                _record(
                  id: 'h2',
                  date: '2026-11-15',
                  inIso: '2026-11-15T02:00:00.000Z',
                  outIso: '2026-11-15T06:45:00.000Z',
                  completedIso: '2026-11-15T06:50:00.000Z',
                  status: 'COMPLETED',
                ),
                _record(
                  id: 'h3',
                  date: '2026-11-12',
                  inIso: '2026-11-12T01:00:00.000Z',
                  outIso: '2026-11-12T03:20:00.000Z',
                  completedIso: '2026-11-12T03:25:00.000Z',
                  status: 'COMPLETED',
                ),
              ],
              'pagination': {
                'page': 1,
                'limit': 5,
                'total_items': 3,
                'total_pages': 1,
              },
            },
            'meta': {'request_id': 'r2'},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }

      return http.Response('', 404);
    });

    apiClient = ApiClient(config: config, httpClient: client);
    authRepository = AuthRepository(
      apiClient: apiClient,
      storage: InMemorySecureTokenStorage(),
      initialStatus: AuthUnauthenticated(),
    );
    mutationStore = PendingMutationStore(
      storage: InMemoryMutationStorageAdapter(),
    );
    attendanceRepository = AttendanceRepository(
      apiClient: apiClient,
      mutationStore: mutationStore,
    );
  }

  Future<void> signIn() async {
    await authRepository.storage.write(
      AuthRepository.keyAccessToken,
      'token',
    );
    await authRepository.storage.write(
      AuthRepository.keyUserProfile,
      jsonEncode(_profile),
    );
    await authRepository.restoreSession();
  }
}

Future<_Harness> _pumpDashboard(
  WidgetTester tester,
  String state,
) async {
  tester.view.physicalSize = const Size(1170, 2532);
  tester.view.devicePixelRatio = 3.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final harness = _Harness(state);
  await harness.signIn();

  await tester.pumpWidget(
    MaterialApp(
      theme: AppTheme.lightTheme,
      home: DashboardScreen(
        authRepository: harness.authRepository,
        attendanceRepository: harness.attendanceRepository,
        mutationStore: harness.mutationStore,
      ),
    ),
  );
  await tester.pumpAndSettle();

  return harness;
}

/// Public wrapper so golden tests can reuse the same mocked environment.
Future<void> pumpForGolden(WidgetTester tester, String state) async {
  await _pumpDashboard(tester, state);
}

void main() {
  testWidgets('home tab renders fully at phone size with no overflow',
      (tester) async {
    await _pumpDashboard(tester, 'NO_ACTIVE_ATTENDANCE');

    expect(tester.takeException(), isNull);
    expect(find.byKey(const ValueKey('scan_checkin_button')), findsOneWidget);
    expect(find.text('PERINTAH CEPAT'), findsOneWidget);
    expect(find.text('ENTRI TERAKHIR'), findsOneWidget);
    expect(find.text('Nurul Aisyah Ramadhani'), findsOneWidget);
    expect(find.text('Beranda'), findsOneWidget);
    expect(find.text('Logbook'), findsWidgets);

    expect(
      find.byType(Image),
      findsNothing,
      reason: 'no assets required',
    );
  });

  testWidgets('checked-in tab renders and stays scrollable', (tester) async {
    await _pumpDashboard(tester, 'CHECKED_IN');

    expect(tester.takeException(), isNull);
    expect(find.byKey(const ValueKey('checked_in_view')), findsOneWidget);
    expect(find.byKey(const ValueKey('scan_checkout_button')), findsOneWidget);
    expect(find.text('Laboratorium Rekayasa Perangkat Lunak'), findsWidgets);
  });

  testWidgets('pending logbook tab renders', (tester) async {
    await _pumpDashboard(tester, 'PENDING_LOGBOOK');

    expect(tester.takeException(), isNull);
    expect(find.byKey(const ValueKey('pending_logbook_view')), findsOneWidget);
    expect(find.byKey(const ValueKey('resume_logbook_button')), findsOneWidget);
  });

  testWidgets('every bottom navigation tab renders without overflow',
      (tester) async {
    await _pumpDashboard(tester, 'CHECKED_IN');

    for (final label in ['Riwayat', 'Logbook', 'Profil', 'Beranda']) {
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: 'tab $label overflowed');
    }
  });
}
