import 'dart:async';
import 'package:flutter/material.dart';

import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/theme/app_theme.dart';
import '../attendance/attendance_repository.dart';
import 'audio_recorder_adapter.dart';
import 'logbook_review_screen.dart';
import 'manual_fallback_screen.dart';

/// Screen presenting polling state with progress animation while backend AI
/// transcribes and formats the logbook draft.
class ProcessingPollScreen extends StatefulWidget {
  final String logbookId;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final Duration pollInterval;
  final AudioRecorderAdapter? recorderAdapter;
  final VoidCallback? onComplete;

  const ProcessingPollScreen({
    super.key,
    required this.logbookId,
    required this.attendanceRepository,
    required this.mutationStore,
    this.pollInterval = const Duration(seconds: 3),
    this.recorderAdapter,
    this.onComplete,
  });

  @override
  State<ProcessingPollScreen> createState() => _ProcessingPollScreenState();
}

class _ProcessingPollScreenState extends State<ProcessingPollScreen> {
  Timer? _pollTimer;
  int _pollCount = 0;
  bool _isDisposed = false;
  String? _statusMessage;

  @override
  void initState() {
    super.initState();
    _startPolling();
  }

  @override
  void dispose() {
    _isDisposed = true;
    _pollTimer?.cancel();
    super.dispose();
  }

  void _startPolling() {
    _pollLogbook();
    _pollTimer = Timer.periodic(widget.pollInterval, (_) {
      _pollLogbook();
    });
  }

  Future<void> _pollLogbook() async {
    if (_isDisposed) return;

    setState(() {
      _pollCount++;
    });

    try {
      final logbook = await widget.attendanceRepository.getLogbook(
        widget.logbookId,
      );

      if (_isDisposed || !mounted) return;

      if (logbook.status == 'READY_REVIEW') {
        _pollTimer?.cancel();
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (context) => LogbookReviewScreen(
              logbookId: widget.logbookId,
              initialDetail: logbook,
              attendanceRepository: widget.attendanceRepository,
              mutationStore: widget.mutationStore,
              onComplete: widget.onComplete,
            ),
          ),
        );
      } else if (logbook.status == 'MANUAL_REVIEW') {
        _pollTimer?.cancel();
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (context) => ManualFallbackScreen(
              logbookId: widget.logbookId,
              attendanceRepository: widget.attendanceRepository,
              mutationStore: widget.mutationStore,
              audioAvailable: logbook.hasAudio,
              recorderAdapter: widget.recorderAdapter,
              pollInterval: widget.pollInterval,
              onComplete: widget.onComplete,
            ),
          ),
        );
      } else {
        setState(() {
          _statusMessage = 'Status: ${logbook.status}';
        });
      }
    } catch (_) {
      // Continue polling on transient network hiccups
    }
  }

  void _switchToManual() {
    _pollTimer?.cancel();
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(
        builder: (context) => ManualFallbackScreen(
          logbookId: widget.logbookId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          audioAvailable: true,
          recorderAdapter: widget.recorderAdapter,
          pollInterval: widget.pollInterval,
          onComplete: widget.onComplete,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTheme.slate50,
      appBar: AppBar(
        title: const Text('Memproses Logbook AI'),
        automaticallyImplyLeading: false,
      ),
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24.0),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 36.0),
                  child: Column(
                    children: [
                      Container(
                        width: 88,
                        height: 88,
                        decoration: BoxDecoration(
                          color: AppTheme.indigo50,
                          borderRadius: BorderRadius.circular(28),
                          border: Border.all(color: AppTheme.indigo500.withOpacity(0.2)),
                        ),
                        child: const Center(
                          child: SizedBox(
                            key: ValueKey('polling_progress_indicator'),
                            width: 44,
                            height: 44,
                            child: CircularProgressIndicator(
                              strokeWidth: 3.5,
                              valueColor: AlwaysStoppedAnimation<Color>(AppTheme.indigo600),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 24),
                      const Text(
                        'AI Sedang Memproses Rekaman',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                          color: AppTheme.slate900,
                          letterSpacing: -0.2,
                        ),
                      ),
                      const SizedBox(height: 10),
                      const Text(
                        'Audio sedang ditranskripsikan dan dirapikan menjadi draf logbook kegiatan asisten laboratorium.',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 13,
                          color: AppTheme.slate600,
                          height: 1.4,
                        ),
                      ),
                      const SizedBox(height: 24),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                        decoration: BoxDecoration(
                          color: AppTheme.indigo50,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: AppTheme.indigo500.withOpacity(0.2)),
                        ),
                        child: Text(
                          'Pemeriksaan status ke-$_pollCount...',
                          key: const ValueKey('polling_counter'),
                          style: const TextStyle(
                            fontSize: 12,
                            color: AppTheme.indigo600,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                      if (_statusMessage != null) ...[
                        const SizedBox(height: 10),
                        Text(
                          _statusMessage!,
                          style: const TextStyle(fontSize: 12, color: AppTheme.slate500),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 28),
              OutlinedButton.icon(
                key: const ValueKey('switch_to_manual_button'),
                icon: const Icon(Icons.edit_note_rounded, size: 20),
                label: const Text('Beralih ke Input Manual'),
                onPressed: _switchToManual,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
