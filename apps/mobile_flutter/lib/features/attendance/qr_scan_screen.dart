import 'package:flutter/material.dart';

import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/location/location_adapter.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../logbook/audio_recorder_adapter.dart';
import '../logbook/audio_recorder_screen.dart';
import 'attendance_repository.dart';
import 'qr_scanner_adapter.dart';

enum QrScanType { checkIn, checkOut }

/// Screen presenting camera viewfinder with target overlay to scan laboratory QR codes.
/// Guarantees persistent idempotency retry and preserves state on upstream failure.
class QrScanScreen extends StatefulWidget {
  final QrScanType type;
  final String? attendanceId;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final QrScannerAdapter? scannerAdapter;
  final AudioRecorderAdapter? recorderAdapter;
  final LocationAdapter? locationAdapter;

  const QrScanScreen({
    super.key,
    required this.type,
    this.attendanceId,
    required this.attendanceRepository,
    required this.mutationStore,
    this.scannerAdapter,
    this.recorderAdapter,
    this.locationAdapter,
  });

  @override
  State<QrScanScreen> createState() => _QrScanScreenState();
}

class _QrScanScreenState extends State<QrScanScreen> {
  bool _isSubmitting = false;
  String? _errorMessage;
  String? _lastScannedPayload;
  late final QrScannerAdapter _scannerAdapter;
  late final LocationAdapter _locationAdapter;

  @override
  void initState() {
    super.initState();
    _scannerAdapter = widget.scannerAdapter ?? const DefaultQrScannerAdapter();
    _locationAdapter = widget.locationAdapter ?? const DefaultLocationAdapter();
  }

  Future<void> _handleQrDetected(String qrPayload) async {
    if (_isSubmitting) return;

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
      _lastScannedPayload = qrPayload;
    });

    final coords = await _locationAdapter.getCurrentCoordinates();

    try {
      if (widget.type == QrScanType.checkIn) {
        final record = await widget.attendanceRepository.checkIn(
          qrPayload,
          latitude: coords?.latitude,
          longitude: coords?.longitude,
          accuracyMeters: coords?.accuracyMeters,
        );
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Row(
                children: [
                  const Icon(Icons.check_circle_rounded, color: Colors.white, size: 20),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      'Check-in berhasil: ${record.labName ?? record.labCode ?? "Laboratorium"}',
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                  ),
                ],
              ),
              backgroundColor: AppTheme.emerald600,
              behavior: SnackBarBehavior.floating,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
          );
          Navigator.of(context).pop(record);
        }
      } else {
        if (widget.attendanceId == null) {
          throw Exception('ID kehadiran tidak ditemukan untuk check-out');
        }

        final result = await widget.attendanceRepository.checkOut(
          widget.attendanceId!,
          qrPayload,
          latitude: coords?.latitude,
          longitude: coords?.longitude,
          accuracyMeters: coords?.accuracyMeters,
        );

        if (mounted) {
          Navigator.of(context).pushReplacement(
            MaterialPageRoute(
              builder: (context) => AudioRecorderScreen(
                logbookId: result.logbookId,
                attendanceRepository: widget.attendanceRepository,
                mutationStore: widget.mutationStore,
                recorderAdapter: widget.recorderAdapter,
              ),
            ),
          );
        }
      }
    } on ApiException catch (e) {
      if (mounted) {
        String msg = e.message;
        if (e.code == 'QR_EXPIRED') {
          msg = 'QR Code telah kedaluwarsa. Silakan scan QR terbaru di layar.';
        } else if (e.code == 'LOCATION_OUT_OF_BOUNDS') {
          msg = 'Lokasi Anda berada di luar radius area presensi (Maks 100m).';
        }
        setState(() {
          _errorMessage = msg;
          _isSubmitting = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal memproses QR: $e';
          _isSubmitting = false;
        });
      }
    }
  }

  void _retryLastScan() {
    if (_lastScannedPayload != null) {
      _handleQrDetected(_lastScannedPayload!);
    }
  }

  @override
  Widget build(BuildContext context) {
    final title = widget.type == QrScanType.checkIn
        ? 'Scan QR Check-In'
        : 'Scan QR Check-Out';
    final isCheckIn = widget.type == QrScanType.checkIn;

    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(
          title,
          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
        ),
        iconTheme: const IconThemeData(color: Colors.white),
      ),
      body: Stack(
        children: [
          // Camera scanner view
          Positioned.fill(
            child: _scannerAdapter.buildScanner(
              onScanned: _handleQrDetected,
            ),
          ),

          // Header hint overlay
          Positioned(
            top: 16,
            left: 20,
            right: 20,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              decoration: BoxDecoration(
                color: Colors.black.withOpacity(0.6),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: Colors.white24),
              ),
              child: Row(
                children: [
                  Icon(
                    isCheckIn ? Icons.login_rounded : Icons.logout_rounded,
                    color: isCheckIn ? AppTheme.emerald600 : AppTheme.amber600,
                    size: 18,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      isCheckIn
                          ? 'Arahkan kamera ke QR Code Presensi Asisten'
                          : 'Arahkan kamera ke QR Code Presensi Asisten',
                      style: const TextStyle(color: Colors.white, fontSize: 13),
                    ),
                  ),
                ],
              ),
            ),
          ),

          // Loading overlay
          if (_isSubmitting)
            Container(
              color: Colors.black87,
              child: const Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    CircularProgressIndicator(
                      valueColor: AlwaysStoppedAnimation<Color>(AppTheme.indigo500),
                    ),
                    SizedBox(height: 18),
                    Text(
                      'Memverifikasi presensi...',
                      style: TextStyle(
                        color: Colors.white,
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    SizedBox(height: 6),
                    Text(
                      'Menghubungkan ke server otoritatif',
                      style: TextStyle(color: Colors.white60, fontSize: 13),
                    ),
                  ],
                ),
              ),
            ),

          // Retry banner on failure
          if (_errorMessage != null)
            Positioned(
              bottom: 24,
              left: 16,
              right: 16,
              child: Material(
                elevation: 6,
                borderRadius: BorderRadius.circular(16),
                color: AppTheme.rose900,
                child: Padding(
                  key: const ValueKey('retry_banner'),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 18.0,
                    vertical: 14.0,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.error_outline_rounded, color: Colors.white, size: 22),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Text(
                              _errorMessage!,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 13,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Align(
                        alignment: Alignment.centerRight,
                        child: TextButton.icon(
                          key: const ValueKey('retry_button'),
                          style: TextButton.styleFrom(
                            foregroundColor: Colors.white,
                            backgroundColor: Colors.white24,
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                          ),
                          onPressed: _retryLastScan,
                          icon: const Icon(Icons.refresh_rounded, size: 16),
                          label: const Text('Coba Lagi', style: TextStyle(fontWeight: FontWeight.w600)),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
