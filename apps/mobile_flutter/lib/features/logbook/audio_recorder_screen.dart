import 'dart:async';
import 'package:flutter/material.dart';

import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../attendance/attendance_repository.dart';
import 'audio_recorder_adapter.dart';
import 'manual_fallback_screen.dart';
import 'processing_poll_screen.dart';

/// Screen guiding the assistant through recording a voice logbook.
/// Enforces an explicit AI consent banner, 180s timer cap, 15 MB file size limit,
/// and in-memory preview before multipart upload.
class AudioRecorderScreen extends StatefulWidget {
  final String logbookId;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final AudioRecorderAdapter? recorderAdapter;
  final VoidCallback? onComplete;

  const AudioRecorderScreen({
    super.key,
    required this.logbookId,
    required this.attendanceRepository,
    required this.mutationStore,
    this.recorderAdapter,
    this.onComplete,
  });

  @override
  State<AudioRecorderScreen> createState() => _AudioRecorderScreenState();
}

class _AudioRecorderScreenState extends State<AudioRecorderScreen> {
  static const int maxDurationSeconds = 180;
  static const int maxSizeBytes = 15 * 1024 * 1024; // 15 MB

  late final AudioRecorderAdapter _adapter;
  StreamSubscription<Duration>? _durationSub;

  int _recordedSeconds = 0;
  AudioRecordingResult? _recordedResult;
  bool _isUploading = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _adapter = widget.recorderAdapter ?? DefaultAudioRecorderAdapter();
    _durationSub = _adapter.durationStream.listen((duration) {
      if (mounted) {
        setState(() {
          _recordedSeconds = duration.inSeconds;
        });

        // Max 180s guard
        if (_recordedSeconds >= maxDurationSeconds && _adapter.isRecording) {
          _stopRecording();
        }
      }
    });
  }

  @override
  void dispose() {
    _durationSub?.cancel();
    if (_adapter.isRecording) {
      _adapter.stopRecording();
    }
    if (_adapter.isPlaying) {
      _adapter.stopPlayback();
    }
    _adapter.dispose();
    super.dispose();
  }

  Future<void> _startRecording() async {
    setState(() {
      _errorMessage = null;
      _recordedSeconds = 0;
      _recordedResult = null;
    });

    try {
      final permitted = await _adapter.hasPermission();
      if (!permitted) {
        setState(() {
          _errorMessage = 'Izin mikrofon diperlukan untuk merekam logbook';
        });
        return;
      }

      await _adapter.startRecording();
      if (mounted) setState(() {});
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal memulai perekaman: $e';
        });
      }
    }
  }

  Future<void> _stopRecording() async {
    try {
      final result = await _adapter.stopRecording();

      // Guard 15 MB size limit
      if (result.bytes.length > maxSizeBytes) {
        if (mounted) {
          setState(() {
            _errorMessage = 'Ukuran file melebihi batas maksimal 15 MB';
            _recordedResult = null;
          });
        }
        return;
      }

      if (mounted) {
        setState(() {
          _recordedResult = result;
          _errorMessage = null;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal menghentikan rekaman: $e';
        });
      }
    }
  }

  Future<void> _togglePlayback() async {
    if (_recordedResult == null) return;

    try {
      if (_adapter.isPlaying) {
        await _adapter.stopPlayback();
      } else {
        await _adapter.startPlayback(_recordedResult!.bytes);
      }
      if (mounted) setState(() {});
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal memutar audio: $e';
        });
      }
    }
  }

  Future<void> _uploadAudio() async {
    if (_recordedResult == null || _isUploading) return;

    setState(() {
      _isUploading = true;
      _errorMessage = null;
    });

    try {
      await widget.attendanceRepository.uploadAudio(
        widget.logbookId,
        _recordedResult!.bytes,
        _recordedSeconds,
      );

      if (mounted) {
        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (context) => ProcessingPollScreen(
              logbookId: widget.logbookId,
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
          _isUploading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal mengunggah audio: $e';
          _isUploading = false;
        });
      }
    }
  }

  void _navigateToManualFallback() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (context) => ManualFallbackScreen(
          logbookId: widget.logbookId,
          attendanceRepository: widget.attendanceRepository,
          mutationStore: widget.mutationStore,
          onComplete: widget.onComplete,
        ),
      ),
    );
  }

  String _formatTimer(int totalSeconds) {
    final m = (totalSeconds ~/ 60).toString().padLeft(2, '0');
    final s = (totalSeconds % 60).toString().padLeft(2, '0');
    return '$m:$s';
  }

  @override
  Widget build(BuildContext context) {
    final isRecording = _adapter.isRecording;
    final isPlaying = _adapter.isPlaying;
    final hasRecording = _recordedResult != null;

    return Scaffold(
      backgroundColor: AppTheme.slate50,
      appBar: AppBar(
        title: const Text('Rekam Logbook Suara'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 12.0),
            child: TextButton(
              key: const ValueKey('manual_fallback_button'),
              style: TextButton.styleFrom(
                foregroundColor: AppTheme.indigo600,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              ),
              onPressed: _isUploading ? null : _navigateToManualFallback,
              child: const Text('Isi Manual', style: TextStyle(fontWeight: FontWeight.w600)),
            ),
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 20.0, vertical: 16.0),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Explicit AI Consent Banner
            Card(
              key: const ValueKey('ai_consent_banner'),
              color: AppTheme.indigo50,
              elevation: 0,
              shape: RoundedRectangleBorder(
                side: BorderSide(color: AppTheme.indigo500.withOpacity(0.3)),
                borderRadius: BorderRadius.circular(14),
              ),
              child: Padding(
                padding: const EdgeInsets.all(12.0),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: const [
                    Icon(
                      Icons.smart_toy_outlined,
                      color: AppTheme.indigo600,
                      size: 24,
                    ),
                    SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Pemberitahuan Pemrosesan AI',
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              fontSize: 13,
                              color: AppTheme.indigo600,
                            ),
                          ),
                          SizedBox(height: 3),
                          Text(
                            'Rekaman suara Anda akan diproses oleh kecerdasan buatan (AI) untuk membuat transkripsi dan draf logbook kegiatan asisten laboratorium secara otomatis. Anda dapat meninjau dan mengedit teks sebelum konfirmasi akhir.',
                            style: TextStyle(
                              fontSize: 12,
                              color: AppTheme.slate700,
                              height: 1.35,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),

            // Error display
            if (_errorMessage != null) ...[
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                decoration: BoxDecoration(
                  color: AppTheme.rose50,
                  border: Border.all(color: AppTheme.rose600.withOpacity(0.3)),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.error_outline_rounded, color: AppTheme.rose600, size: 18),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _errorMessage!,
                        style: const TextStyle(
                          color: AppTheme.rose900,
                          fontSize: 12,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
            ],

            // Recording visualization & timer card
            Card(
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 16.0, horizontal: 16.0),
                child: Column(
                  children: [
                    // Outer ring
                    Container(
                      width: 110,
                      height: 110,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: isRecording ? AppTheme.rose50 : AppTheme.slate100,
                        border: Border.all(
                          color: isRecording ? AppTheme.rose600 : AppTheme.slate200,
                          width: 2.5,
                        ),
                        boxShadow: isRecording
                            ? [
                                BoxShadow(
                                  color: AppTheme.rose600.withOpacity(0.2),
                                  blurRadius: 16,
                                  spreadRadius: 3,
                                ),
                              ]
                            : null,
                      ),
                      child: Center(
                        child: Icon(
                          isRecording ? Icons.mic_rounded : Icons.mic_none_rounded,
                          size: 48,
                          color: isRecording ? AppTheme.rose600 : AppTheme.slate600,
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Text(
                      _formatTimer(_recordedSeconds),
                      key: const ValueKey('recording_timer_text'),
                      style: TextStyle(
                        fontSize: 28,
                        fontWeight: FontWeight.w800,
                        color: isRecording ? AppTheme.rose600 : AppTheme.slate900,
                        letterSpacing: 1.0,
                      ),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'Maksimal 3 menit (180 detik)',
                      style: TextStyle(
                        fontSize: 11,
                        color: AppTheme.slate500,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),

            // Recording controls
            if (!hasRecording && !isRecording)
              ElevatedButton.icon(
                key: const ValueKey('record_button'),
                icon: const Icon(Icons.fiber_manual_record, color: Colors.white, size: 20),
                label: const Text('Mulai Merekam Suara'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.rose600,
                  foregroundColor: Colors.white,
                ),
                onPressed: _startRecording,
              )
            else if (isRecording)
              ElevatedButton.icon(
                key: const ValueKey('stop_button'),
                icon: const Icon(Icons.stop_rounded, size: 20),
                label: const Text('Selesai Merekam'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.slate900,
                  foregroundColor: Colors.white,
                ),
                onPressed: _stopRecording,
              )
            else ...[
              // Preview & Upload controls
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      key: const ValueKey('play_preview_button'),
                      icon: Icon(isPlaying ? Icons.stop_rounded : Icons.play_arrow_rounded, size: 20),
                      label: Text(isPlaying ? 'Stop' : 'Putar Audio'),
                      onPressed: _togglePlayback,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: OutlinedButton.icon(
                      key: const ValueKey('rerecord_button'),
                      icon: const Icon(Icons.refresh_rounded, size: 18),
                      label: const Text('Rekam Ulang'),
                      onPressed: _isUploading ? null : _startRecording,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              ElevatedButton.icon(
                key: const ValueKey('upload_audio_button'),
                icon: _isUploading
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.cloud_upload_rounded, size: 20),
                label: Text(_isUploading
                    ? 'Mengunggah...'
                    : 'Unggah & Proses dengan AI'),
                onPressed: _isUploading ? null : _uploadAudio,
              ),
              if (_errorMessage != null) ...[
                const SizedBox(height: 10),
                TextButton.icon(
                  key: const ValueKey('retry_upload_button'),
                  icon: const Icon(Icons.refresh_rounded, size: 16),
                  label: const Text('Coba Unggah Lagi'),
                  onPressed: _isUploading ? null : _uploadAudio,
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}
