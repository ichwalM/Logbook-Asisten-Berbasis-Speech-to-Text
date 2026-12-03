import 'package:flutter_test/flutter_test.dart';

import 'package:mobile_flutter/core/config/app_config.dart';
import 'package:mobile_flutter/core/idempotency/pending_mutation_store.dart';
import 'package:mobile_flutter/core/network/api_client.dart';
import 'package:mobile_flutter/features/attendance/attendance_repository.dart';
import 'package:mobile_flutter/features/auth/auth_repository.dart';
import 'package:mobile_flutter/main.dart';

void main() {
  testWidgets('AttendanceApp smoke test renders login screen when unauthenticated', (WidgetTester tester) async {
    final config = AppConfig(appEnv: 'dev', apiBaseUrl: 'http://localhost:3000');
    final apiClient = ApiClient(config: config);
    final storage = InMemorySecureTokenStorage();
    final authRepository = AuthRepository(apiClient: apiClient, storage: storage);
    final mutationStorage = InMemoryMutationStorageAdapter();
    final mutationStore = PendingMutationStore(storage: mutationStorage);
    final attendanceRepository = AttendanceRepository(
      apiClient: apiClient,
      mutationStore: mutationStore,
    );

    await tester.pumpWidget(
      AttendanceApp(
        authRepository: authRepository,
        attendanceRepository: attendanceRepository,
        mutationStore: mutationStore,
      ),
    );

    expect(find.text('Mon Assis'), findsOneWidget);
    expect(find.text('ICLABS'), findsOneWidget);
    expect(find.text('Masuk'), findsOneWidget);
  });
}
