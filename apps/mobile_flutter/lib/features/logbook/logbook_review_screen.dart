import 'package:flutter/material.dart';

import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../attendance/attendance_models.dart';
import '../attendance/attendance_repository.dart';

/// Screen presenting AI-generated logbook draft alongside raw transcript for assistant review,
/// manual edits, mandatory acknowledgment checkbox, and final confirmation.
class LogbookReviewScreen extends StatefulWidget {
  final String logbookId;
  final LogbookDetail? initialDetail;
  final AttendanceRepository attendanceRepository;
  final PendingMutationStore mutationStore;
  final VoidCallback? onComplete;

  const LogbookReviewScreen({
    super.key,
    required this.logbookId,
    this.initialDetail,
    required this.attendanceRepository,
    required this.mutationStore,
    this.onComplete,
  });

  @override
  State<LogbookReviewScreen> createState() => _LogbookReviewScreenState();
}

class _LogbookReviewScreenState extends State<LogbookReviewScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _textController;

  bool _isLoading = false;
  bool _isSubmitting = false;
  bool _acknowledged = false;
  String? _errorMessage;
  LogbookDetail? _detail;

  @override
  void initState() {
    super.initState();
    _detail = widget.initialDetail;
    final initialText = _detail?.aiFormattedText ?? _detail?.finalText ?? '';
    _textController = TextEditingController(text: initialText);

    if (_detail == null) {
      _fetchDetail();
    }
  }

  @override
  void dispose() {
    _textController.dispose();
    super.dispose();
  }

  Future<void> _fetchDetail() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final detail = await widget.attendanceRepository.getLogbook(
        widget.logbookId,
      );
      if (mounted) {
        setState(() {
          _detail = detail;
          _textController.text =
              detail.aiFormattedText ?? detail.finalText ?? '';
          _isLoading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Gagal memuat draf logbook: $e';
          _isLoading = false;
        });
      }
    }
  }

  Future<void> _confirmLogbook() async {
    if (!_formKey.currentState!.validate() || !_acknowledged || _isSubmitting) {
      return;
    }

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    try {
      await widget.attendanceRepository.confirmLogbook(
        widget.logbookId,
        finalText: _textController.text.trim(),
        acknowledged: true,
      );

      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Row(
              children: const [
                Icon(Icons.check_circle_rounded, color: Colors.white, size: 20),
                SizedBox(width: 10),
                Expanded(
                  child: Text(
                    'Logbook berhasil dikonfirmasi dan presensi selesai!',
                    style: TextStyle(fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            backgroundColor: AppTheme.emerald600,
            behavior: SnackBarBehavior.floating,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
          ),
        );

        widget.onComplete?.call();
        // Pop all the way back to dashboard root if navigated from stack
        if (Navigator.of(context).canPop()) {
          Navigator.of(context).popUntil((route) => route.isFirst);
        }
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
          _errorMessage = 'Gagal mengonfirmasi logbook: $e';
          _isSubmitting = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final rawTranscript = _detail?.rawTranscript;

    return Scaffold(
      key: const ValueKey('logbook_review_view'),
      backgroundColor: AppTheme.slate50,
      appBar: AppBar(
        title: const Text('Review Logbook AI'),
      ),
      body: _isLoading
          ? const Center(
              child: CircularProgressIndicator(
                valueColor: AlwaysStoppedAnimation<Color>(AppTheme.indigo600),
              ),
            )
          : SingleChildScrollView(
              padding: const EdgeInsets.symmetric(horizontal: 20.0, vertical: 16.0),
              child: Form(
                key: _formKey,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Error and retry banner
                    if (_errorMessage != null) ...[
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: AppTheme.rose50,
                          border: Border.all(color: AppTheme.rose600.withOpacity(0.3)),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                const Icon(Icons.error_outline_rounded,
                                    color: AppTheme.rose600, size: 20),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    _errorMessage!,
                                    style: const TextStyle(
                                      color: AppTheme.rose900,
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
                                key: const ValueKey('retry_confirm_button'),
                                icon: const Icon(Icons.refresh_rounded, size: 16),
                                label: const Text('Coba Konfirmasi Lagi'),
                                style: TextButton.styleFrom(
                                  foregroundColor: AppTheme.rose900,
                                  backgroundColor: Colors.white,
                                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                ),
                                onPressed:
                                    _isSubmitting ? null : _confirmLogbook,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 16),
                    ],

                    // Reference: Raw Audio Transcript
                    if (rawTranscript != null && rawTranscript.isNotEmpty) ...[
                      Card(
                        child: ExpansionTile(
                          initiallyExpanded: true,
                          shape: const Border(),
                          title: const Text(
                            'Transkrip Rekaman Asli (Referensi)',
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              fontSize: 14,
                              color: AppTheme.slate900,
                            ),
                          ),
                          leading: const Icon(Icons.record_voice_over_rounded, color: AppTheme.indigo600, size: 22),
                          children: [
                            Container(
                              width: double.infinity,
                              padding: const EdgeInsets.all(14),
                              margin: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                              decoration: BoxDecoration(
                                color: AppTheme.slate100,
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: AppTheme.slate200),
                              ),
                              child: Text(
                                rawTranscript,
                                key: const ValueKey('raw_transcript_text'),
                                style: const TextStyle(
                                  fontStyle: FontStyle.italic,
                                  fontSize: 13,
                                  color: AppTheme.slate700,
                                  height: 1.45,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 16),
                    ],

                    // Editable AI Draft
                    const Text(
                      'Draf Logbook Terstruktur',
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: AppTheme.slate900,
                      ),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'Periksa dan sesuaikan teks kegiatan sesuai kebutuhan sebelum konfirmasi.',
                      style: TextStyle(
                        fontSize: 12,
                        color: AppTheme.slate500,
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      key: const ValueKey('ai_formatted_field'),
                      controller: _textController,
                      maxLines: 8,
                      enabled: !_isSubmitting,
                      decoration: const InputDecoration(
                        hintText: 'Tuliskan rincian kegiatan praktikum...',
                        alignLabelWithHint: true,
                      ),
                      validator: (value) {
                        if (value == null || value.trim().isEmpty) {
                          return 'Isi logbook tidak boleh kosong';
                        }
                        return null;
                      },
                    ),
                    const SizedBox(height: 20),

                    // Mandatory acknowledgment checkbox
                    Card(
                      child: CheckboxListTile(
                        key: const ValueKey('confirm_checkbox'),
                        value: _acknowledged,
                        activeColor: AppTheme.indigo600,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                        onChanged: _isSubmitting
                            ? null
                            : (val) {
                                setState(() {
                                  _acknowledged = val ?? false;
                                });
                              },
                        title: const Text(
                          'Saya telah memeriksa dan menyetujui logbook ini',
                          style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13, color: AppTheme.slate900),
                        ),
                        subtitle: const Text(
                          'Pernyataan bahwa isi logbook sesuai dengan aktivitas asistensi aktual di laboratorium.',
                          style: TextStyle(fontSize: 11, color: AppTheme.slate500),
                        ),
                        controlAffinity: ListTileControlAffinity.leading,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                      ),
                    ),
                    const SizedBox(height: 24),

                    // Confirm button
                    ElevatedButton.icon(
                      key: const ValueKey('confirm_button'),
                      icon: _isSubmitting
                          ? const SizedBox(
                              width: 20,
                              height: 20,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.check_circle_rounded, size: 20),
                      label: Text(
                        _isSubmitting
                            ? 'Menyimpan...'
                            : 'Konfirmasi & Selesai',
                      ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppTheme.emerald600,
                        foregroundColor: Colors.white,
                      ),
                      onPressed: (_acknowledged && !_isSubmitting)
                          ? _confirmLogbook
                          : null,
                    ),
                  ],
                ),
              ),
            ),
    );
  }
}
