import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'core/config/app_config.dart';
import 'core/idempotency/pending_mutation_store.dart';
import 'core/network/api_client.dart';
import 'core/theme/app_theme.dart';
import 'core/util/wita_time.dart';
import 'features/attendance/attendance_repository.dart';
import 'features/attendance/dashboard_screen.dart';
import 'features/attendance/qr_scanner_adapter.dart';
import 'features/auth/auth_repository.dart';
import 'features/auth/login_screen.dart';
import 'features/logbook/audio_recorder_adapter.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Live WITA clock and elapsed-session counters tick only in the real app.
  LiveTicker.enabled = true;

  GoogleFonts.config.allowRuntimeFetching = false;
  LicenseRegistry.addLicense(() async* {
    for (final family in ['Inter', 'PlayfairDisplay', 'RobotoMono']) {
      final license = await rootBundle.loadString('assets/fonts/$family-OFL.txt');
      yield LicenseEntryWithLineBreaks([family], license);
    }
  });

  // Load the bundled fonts before rendering the first frame.
  await GoogleFonts.pendingFonts([
    GoogleFonts.playfairDisplay(),
    GoogleFonts.inter(),
    GoogleFonts.robotoMono(),
  ]);

  final config = AppConfig.fromEnvironment();
  await config.loadStoredBaseUrl();

  final apiClient = ApiClient(config: config);
  final authRepository = AuthRepository(apiClient: apiClient);

  final prefs = await SharedPreferences.getInstance();
  final mutationStorage = SharedPreferencesMutationStorageAdapter(prefs);
  final mutationStore = PendingMutationStore(storage: mutationStorage);

  final attendanceRepository = AttendanceRepository(
    apiClient: apiClient,
    mutationStore: mutationStore,
  );

  await authRepository.restoreSession();

  runApp(
    AttendanceApp(
      authRepository: authRepository,
      attendanceRepository: attendanceRepository,
      mutationStore: mutationStore,
    ),
  );
}

/// Root application widget configuring routing between Login and Dashboard
/// based on authentication state.
class AttendanceApp extends StatelessWidget {
  final AuthRepository authRepository;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final QrScannerAdapter? scannerAdapter;
  final AudioRecorderAdapter? recorderAdapter;

  const AttendanceApp({
    super.key,
    required this.authRepository,
    required this.attendanceRepository,
    required this.mutationStore,
    this.scannerAdapter,
    this.recorderAdapter,
  });

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Mon Assis',
      theme: AppTheme.lightTheme,
      home: ValueListenableBuilder<AuthState>(
        valueListenable: authRepository.stateListenable,
        builder: (context, state, child) {
          if (state is AuthAuthenticated) {
            return DashboardScreen(
              authRepository: authRepository,
              attendanceRepository: attendanceRepository,
              mutationStore: mutationStore,
              scannerAdapter: scannerAdapter,
              recorderAdapter: recorderAdapter,
            );
          }

          return LoginScreen(
            authRepository: authRepository,
          );
        },
      ),
    );
  }
}
