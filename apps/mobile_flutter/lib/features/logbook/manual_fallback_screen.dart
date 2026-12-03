import 'package:flutter/material.dart';

import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../attendance/attendance_repository.dart';
import 'audio_recorder_adapter.dart';
import 'audio_recorder_screen.dart';
import 'logbook_review_screen.dart';
import 'processing_poll_screen.dart';

/// Screen allowing assistants to retry AI transcription/formatting or manually
/// compose a logbook entry when AI processing fails or manual mode is selected.
class ManualFallbackScreen extends StatefulWidget {
  final String logbookId;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final bool audioAvailable;
  final AudioRecorderAdapter? recorderAdapter;
  final Duration pollInterval;
  final VoidCallback? onComplete;

  const ManualFallbackScreen({
    super.key,
    required this.logbookId,
    required this.attendanceRepository,
    required this.mutationStore,
    this.audioAvailable = true,
    this.recorderAdapter,
    this.pollInterval = const Duration(seconds: 3),
    this.onComplete,
  });

  @override
  State<ManualFallbackScreen> createState() => _ManualFallbackScreenState();
}

class _ManualFallbackScreenState extends State<ManualFallbackScreen> {
  final _formKey = GlobalKey<FormState>();
  final _manualTextController = TextEditingController();
  final _reasonController = TextEditingController();

  bool _isSubmitting = false;
  bool _isRetryingAi = false;
  String? _errorMessage;

  bool get _isBusy => _isSubmitting || _isRetryingAi;

  @override
  void dispose() {
    _manualTextController.dispose();
    _reasonController.dispose();
    super.dispose();
  }

  Future<void> _retryAiProcessing() async {
    if (_isBusy) return;

    setState(() {
      _isRetryingAi = true;
      _errorMessage = null;
    });

    try {
      await widget.attendanceRepository.retryLogbookAi(widget.logbookId);

      if (mounted) {
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (context) => ProcessingPollScreen(
              logbookId: widget.logbookId,
              attendanceRepository: widget.attendanceRepository,
              mutationStore: widget.mutationStore,
              pollInterval: widget.pollInterval,
              recorderAdapter: widget.recorderAdapter,
              onComplete: widget.onComplete,
            ),
          ),
        );
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = e.message;
          _isRetryingAi = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal mengulang proses AI: $e';
          _isRetryingAi = false;
        });
      }
    }
  }

  void _rerecordAudio() {
    if (_isBusy) return;
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(
        builder: (context) => AudioRecorderScreen(
          logbookId: widget.logbookId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          recorderAdapter: widget.recorderAdapter,
          onComplete: widget.onComplete,
        ),
      ),
    );
  }

  Future<void> _submitFallback() async {
    if (!_formKey.currentState!.validate() || _isBusy) return;

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    try {
      final updatedLogbook =
          await widget.attendanceRepository.submitManualFallback(
        widget.logbookId,
        finalText: _manualTextController.text.trim(),
      );

      if (mounted) {
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (context) => LogbookReviewScreen(
              logbookId: widget.logbookId,
              initialDetail: updatedLogbook,
              attendanceRepository: widget.attendanceRepository,
              mutationStore: widget.mutationStore,
              onComplete: widget.onComplete,
            ),
          ),
        );
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = e.message;
          _isSubmitting = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal menyimpan draf manual: $e';
          _isSubmitting = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTheme.paper,
      appBar: AppBar(
        title: const Text('Logbook AI & Input Manual'),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 20.0, vertical: 16.0),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Fallback explanation banner + Retry AI action
              Card(
                key: const ValueKey('manual_fallback_banner'),
                color: AppTheme.stampWash,
                elevation: 0,
                shape: RoundedRectangleBorder(
                  side: BorderSide(color: AppTheme.stamp.withValues(alpha: 0.35)),
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Padding(
                  padding: const EdgeInsets.all(16.0),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(
                            Icons.auto_awesome_outlined,
                            color: AppTheme.stamp,
                            size: 24,
                          ),
                          SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'Proses AI Belum Selesai',
                                  style: TextStyle(
                                    fontWeight: FontWeight.w700,
                                    fontSize: 14.5,
                                    color: AppTheme.stampDeep,
                                  ),
                                ),
                                SizedBox(height: 4),
                                Text(
                                  'Anda dapat mencoba ulang pemrosesan AI pada rekaman yang sudah tersimpan, merekam ulang, atau mengisi logbook secara manual di bawah.',
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    color: AppTheme.inkSoft,
                                    height: 1.45,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      if (widget.audioAvailable) ...[
                        const SizedBox(height: 14),
                        ElevatedButton.icon(
                          key: const ValueKey('retry_ai_button'),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppTheme.stamp,
                            foregroundColor: AppTheme.paper,
                            minimumSize: const Size.fromHeight(44),
                          ),
                          icon: _isRetryingAi
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: AppTheme.paper,
                                  ),
                                )
                              : const Icon(Icons.refresh_rounded, size: 18),
                          label: Text(
                            _isRetryingAi
                                ? 'MENGIRIM ULANG KE AI...'
                                : 'Coba Lagi Proses AI',
                          ),
                          onPressed: _isBusy ? null : _retryAiProcessing,
                        ),
                      ],
                      const SizedBox(height: 8),
                      OutlinedButton.icon(
                        key: const ValueKey('rerecord_audio_button'),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size.fromHeight(42),
                          backgroundColor: const Color(0xFFFFFDF7),
                        ),
                        icon: const Icon(Icons.mic_none_rounded, size: 18),
                        label: const Text('Rekam Ulang Audio'),
                        onPressed: _isBusy ? null : _rerecordAudio,
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 20),

              if (_errorMessage != null) ...[
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(
                    color: AppTheme.stampWash,
                    border: Border.all(color: AppTheme.stamp.withValues(alpha: 0.4)),
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.error_outline_rounded, color: AppTheme.stamp, size: 20),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          _errorMessage!,
                          key: const ValueKey('manual_error_text'),
                          style: const TextStyle(
                            color: AppTheme.stampDeep,
                            fontSize: 13,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
              ],

              Text(
                'Atau Isi Aktivitas Secara Manual',
                style: AppTheme.display(size: 17),
              ),
              const SizedBox(height: 8),
              TextFormField(
                key: const ValueKey('manual_text_field'),
                controller: _manualTextController,
                maxLines: 7,
                enabled: !_isBusy,
                decoration: const InputDecoration(
                  hintText:
                      'Contoh:\n1. Membantu mahasiswa praktikum struktur data\n2. Menjelaskan modul binary tree\n3. Mengecek kebersihan lab',
                  alignLabelWithHint: true,
                ),
                validator: (value) {
                  if (value == null || value.trim().isEmpty) {
                    return 'Aktivitas logbook wajib diisi';
                  }
                  return null;
                },
              ),
              const SizedBox(height: 16),

              const Text(
                'Alasan Input Manual (Opsional)',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppTheme.inkSoft,
                ),
              ),
              const SizedBox(height: 8),
              TextFormField(
                key: const ValueKey('reason_field'),
                controller: _reasonController,
                maxLines: 2,
                enabled: !_isBusy,
                decoration: const InputDecoration(
                  hintText: 'Misal: Ruangan bising / koneksi mikrofon terkendala',
                ),
              ),
              const SizedBox(height: 24),

              ElevatedButton.icon(
                key: const ValueKey('submit_manual_button'),
                icon: _isSubmitting
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.arrow_forward_rounded, size: 18),
                label: Text(
                  _isSubmitting
                      ? 'Menyimpan...'
                      : 'Simpan & Lanjutkan ke Konfirmasi',
                ),
                onPressed: _isBusy ? null : _submitFallback,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
