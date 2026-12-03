import '../../core/idempotency/pending_mutation_store.dart';
import '../../core/network/api_client.dart';
import 'attendance_models.dart';

/// Repository managing attendance sessions, QR check-in/out, and logbook operations.
/// Enforces client-side persistent idempotency keys for mutations.
class AttendanceRepository {
  final ApiClient apiClient;
  final PendingMutationStore mutationStore;

  const AttendanceRepository({
    required this.apiClient,
    required this.mutationStore,
  });

  /// Fetches current active attendance and pending logbook state.
  Future<CurrentAttendanceResponse> getCurrentAttendance() async {
    final response = await apiClient.get('/api/v1/attendance/current');
    return CurrentAttendanceResponse.fromJson(
      response.data as Map<String, dynamic>,
    );
  }

  /// Fetches paginated attendance history for the authenticated assistant.
  Future<AttendanceHistoryResponse> getHistory({
    int page = 1,
    int limit = 20,
    String? status,
  }) async {
    final queryParams = <String, String>{
      'page': page.toString(),
      'limit': limit.toString(),
      if (status != null && status.isNotEmpty) 'status': status,
    };
    final queryString = Uri(queryParameters: queryParams).query;
    final path = '/api/v1/attendance/history${queryString.isNotEmpty ? '?$queryString' : ''}';

    final response = await apiClient.get(path);
    return AttendanceHistoryResponse.fromJson(
      response.data as Map<String, dynamic>,
    );
  }

  /// Performs check-in by scanning QR code payload with optional geofence coordinates.
  /// Idempotency key is retained on failure and cleared only on 200/201 success.
  Future<AttendanceRecord> checkIn(
    String qrPayload, {
    double? latitude,
    double? longitude,
    double? accuracyMeters,
  }) async {
    const scopeKey = 'mutation_check_in';
    final payload = <String, dynamic>{
      'qr_payload': qrPayload,
      if (latitude != null) 'latitude': latitude,
      if (longitude != null) 'longitude': longitude,
      if (accuracyMeters != null) 'accuracy_meters': accuracyMeters,
    };
    final fingerprint = computePayloadFingerprint(payload);
    final idempotencyKey = await mutationStore.getOrCreateKey(scopeKey, fingerprint);

    try {
      final response = await apiClient.post(
        '/api/v1/attendance/check-in',
        headers: {'Idempotency-Key': idempotencyKey},
        body: payload,
      );

      await mutationStore.clearKey(scopeKey);
      return AttendanceRecord.fromJson(response.data as Map<String, dynamic>);
    } catch (_) {
      // Retain idempotency key for exact retry
      rethrow;
    }
  }

  /// Performs check-out transition to PENDING_LOGBOOK with optional geofence coordinates.
  /// Idempotency key is retained on failure and cleared only on 200 success.
  Future<CheckOutResult> checkOut(
    String attendanceId,
    String qrPayload, {
    double? latitude,
    double? longitude,
    double? accuracyMeters,
  }) async {
    final scopeKey = 'mutation_check_out_$attendanceId';
    final payload = <String, dynamic>{
      'qr_payload': qrPayload,
      if (latitude != null) 'latitude': latitude,
      if (longitude != null) 'longitude': longitude,
      if (accuracyMeters != null) 'accuracy_meters': accuracyMeters,
    };
    final fingerprint = computePayloadFingerprint(payload);
    final idempotencyKey = await mutationStore.getOrCreateKey(scopeKey, fingerprint);

    try {
      final response = await apiClient.post(
        '/api/v1/attendance/$attendanceId/check-out',
        headers: {'Idempotency-Key': idempotencyKey},
        body: payload,
      );

      await mutationStore.clearKey(scopeKey);
      return CheckOutResult.fromJson(response.data as Map<String, dynamic>);
    } catch (_) {
      // Retain idempotency key for retry
      rethrow;
    }
  }

  /// Uploads audio recording via multipart to queue AI STT and formatting.
  /// Idempotency key is retained on failure and cleared only on 202 success.
  Future<AudioUploadResult> uploadAudio(
    String logbookId,
    List<int> audioBytes,
    int durationSeconds,
  ) async {
    final scopeKey = 'mutation_audio_$logbookId';
    final fingerprint = computePayloadFingerprint({
      'logbook_id': logbookId,
      'byte_count': audioBytes.length,
      'duration_seconds': durationSeconds,
    });
    final idempotencyKey = await mutationStore.getOrCreateKey(scopeKey, fingerprint);

    try {
      final response = await apiClient.postMultipart(
        '/api/v1/logbooks/$logbookId/audio',
        headers: {'Idempotency-Key': idempotencyKey},
        fileBytes: audioBytes,
        filename: 'logbook_$logbookId.m4a',
        fields: {'duration_seconds': durationSeconds.toString()},
      );

      await mutationStore.clearKey(scopeKey);
      return AudioUploadResult.fromJson(response.data as Map<String, dynamic>);
    } catch (_) {
      // Retain idempotency key for retry
      rethrow;
    }
  }

  /// Polls or inspects current state of logbook and transcription draft.
  Future<LogbookDetail> getLogbook(String logbookId) async {
    final response = await apiClient.get('/api/v1/logbooks/$logbookId');
    return LogbookDetail.fromJson(response.data as Map<String, dynamic>);
  }

  /// Confirms reviewed or manual logbook text, marking attendance COMPLETED.
  /// Idempotency key is retained on failure and cleared only on 200 success.
  Future<LogbookConfirmationResult> confirmLogbook(
    String logbookId, {
    required String finalText,
    required bool acknowledged,
  }) async {
    final scopeKey = 'mutation_confirm_$logbookId';
    final payload = {
      'final_text': finalText,
      'acknowledged': acknowledged,
    };
    final fingerprint = computePayloadFingerprint(payload);
    final idempotencyKey = await mutationStore.getOrCreateKey(scopeKey, fingerprint);

    try {
      final response = await apiClient.post(
        '/api/v1/logbooks/$logbookId/confirm',
        headers: {'Idempotency-Key': idempotencyKey},
        body: payload,
      );

      await mutationStore.clearKey(scopeKey);
      return LogbookConfirmationResult.fromJson(
        response.data as Map<String, dynamic>,
      );
    } catch (_) {
      // Retain idempotency key for retry
      rethrow;
    }
  }

  /// Retries AI transcription & formatting on existing uploaded audio.
  /// Idempotency key is retained on failure and cleared on 202/200 success.
  Future<LogbookDetail> retryLogbookAi(String logbookId) async {
    final scopeKey = 'mutation_retry_ai_$logbookId';
    final fingerprint = computePayloadFingerprint({
      'logbook_id': logbookId,
      'action': 'retry_ai',
    });
    final idempotencyKey = await mutationStore.getOrCreateKey(scopeKey, fingerprint);

    try {
      final response = await apiClient.post(
        '/api/v1/logbooks/$logbookId/retry',
        headers: {'Idempotency-Key': idempotencyKey},
        body: const <String, dynamic>{},
      );

      await mutationStore.clearKey(scopeKey);
      return LogbookDetail.fromJson(response.data as Map<String, dynamic>);
    } catch (_) {
      // Retain idempotency key for exact retry
      rethrow;
    }
  }

  /// Submits manual fallback logbook text when AI fails or manual review is selected.
  Future<LogbookDetail> submitManualFallback(
    String logbookId, {
    required String finalText,
  }) async {
    final scopeKey = 'mutation_manual_fallback_$logbookId';
    final payload = {'final_text': finalText};
    final fingerprint = computePayloadFingerprint(payload);
    final idempotencyKey = await mutationStore.getOrCreateKey(scopeKey, fingerprint);

    try {
      final response = await apiClient.post(
        '/api/v1/logbooks/$logbookId/manual-fallback',
        headers: {'Idempotency-Key': idempotencyKey},
        body: payload,
      );

      await mutationStore.clearKey(scopeKey);
      return LogbookDetail.fromJson(response.data as Map<String, dynamic>);
    } catch (_) {
      // Retain idempotency key for retry
      rethrow;
    }
  }
}
