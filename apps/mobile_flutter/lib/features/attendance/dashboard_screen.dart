import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/location/location_adapter.dart';
import '../../core/theme/app_theme.dart';
import '../../core/util/wita_time.dart';
import '../auth/auth_repository.dart';
import '../logbook/audio_recorder_adapter.dart';
import '../logbook/audio_recorder_screen.dart';
import '../logbook/logbook_review_screen.dart';
import '../logbook/manual_fallback_screen.dart';
import '../logbook/processing_poll_screen.dart';
import 'attendance_models.dart';
import 'attendance_repository.dart';
import 'dashboard_widgets.dart';
import 'history_screen.dart';
import 'qr_scan_screen.dart';
import 'qr_scanner_adapter.dart';

/// Main application shell in the "lab journal" language: a ruled paper
/// ledger with a masthead, the session entry as the focal element, quick
/// actions, recorded figures, and a four-tab navigation rail.
///
/// Hierarchy: the current session entry is the one focal point per screen.
/// Everything else defers: quick actions as squared tiles, activity as
/// ledger rows separated by hairlines (no cards).
class DashboardScreen extends StatefulWidget {
  final AuthRepository authRepository;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final QrScannerAdapter? scannerAdapter;
  final AudioRecorderAdapter? recorderAdapter;
  final LocationAdapter? locationAdapter;

  const DashboardScreen({
    super.key,
    required this.authRepository,
    required this.attendanceRepository,
    required this.mutationStore,
    this.scannerAdapter,
    this.recorderAdapter,
    this.locationAdapter,
  });

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  static const int _tabHome = 0;
  static const int _tabHistory = 1;
  static const int _tabLogbook = 2;
  static const int _tabProfile = 3;

  int _tabIndex = _tabHome;
  final Set<int> _visitedTabs = {_tabHome};

  bool _isLoading = true;
  String? _errorMessage;
  CurrentAttendanceResponse? _currentSession;

  List<AttendanceRecord> _recentRecords = const [];
  bool _isHistoryLoading = false;

  @override
  void initState() {
    super.initState();
    _loadCurrentAttendance();
    _loadRecentRecords();
  }

  Future<void> _loadCurrentAttendance() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final session = await widget.attendanceRepository.getCurrentAttendance();
      if (mounted) {
        setState(() {
          _currentSession = session;
          _isLoading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal memuat status kehadiran: $e';
          _isLoading = false;
        });
      }
    }
  }

  /// Best-effort fetch powering the recorded figures and ledger rows.
  /// Failures stay silent: an unreachable history endpoint never blocks
  /// the shell (the state card still carries the real session state).
  Future<void> _loadRecentRecords() async {
    if (_isHistoryLoading) return;
    _isHistoryLoading = true;

    try {
      final response = await widget.attendanceRepository.getHistory(
        page: 1,
        limit: 5,
      );
      if (mounted) {
        setState(() => _recentRecords = response.items);
      }
    } catch (_) {
      // Ledger stays empty; honest empty state is shown instead.
    } finally {
      _isHistoryLoading = false;
    }
  }

  Future<void> _refreshAll() async {
    await Future.wait([_loadCurrentAttendance(), _loadRecentRecords()]);
  }

  void _selectTab(int index) {
    setState(() {
      _tabIndex = index;
      _visitedTabs.add(index);
    });
  }

  Future<void> _navigateToScan(QrScanType type, [String? attendanceId]) async {
    final result = await Navigator.of(context).push<dynamic>(
      MaterialPageRoute(
        builder: (context) => QrScanScreen(
          type: type,
          attendanceId: attendanceId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          scannerAdapter: widget.scannerAdapter,
          recorderAdapter: widget.recorderAdapter,
          locationAdapter: widget.locationAdapter,
        ),
      ),
    );

    if (result != null || mounted) {
      await _refreshAll();
    }
  }

  void _resumeLogbook(LogbookDetail logbook) {
    Widget destination;
    switch (logbook.status) {
      case 'READY_REVIEW':
        destination = LogbookReviewScreen(
          logbookId: logbook.logbookId,
          initialDetail: logbook,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          onComplete: _refreshAll,
        );
        break;
      case 'PROCESSING':
        destination = ProcessingPollScreen(
          logbookId: logbook.logbookId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          recorderAdapter: widget.recorderAdapter,
          onComplete: _refreshAll,
        );
        break;
      case 'MANUAL_REVIEW':
        destination = ManualFallbackScreen(
          logbookId: logbook.logbookId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          audioAvailable: logbook.hasAudio,
          recorderAdapter: widget.recorderAdapter,
          onComplete: _refreshAll,
        );
        break;
      case 'DRAFT':
      case 'AUDIO_PENDING':
      default:
        destination = AudioRecorderScreen(
          logbookId: logbook.logbookId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          recorderAdapter: widget.recorderAdapter,
          onComplete: _refreshAll,
        );
        break;
    }

    Navigator.of(context)
        .push(MaterialPageRoute(builder: (context) => destination))
        .then((_) => _refreshAll());
  }

  String get _sessionLabel {
    switch (_currentSession?.state ?? 'NO_ACTIVE_ATTENDANCE') {
      case 'CHECKED_IN':
        return 'SEDANG SHIFT';
      case 'PENDING_LOGBOOK':
        return 'LOGBOOK';
      default:
        return 'OFF DUTY';
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = widget.authRepository.state;
    final user = authState is AuthAuthenticated ? authState.user : null;

    return Scaffold(
      backgroundColor: AppTheme.paper,
      body: RuledPaper(
        child: IndexedStack(
          index: _tabIndex,
          children: [
            _buildHomeTab(user),
            _visitedTabs.contains(_tabHistory)
                ? _buildTabPane(
                    title: 'Riwayat',
                    subtitle: 'Seluruh sesi yang pernah tercatat',
                    child: HistoryScreen(
                      attendanceRepository: widget.attendanceRepository,
                      embedded: true,
                    ),
                  )
                : const SizedBox.shrink(),
            _visitedTabs.contains(_tabLogbook)
                ? _buildLogbookTab()
                : const SizedBox.shrink(),
            _visitedTabs.contains(_tabProfile)
                ? _buildProfileTab(user)
                : const SizedBox.shrink(),
          ],
        ),
      ),
      bottomNavigationBar: _buildBottomNav(),
    );
  }

  // ---------------------------------------------------------------- home tab

  Widget _buildHomeTab(UserProfile? user) {
    final topInset = MediaQuery.of(context).padding.top;

    return RefreshIndicator(
      color: AppTheme.stamp,
      backgroundColor: AppTheme.paper,
      onRefresh: _refreshAll,
      child: SingleChildScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: EdgeInsets.zero,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            JournalMasthead(
              fullName: user?.fullName ?? 'Asisten Laboratorium',
              nim: user?.nim ?? '-',
              role: user?.role ?? 'ASSISTANT',
              sessionLabel: _sessionLabel,
              topInset: topInset,
              onLogout: () => widget.authRepository.logout(),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 20, 20, 28),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_isLoading)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 56),
                      child: Center(
                        child: SizedBox(
                          width: 22,
                          height: 22,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            valueColor: AlwaysStoppedAnimation<Color>(
                              AppTheme.stamp,
                            ),
                          ),
                        ),
                      ),
                    )
                  else if (_errorMessage != null)
                    _buildErrorEntry()
                  else ...[
                    _buildSessionEntry(),
                    const SizedBox(height: 26),
                    _buildFiguresLine(),
                    const SizedBox(height: 24),
                    _buildQuickActions(),
                    const SizedBox(height: 26),
                    _buildLedger(),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildErrorEntry() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            AppTheme.stampBox('GAGAL', color: AppTheme.stamp),
            const SizedBox(width: 10),
            Expanded(child: Container(height: 1, color: AppTheme.rule)),
          ],
        ),
        const SizedBox(height: 10),
        Text(
          _errorMessage!,
          style: AppTheme.prose(size: 12.5, color: AppTheme.ink, height: 1.5),
        ),
        const SizedBox(height: 14),
        OutlinedButton.icon(
          onPressed: _refreshAll,
          icon: const Icon(Icons.refresh_rounded, size: 16),
          label: const Text('COBA LAGI'),
        ),
      ],
    );
  }

  // -------------------------------------------------- session entry (focal)

  Widget _buildSessionEntry() {
    final state = _currentSession?.state ?? 'NO_ACTIVE_ATTENDANCE';

    switch (state) {
      case 'CHECKED_IN':
        return _buildCheckedInEntry(_currentSession!.attendance!);
      case 'PENDING_LOGBOOK':
        return _buildPendingLogbookEntry();
      default:
        return _buildNoActiveEntry();
    }
  }

  /// Off-duty entry: an open ruled form waiting to be written. The CTA is
  /// the single filled-ink element on the screen.
  Widget _buildNoActiveEntry() {
    return Container(
      key: const ValueKey('no_active_attendance_view'),
      decoration: BoxDecoration(
        border: Border.all(color: AppTheme.ruleStrong, width: 1.2),
        borderRadius: BorderRadius.circular(3),
      ),
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Text(
                'BELUM ADA SESI',
                style: AppTheme.label(color: AppTheme.ink),
              ),
              const SizedBox(width: 10),
              Expanded(child: Container(height: 1, color: AppTheme.rule)),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            'Scan QR di meja laboratorium untuk membuka entri presensi hari ini.',
            style: AppTheme.prose(
              size: 12.5,
              color: AppTheme.inkSoft,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 16),
          _entryGuideRow('01', 'Datangi lab tempat Anda bertugas'),
          _entryGuideRow('02', 'Arahkan kamera ke QR di meja asisten'),
          _entryGuideRow('03', 'Rekam logbook suara sebelum pulang'),
          const SizedBox(height: 18),
          ElevatedButton.icon(
            key: const ValueKey('scan_checkin_button'),
            icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
            label: const Text('Scan Check-In QR'),
            style: ElevatedButton.styleFrom(backgroundColor: AppTheme.stamp),
            onPressed: () => _navigateToScan(QrScanType.checkIn),
          ),
        ],
      ),
    );
  }

  Widget _entryGuideRow(String number, String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            number,
            style: AppTheme.dataStyle(size: 11, color: AppTheme.stamp),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              text,
              style: AppTheme.prose(
                size: 12,
                color: AppTheme.inkSoft,
                height: 1.4,
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// Live session entry: single-ruled stamp-red frame, big mono elapsed
  /// timer. The stamp-red accent lives here: this is the screen's focal
  /// point, nothing else on the page competes for the red.
  Widget _buildCheckedInEntry(AttendanceRecord attendance) {
    final labDisplay =
        attendance.labName ?? attendance.labCode ?? 'Laboratorium';

    return Container(
      key: const ValueKey('checked_in_view'),
      decoration: BoxDecoration(
        border: Border.all(color: AppTheme.stamp, width: 1.6),
        borderRadius: BorderRadius.circular(3),
      ),
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              AppTheme.stampBox('SEDANG SHIFT'),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  formatBusinessDate(attendance.businessDate),
                  textAlign: TextAlign.end,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTheme.dataStyle(
                    size: 10.5,
                    color: AppTheme.inkSoft,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            labDisplay,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: AppTheme.display(fontSize: 21),
          ),
          if (attendance.labCode != null) ...[
            const SizedBox(height: 2),
            Text(
              attendance.labCode!,
              style: AppTheme.dataStyle(size: 11, color: AppTheme.inkFaint),
            ),
          ],
          const SizedBox(height: 16),
          Text('DURASI', style: AppTheme.label()),
          const SizedBox(height: 4),
          LiveElapsedText(
            fromIso: attendance.checkedInAt,
            style: GoogleFonts.robotoMono(
              fontSize: 34,
              fontWeight: FontWeight.w600,
              color: AppTheme.ink,
              height: 1.1,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Masuk ${formatWitaTimestamp(attendance.checkedInAt)} WITA',
            style: AppTheme.dataStyle(size: 11, color: AppTheme.inkSoft),
          ),
          const SizedBox(height: 18),
          ElevatedButton.icon(
            key: const ValueKey('scan_checkout_button'),
            icon: const Icon(Icons.logout_rounded, size: 18),
            label: const Text('SCAN CHECK-OUT QR'),
            onPressed: () =>
                _navigateToScan(QrScanType.checkOut, attendance.attendanceId),
          ),
        ],
      ),
    );
  }

  /// Logbook-due entry: checkout is recorded, the entry waits for its text.
  Widget _buildPendingLogbookEntry() {
    final attendance = _currentSession?.attendance;
    final logbook = _currentSession?.logbook;
    final labDisplay =
        attendance?.labName ?? attendance?.labCode ?? 'Laboratorium';
    final closedAt = attendance?.checkoutScannedAt;

    return Container(
      key: const ValueKey('pending_logbook_view'),
      decoration: BoxDecoration(
        border: Border.all(color: AppTheme.stampDeep, width: 1.6),
        borderRadius: BorderRadius.circular(3),
      ),
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              AppTheme.stampBox(
                'LOGBOOK BELUM DIISI',
                color: AppTheme.stampDeep,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  closedAt != null
                      ? 'Keluar ${formatWitaTimestamp(closedAt)}'
                      : 'Check-out tercatat',
                  textAlign: TextAlign.end,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTheme.dataStyle(
                    size: 10.5,
                    color: AppTheme.inkSoft,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            labDisplay,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: AppTheme.display(fontSize: 21),
          ),
          const SizedBox(height: 10),
          Text(
            logbook?.status == 'PROCESSING'
                ? 'Rekaman Anda sedang ditranskripsikan. Pantau kemajuannya.'
                : 'Rekam ringkasan kegiatan. AI menyusun draf, Anda periksa sebelum konfirmasi.',
            style: AppTheme.prose(
              size: 12.5,
              color: AppTheme.inkSoft,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 18),
          ElevatedButton.icon(
            key: const ValueKey('resume_logbook_button'),
            icon: const Icon(Icons.mic_rounded, size: 18),
            label: Text(
              logbook?.status == 'PROCESSING'
                  ? 'PANTAU PROSES AI'
                  : 'ISI LOGBOOK SEKARANG',
            ),
            onPressed: logbook != null ? () => _resumeLogbook(logbook) : null,
          ),
        ],
      ),
    );
  }

  // ------------------------------------------------------------ figures line

  /// Three recorded figures, no card boxes. Hairline above and below,
  /// values in mono. Real data only: derived from actual history entries.
  Widget _buildFiguresLine() {
    final session = _currentSession;
    final state = session?.state ?? 'NO_ACTIVE_ATTENDANCE';

    String figureValue;
    String figureLabel;

    if (state == 'CHECKED_IN' && session?.attendance != null) {
      figureValue = formatWitaHm(session!.attendance!.checkedInAt);
      figureLabel = 'Masuk hari ini';
    } else if (state == 'PENDING_LOGBOOK' && session?.attendance != null) {
      figureValue = formatWitaHm(session!.attendance!.checkoutScannedAt);
      figureLabel = 'Keluar hari ini';
    } else if (_recentRecords.isNotEmpty) {
      figureValue = formatWitaHm(_recentRecords.first.checkedInAt);
      figureLabel = 'Masuk terakhir';
    } else {
      figureValue = '--:--';
      figureLabel = 'Belum ada catatan';
    }

    final nowWita = witaNow();
    final monthPrefix =
        '${nowWita.year}-${nowWita.month.toString().padLeft(2, '0')}';
    final completedThisMonth = _recentRecords
        .where(
          (record) =>
              record.status == 'COMPLETED' &&
              record.businessDate.startsWith(monthPrefix),
        )
        .length;

    Duration totalDuration = Duration.zero;
    for (final record in _recentRecords) {
      final diff = elapsedBetween(record.checkedInAt, record.completedAt);
      if (diff != null) totalDuration += diff;
    }

    return Container(
      padding: const EdgeInsets.symmetric(vertical: 14),
      decoration: const BoxDecoration(
        border: Border(
          top: BorderSide(color: AppTheme.rule, width: 1),
          bottom: BorderSide(color: AppTheme.rule, width: 1),
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: DataFigure(value: figureValue, label: figureLabel),
          ),
          Expanded(
            child: DataFigure(
              value: completedThisMonth.toString(),
              label: 'Selesai bulan ini',
            ),
          ),
          Expanded(
            child: DataFigure(
              value: formatDurationShort(totalDuration),
              label: 'Total durasi',
            ),
          ),
        ],
      ),
    );
  }

  // ----------------------------------------------------------- quick actions

  Widget _buildQuickActions() {
    final state = _currentSession?.state ?? 'NO_ACTIVE_ATTENDANCE';
    final attendance = _currentSession?.attendance;
    final logbook = _currentSession?.logbook;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SectionRule(title: 'Perintah cepat'),
        const SizedBox(height: 12),
        IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                flex: 2,
                child: ActionTile(
                  icon: Icons.qr_code_scanner_rounded,
                  title: state == 'CHECKED_IN' ? 'Check-Out' : 'Check-In',
                  subtitle: state == 'CHECKED_IN'
                      ? 'Tutup sesi shift'
                      : 'Buka sesi shift',
                  primary: true,
                  onTap: () {
                    if (state == 'CHECKED_IN' && attendance != null) {
                      _navigateToScan(
                        QrScanType.checkOut,
                        attendance.attendanceId,
                      );
                    } else if (state == 'NO_ACTIVE_ATTENDANCE') {
                      _navigateToScan(QrScanType.checkIn);
                    }
                  },
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: ActionTile(
                  icon: Icons.mic_rounded,
                  title: 'Logbook',
                  subtitle: 'Rekam kegiatan',
                  onTap: logbook != null
                      ? () => _resumeLogbook(logbook)
                      : () => _selectTab(_tabLogbook),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: ActionTile(
                  icon: Icons.history_rounded,
                  title: 'Riwayat',
                  subtitle: 'Semua sesi',
                  onTap: () => _selectTab(_tabHistory),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  // ------------------------------------------------------------------ ledger

  Widget _buildLedger() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SectionRule(
          title: 'Entri terakhir',
          actionLabel: 'SEMUA',
          onAction: () => _selectTab(_tabHistory),
        ),
        const SizedBox(height: 4),
        if (_isHistoryLoading && _recentRecords.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 26),
            child: Center(
              child: SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  valueColor: AlwaysStoppedAnimation<Color>(AppTheme.stamp),
                ),
              ),
            ),
          )
        else if (_recentRecords.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 22),
            child: Text(
              'Belum ada entri. Sesi yang selesai akan tercatat di sini.',
              style: AppTheme.prose(size: 12, color: AppTheme.inkFaint),
            ),
          )
        else ...[
          Container(
            decoration: const BoxDecoration(
              border: Border(
                top: BorderSide(color: AppTheme.ruleStrong, width: 1.2),
                bottom: BorderSide(color: AppTheme.ruleStrong, width: 1.2),
              ),
            ),
            child: Column(
              children: [
                for (final record in _recentRecords.take(3)) ...[
                  LedgerRow(
                    title: record.labName ?? record.labCode ?? 'Laboratorium',
                    dateLabel: formatBusinessDate(record.businessDate),
                    timeLabel: formatWitaHm(record.checkedInAt),
                    status: record.status,
                    duration: elapsedBetween(
                      record.checkedInAt,
                      record.completedAt,
                    ),
                    onTap: () => _selectTab(_tabHistory),
                  ),
                  if (record != _recentRecords.take(3).last)
                    Container(height: 1, color: AppTheme.rule),
                ],
              ],
            ),
          ),
        ],
      ],
    );
  }

  // ------------------------------------------------------------ logbook tab

  Widget _buildLogbookTab() {
    final logbook = _currentSession?.logbook;
    final attendance = _currentSession?.attendance;

    return _buildTabPane(
      title: 'Logbook',
      subtitle: 'Rekaman suara yang dirapikan AI, Anda yang konfirmasi',
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
        children: [
          Row(
            children: [
              Text(
                'ALUR PENGISIAN',
                style: AppTheme.label(color: AppTheme.ink),
              ),
              const SizedBox(width: 10),
              Expanded(child: Container(height: 1, color: AppTheme.rule)),
              if (logbook != null) StatusPill.forStatus(logbook.status),
            ],
          ),
          const SizedBox(height: 14),
          _timelineStep(
            number: '01',
            title: 'Rekam ringkasan kegiatan',
            body: 'Maksimal 3 menit. Jelaskan alat, kegiatan, dan kendala.',
            active:
                logbook == null ||
                logbook.status == 'DRAFT' ||
                logbook.status == 'AUDIO_PENDING',
          ),
          _timelineStep(
            number: '02',
            title: 'AI mentranskripsi',
            body: 'Worker memproses audio menjadi draf terstruktur.',
            active: logbook?.status == 'PROCESSING',
          ),
          _timelineStep(
            number: '03',
            title: 'Periksa dan konfirmasi',
            body: 'Edit bila perlu, konfirmasi untuk menutup sesi.',
            active:
                logbook?.status == 'READY_REVIEW' ||
                logbook?.status == 'MANUAL_REVIEW',
            last: true,
          ),
          const SizedBox(height: 20),
          ElevatedButton.icon(
            icon: const Icon(Icons.mic_rounded, size: 18),
            label: Text(
              logbook == null ? 'MULAI REKAM LOGBOOK' : 'BUKA LOGBOOK',
            ),
            onPressed: () {
              if (logbook != null) {
                _resumeLogbook(logbook);
              } else if (attendance != null) {
                _selectTab(_tabHome);
              } else {
                _navigateToScan(QrScanType.checkIn);
              }
            },
          ),
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              border: Border.all(color: AppTheme.rule, width: 1),
              borderRadius: BorderRadius.circular(3),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(
                  Icons.privacy_tip_outlined,
                  size: 16,
                  color: AppTheme.inkSoft,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    'Rekaman hanya dipakai untuk menyusun draf logbook Anda. Teks akhir selalu Anda konfirmasi sendiri.',
                    style: AppTheme.prose(
                      size: 11.5,
                      color: AppTheme.inkSoft,
                      height: 1.5,
                    ),
                  ),
                ),
              ],
            ),
          ),
          if (attendance != null) ...[
            const SizedBox(height: 22),
            Row(
              children: [
                Text(
                  'SESI SAAT INI',
                  style: AppTheme.label(color: AppTheme.ink),
                ),
                const SizedBox(width: 10),
                Expanded(child: Container(height: 1, color: AppTheme.rule)),
              ],
            ),
            const SizedBox(height: 8),
            DetailRow(
              label: 'Laboratorium',
              value: attendance.labName ?? attendance.labCode ?? 'Laboratorium',
            ),
            DetailRow(
              label: 'Tanggal',
              value: formatBusinessDate(attendance.businessDate),
            ),
            DetailRow(
              label: 'Jam masuk',
              value: formatWitaTimestamp(attendance.checkedInAt),
            ),
          ],
        ],
      ),
    );
  }

  Widget _timelineStep({
    required String number,
    required String title,
    required String body,
    required bool active,
    bool last = false,
  }) {
    return Padding(
      padding: EdgeInsets.only(bottom: last ? 0 : 16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            number,
            style: AppTheme.dataStyle(
              size: 13,
              color: active ? AppTheme.stamp : AppTheme.inkFaint,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: AppTheme.prose(
                    size: 13.5,
                    weight: FontWeight.w700,
                    color: active ? AppTheme.ink : AppTheme.inkFaint,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  body,
                  style: AppTheme.prose(
                    size: 11.5,
                    color: active ? AppTheme.inkSoft : AppTheme.inkFaint,
                    height: 1.4,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  // ------------------------------------------------------------ profile tab

  Widget _buildProfileTab(UserProfile? user) {
    return _buildTabPane(
      title: 'Profil',
      subtitle: 'Identitas akun dan konfigurasi koneksi',
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 56,
                height: 56,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  border: Border.all(color: AppTheme.ink, width: 1.4),
                  borderRadius: BorderRadius.circular(2),
                ),
                child: Text(
                  initialsOf(user?.fullName ?? 'Asisten Laboratorium'),
                  style: AppTheme.display(size: 20, weight: FontWeight.w800),
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      user?.fullName ?? 'Asisten Laboratorium',
                      style: AppTheme.display(size: 19),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      user?.email ?? '-',
                      style: AppTheme.dataStyle(
                        size: 11,
                        color: AppTheme.inkSoft,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      children: [
                        StatusPill.forStatus(user?.role ?? 'ASSISTANT'),
                        StatusPill.forStatus(
                          user?.status == 'ACTIVE' ? 'ACTIVE' : 'VOIDED',
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 22),
          Row(
            children: [
              Text('DATA ASISTEN', style: AppTheme.label(color: AppTheme.ink)),
              const SizedBox(width: 10),
              Expanded(child: Container(height: 1, color: AppTheme.rule)),
            ],
          ),
          const SizedBox(height: 6),
          DetailRow(
            label: 'NIM',
            value: (user?.nim.isEmpty ?? true) ? '-' : user!.nim,
          ),
          DetailRow(label: 'Email', value: user?.email ?? '-'),
          DetailRow(label: 'User ID', value: user?.userId ?? '-'),
          const SizedBox(height: 18),
          Row(
            children: [
              Text('KONEKSI', style: AppTheme.label(color: AppTheme.ink)),
              const SizedBox(width: 10),
              Expanded(child: Container(height: 1, color: AppTheme.rule)),
            ],
          ),
          const SizedBox(height: 6),
          DetailRow(
            label: 'Server',
            value: widget.authRepository.apiClient.config.apiBaseUrl,
          ),
          const DetailRow(label: 'Zona waktu', value: 'Asia/Makassar (WITA)'),
          const DetailRow(label: 'Sinkronisasi', value: 'Idempotent UUIDv7'),
          const SizedBox(height: 24),
          OutlinedButton.icon(
            icon: const Icon(Icons.logout_rounded, size: 16),
            label: const Text('KELUAR DARI AKUN'),
            onPressed: () => widget.authRepository.logout(),
          ),
        ],
      ),
    );
  }

  // ------------------------------------------------------------- scaffolding

  Widget _buildTabPane({
    required String title,
    required String subtitle,
    required Widget child,
  }) {
    return SafeArea(
      bottom: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppTheme.display(size: 24)),
                const SizedBox(height: 3),
                Text(
                  subtitle,
                  style: AppTheme.prose(size: 12, color: AppTheme.inkSoft),
                ),
                const SizedBox(height: 12),
                Container(height: 1.5, color: AppTheme.ruleStrong),
              ],
            ),
          ),
          Expanded(child: child),
        ],
      ),
    );
  }

  Widget _buildBottomNav() {
    return Container(
      decoration: const BoxDecoration(
        border: Border(top: BorderSide(color: AppTheme.ruleStrong, width: 1.5)),
      ),
      child: NavigationBarTheme(
        data: NavigationBarThemeData(
          backgroundColor: AppTheme.paper,
          indicatorColor: AppTheme.stampWash,
          elevation: 0,
          height: 64,
          labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
          labelTextStyle: WidgetStateProperty.resolveWith((states) {
            final selected = states.contains(WidgetState.selected);
            return GoogleFonts.robotoMono(
              fontSize: 10,
              fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
              letterSpacing: 0.6,
              color: selected ? AppTheme.stamp : AppTheme.inkFaint,
            );
          }),
          iconTheme: WidgetStateProperty.resolveWith((states) {
            final selected = states.contains(WidgetState.selected);
            return IconThemeData(
              size: 21,
              color: selected ? AppTheme.stamp : AppTheme.inkFaint,
            );
          }),
        ),
        child: NavigationBar(
          selectedIndex: _tabIndex,
          onDestinationSelected: _selectTab,
          destinations: const [
            NavigationDestination(
              icon: Icon(Icons.dashboard_outlined),
              selectedIcon: Icon(Icons.dashboard_rounded),
              label: 'Beranda',
            ),
            NavigationDestination(
              icon: Icon(Icons.history_outlined),
              selectedIcon: Icon(Icons.history_rounded),
              label: 'Riwayat',
            ),
            NavigationDestination(
              icon: Icon(Icons.mic_none_outlined),
              selectedIcon: Icon(Icons.mic_rounded),
              label: 'Logbook',
            ),
            NavigationDestination(
              icon: Icon(Icons.person_outline_rounded),
              selectedIcon: Icon(Icons.person_rounded),
              label: 'Profil',
            ),
          ],
        ),
      ),
    );
  }
}
