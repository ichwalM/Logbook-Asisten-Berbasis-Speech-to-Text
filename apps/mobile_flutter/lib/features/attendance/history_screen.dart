import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../core/util/wita_time.dart';
import 'attendance_models.dart';
import 'attendance_repository.dart';
import 'dashboard_widgets.dart';

/// Screen displaying paginated attendance history for the authenticated assistant.
/// Displays authoritative server timestamps formatted in WITA (UTC+8).
class HistoryScreen extends StatefulWidget {
  final AttendanceRepository attendanceRepository;

  /// When true the screen renders without its own Scaffold/AppBar so it can be
  /// embedded as a tab inside the dashboard shell.
  final bool embedded;

  const HistoryScreen({
    super.key,
    required this.attendanceRepository,
    this.embedded = false,
  });

  @override
  State<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends State<HistoryScreen> {
  bool _isLoading = true;
  String? _errorMessage;
  List<AttendanceRecord> _records = [];
  int _currentPage = 1;
  int _totalPages = 1;

  @override
  void initState() {
    super.initState();
    _fetchHistory();
  }

  Future<void> _fetchHistory({int page = 1}) async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final response = await widget.attendanceRepository.getHistory(page: page);
      if (mounted) {
        setState(() {
          _records = response.items;
          _currentPage = response.pagination.page;
          _totalPages = response.pagination.totalPages;
          _isLoading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal memuat riwayat presensi: $e';
          _isLoading = false;
        });
      }
    }
  }

  Widget _buildStatusBadge(String status) {
    final palette = StatusPill.palette(status);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: palette.bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: palette.border),
      ),
      child: Text(
        status,
        style: TextStyle(
          color: palette.fg,
          fontSize: 10,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.2,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final body = RefreshIndicator(
      color: AppTheme.peachPrimary,
      backgroundColor: Colors.white,
      onRefresh: () => _fetchHistory(page: 1),
      child: _isLoading
          ? const Center(
              child: CircularProgressIndicator(
                valueColor: AlwaysStoppedAnimation<Color>(
                  AppTheme.peachPrimary,
                ),
              ),
            )
          : _errorMessage != null
          ? ListView(
              padding: const EdgeInsets.all(24),
              children: [_buildErrorState()],
            )
          : _records.isEmpty
          ? ListView(
              padding: const EdgeInsets.fromLTRB(24, 60, 24, 24),
              children: [_buildEmptyState()],
            )
          : _buildList(),
    );

    if (widget.embedded) {
      return body;
    }

    return Scaffold(
      backgroundColor: AppTheme.creamBg,
      appBar: AppBar(title: const Text('Riwayat Presensi')),
      body: body,
    );
  }

  Widget _buildErrorState() {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: AppTheme.rose50,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppTheme.rose600.withValues(alpha: 0.28)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(
                Icons.cloud_off_rounded,
                color: AppTheme.rose600,
                size: 20,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  _errorMessage!,
                  style: const TextStyle(
                    color: AppTheme.rose900,
                    fontSize: 12.5,
                    height: 1.35,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          ElevatedButton.icon(
            onPressed: () => _fetchHistory(page: _currentPage),
            icon: const Icon(Icons.refresh_rounded, size: 18),
            label: const Text('Coba Lagi'),
          ),
        ],
      ),
    );
  }

  Widget _buildEmptyState() {
    return Column(
      children: [
        Container(
          width: 72,
          height: 72,
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: AppTheme.creamBorder),
          ),
          child: const Icon(
            Icons.history_toggle_off_rounded,
            size: 32,
            color: AppTheme.slate400,
          ),
        ),
        const SizedBox(height: 16),
        const Text(
          'Belum ada riwayat presensi',
          style: TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w800,
            color: AppTheme.slate800,
          ),
        ),
        const SizedBox(height: 4),
        const Text(
          'Presensi yang selesai akan muncul di sini',
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: AppTheme.slate400),
        ),
      ],
    );
  }

  Widget _buildSummaryStrip() {
    final completed = _records.where((r) => r.status == 'COMPLETED').length;
    final pending = _records
        .where((r) => r.status == 'CHECKED_IN' || r.status == 'PENDING_LOGBOOK')
        .length;

    Duration total = Duration.zero;
    for (final record in _records) {
      final diff = elapsedBetween(record.checkedInAt, record.completedAt);
      if (diff != null) total += diff;
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 4, 18, 14),
      child: Row(
        children: [
          _summaryChip(
            'Selesai',
            completed.toString(),
            AppTheme.mintAccent,
            AppTheme.mintLight,
          ),
          const SizedBox(width: 8),
          _summaryChip(
            'Berjalan',
            pending.toString(),
            AppTheme.amber600,
            AppTheme.amber50,
          ),
          const SizedBox(width: 8),
          _summaryChip(
            'Durasi',
            formatDurationShort(total),
            AppTheme.peachPrimary,
            AppTheme.peachLight,
          ),
        ],
      ),
    );
  }

  Widget _summaryChip(String label, String value, Color accent, Color tint) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(15),
          border: Border.all(color: AppTheme.creamBorder),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              value,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w800,
                color: accent,
                letterSpacing: -0.3,
              ),
            ),
            const SizedBox(height: 1),
            Text(
              label,
              style: const TextStyle(
                fontSize: 10,
                fontWeight: FontWeight.w600,
                color: AppTheme.slate500,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildRecordCard(AttendanceRecord record) {
    final labDisplay = record.labName ?? record.labCode ?? 'Laboratorium';
    final palette = StatusPill.palette(record.status);
    final checkedInWita = formatWitaTimestamp(record.checkedInAt);
    final completedWita = record.completedAt != null
        ? formatWitaTimestamp(record.completedAt!)
        : null;
    final duration = elapsedBetween(record.checkedInAt, record.completedAt);

    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppTheme.creamBorder),
      ),
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              width: 5,
              decoration: BoxDecoration(
                color: palette.fg,
                borderRadius: const BorderRadius.horizontal(
                  left: Radius.circular(18),
                ),
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            labDisplay,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w800,
                              color: AppTheme.slate900,
                              height: 1.25,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        _buildStatusBadge(record.status),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        const Icon(
                          Icons.calendar_today_rounded,
                          size: 12,
                          color: AppTheme.slate400,
                        ),
                        const SizedBox(width: 5),
                        Expanded(
                          child: Text(
                            'Tanggal kegiatan: ${formatBusinessDate(record.businessDate)}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w500,
                              color: AppTheme.slate600,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 11,
                        vertical: 9,
                      ),
                      decoration: BoxDecoration(
                        color: AppTheme.creamSurface,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Column(
                        children: [
                          Row(
                            children: [
                              const Icon(
                                Icons.login_rounded,
                                size: 13,
                                color: AppTheme.mintAccent,
                              ),
                              const SizedBox(width: 6),
                              Expanded(
                                child: Text(
                                  'Masuk: $checkedInWita',
                                  style: const TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w600,
                                    color: AppTheme.slate700,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          if (completedWita != null) ...[
                            const SizedBox(height: 6),
                            Row(
                              children: [
                                const Icon(
                                  Icons.logout_rounded,
                                  size: 13,
                                  color: AppTheme.peachPrimary,
                                ),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    'Selesai: $completedWita',
                                    style: const TextStyle(
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w600,
                                      color: AppTheme.slate700,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                    if (duration != null) ...[
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          const Icon(
                            Icons.timelapse_rounded,
                            size: 13,
                            color: AppTheme.slate400,
                          ),
                          const SizedBox(width: 5),
                          Text(
                            'Durasi ${formatDurationShort(duration)}',
                            style: const TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: AppTheme.slate500,
                            ),
                          ),
                          if (record.labCode != null) ...[
                            const Spacer(),
                            Text(
                              record.labCode!,
                              style: const TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w700,
                                letterSpacing: 0.4,
                                color: AppTheme.slate400,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildList() {
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        _buildSummaryStrip(),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 18),
          child: Column(
            children: [
              for (final record in _records) ...[
                _buildRecordCard(record),
                const SizedBox(height: 11),
              ],
              if (_totalPages > 1) _buildPaginationControls(),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildPaginationControls() {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12.0),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          IconButton(
            icon: const Icon(Icons.chevron_left_rounded),
            onPressed: _currentPage > 1
                ? () => _fetchHistory(page: _currentPage - 1)
                : null,
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12.0),
            child: Text(
              'Halaman $_currentPage dari $_totalPages',
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: AppTheme.slate700,
              ),
            ),
          ),
          IconButton(
            icon: const Icon(Icons.chevron_right_rounded),
            onPressed: _currentPage < _totalPages
                ? () => _fetchHistory(page: _currentPage + 1)
                : null,
          ),
        ],
      ),
    );
  }
}
