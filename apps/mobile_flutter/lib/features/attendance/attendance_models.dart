/// Authoritative server timestamp formatter converting UTC ISO string
/// to Asia/Makassar (UTC+8) format: YYYY-MM-DD HH:mm WITA.
String formatWitaTimestamp(String utcIso) {
  final parsed = DateTime.parse(utcIso).toUtc();
  final wita = parsed.add(const Duration(hours: 8));

  final y = wita.year.toString().padLeft(4, '0');
  final m = wita.month.toString().padLeft(2, '0');
  final d = wita.day.toString().padLeft(2, '0');
  final hh = wita.hour.toString().padLeft(2, '0');
  final mm = wita.minute.toString().padLeft(2, '0');

  return '$y-$m-$d $hh:$mm WITA';
}

/// Representation of an attendance record from OpenAPI AttendanceRecord schema.
class AttendanceRecord {
  final String attendanceId;
  final String userId;
  final String labId;
  final String? labCode;
  final String? labName;
  final String businessDate;
  final String checkedInAt;
  final String? checkoutScannedAt;
  final String? checkedOutAt;
  final String? completedAt;
  final String status;
  final int version;

  const AttendanceRecord({
    required this.attendanceId,
    required this.userId,
    required this.labId,
    this.labCode,
    this.labName,
    required this.businessDate,
    required this.checkedInAt,
    this.checkoutScannedAt,
    this.checkedOutAt,
    this.completedAt,
    required this.status,
    required this.version,
  });

  factory AttendanceRecord.fromJson(Map<String, dynamic> json) =>
      AttendanceRecord(
        attendanceId: json['attendance_id'] as String,
        userId: json['user_id'] as String,
        labId: json['lab_id'] as String,
        labCode: json['lab_code'] as String?,
        labName: json['lab_name'] as String?,
        businessDate: json['business_date'] as String,
        checkedInAt: json['checked_in_at'] as String,
        checkoutScannedAt: json['checkout_scanned_at'] as String?,
        checkedOutAt: json['checked_out_at'] as String?,
        completedAt: json['completed_at'] as String?,
        status: json['status'] as String,
        version: json['version'] as int? ?? 1,
      );

  Map<String, dynamic> toJson() => {
        'attendance_id': attendanceId,
        'user_id': userId,
        'lab_id': labId,
        'lab_code': labCode,
        'lab_name': labName,
        'business_date': businessDate,
        'checked_in_at': checkedInAt,
        'checkout_scanned_at': checkoutScannedAt,
        'checked_out_at': checkedOutAt,
        'completed_at': completedAt,
        'status': status,
        'version': version,
      };
}

/// Representation of logbook detail conforming to OpenAPI LogbookDetail schema.
class LogbookDetail {
  final String logbookId;
  final String attendanceId;
  final String status;
  final bool hasAudio;
  final String? audioContentType;
  final int? audioSizeBytes;
  final String? rawTranscript;
  final String? aiFormattedText;
  final String? finalText;
  final String? source;
  final String? confirmedAt;
  final int version;

  const LogbookDetail({
    required this.logbookId,
    required this.attendanceId,
    required this.status,
    this.hasAudio = false,
    this.audioContentType,
    this.audioSizeBytes,
    this.rawTranscript,
    this.aiFormattedText,
    this.finalText,
    this.source,
    this.confirmedAt,
    required this.version,
  });

  factory LogbookDetail.fromJson(Map<String, dynamic> json) => LogbookDetail(
        logbookId: json['logbook_id'] as String,
        attendanceId: json['attendance_id'] as String,
        status: json['status'] as String,
        hasAudio: json['has_audio'] as bool? ?? false,
        audioContentType: json['audio_content_type'] as String?,
        audioSizeBytes: json['audio_size_bytes'] as int?,
        rawTranscript: json['raw_transcript'] as String?,
        aiFormattedText: json['ai_formatted_text'] as String?,
        finalText: json['final_text'] as String?,
        source: json['source'] as String?,
        confirmedAt: json['confirmed_at'] as String?,
        version: json['version'] as int? ?? 1,
      );

  Map<String, dynamic> toJson() => {
        'logbook_id': logbookId,
        'attendance_id': attendanceId,
        'status': status,
        'has_audio': hasAudio,
        'audio_content_type': audioContentType,
        'audio_size_bytes': audioSizeBytes,
        'raw_transcript': rawTranscript,
        'ai_formatted_text': aiFormattedText,
        'final_text': finalText,
        'source': source,
        'confirmed_at': confirmedAt,
        'version': version,
      };
}

/// Pagination metadata for list endpoints.
class PaginationMeta {
  final int page;
  final int limit;
  final int totalItems;
  final int totalPages;

  const PaginationMeta({
    required this.page,
    required this.limit,
    required this.totalItems,
    required this.totalPages,
  });

  factory PaginationMeta.fromJson(Map<String, dynamic> json) => PaginationMeta(
        page: json['page'] as int? ?? 1,
        limit: json['limit'] as int? ?? 20,
        totalItems: json['total_items'] as int? ?? 0,
        totalPages: json['total_pages'] as int? ?? 1,
      );

  Map<String, dynamic> toJson() => {
        'page': page,
        'limit': limit,
        'total_items': totalItems,
        'total_pages': totalPages,
      };
}

/// Response payload from GET /api/v1/attendance/current.
class CurrentAttendanceResponse {
  final String state;
  final AttendanceRecord? attendance;
  final LogbookDetail? logbook;
  final AttendanceRecord? lastCompletedAttendance;

  const CurrentAttendanceResponse({
    required this.state,
    this.attendance,
    this.logbook,
    this.lastCompletedAttendance,
  });

  factory CurrentAttendanceResponse.fromJson(Map<String, dynamic> json) =>
      CurrentAttendanceResponse(
        state: json['state'] as String,
        attendance: json['attendance'] != null
            ? AttendanceRecord.fromJson(json['attendance'] as Map<String, dynamic>)
            : null,
        logbook: json['logbook'] != null
            ? LogbookDetail.fromJson(json['logbook'] as Map<String, dynamic>)
            : null,
        lastCompletedAttendance: json['last_completed_attendance'] != null
            ? AttendanceRecord.fromJson(
                json['last_completed_attendance'] as Map<String, dynamic>)
            : null,
      );
}

/// Response payload from GET /api/v1/attendance/history.
class AttendanceHistoryResponse {
  final List<AttendanceRecord> items;
  final PaginationMeta pagination;

  const AttendanceHistoryResponse({
    required this.items,
    required this.pagination,
  });

  factory AttendanceHistoryResponse.fromJson(Map<String, dynamic> json) {
    final rawItems = json['items'] as List<dynamic>? ?? [];
    final items = rawItems
        .map((e) => AttendanceRecord.fromJson(e as Map<String, dynamic>))
        .toList();
    final pagination = PaginationMeta.fromJson(
      (json['pagination'] as Map<String, dynamic>?) ?? {},
    );
    return AttendanceHistoryResponse(items: items, pagination: pagination);
  }
}

/// Result returned from check-out mutation.
class CheckOutResult {
  final String attendanceId;
  final String logbookId;
  final String status;
  final String checkoutScannedAt;
  final String logbookStatus;

  const CheckOutResult({
    required this.attendanceId,
    required this.logbookId,
    required this.status,
    required this.checkoutScannedAt,
    required this.logbookStatus,
  });

  factory CheckOutResult.fromJson(Map<String, dynamic> json) => CheckOutResult(
        attendanceId: json['attendance_id'] as String,
        logbookId: json['logbook_id'] as String,
        status: json['status'] as String,
        checkoutScannedAt: json['checkout_scanned_at'] as String,
        logbookStatus: json['logbook_status'] as String,
      );
}

/// Result returned from logbook audio upload.
class AudioUploadResult {
  final String logbookId;
  final String jobId;
  final String status;
  final String audioContentType;
  final int audioSizeBytes;
  final String audioSha256;

  const AudioUploadResult({
    required this.logbookId,
    required this.jobId,
    required this.status,
    required this.audioContentType,
    required this.audioSizeBytes,
    required this.audioSha256,
  });

  factory AudioUploadResult.fromJson(Map<String, dynamic> json) =>
      AudioUploadResult(
        logbookId: json['logbook_id'] as String,
        jobId: json['job_id'] as String,
        status: json['status'] as String,
        audioContentType: json['audio_content_type'] as String,
        audioSizeBytes: json['audio_size_bytes'] as int,
        audioSha256: json['audio_sha256'] as String,
      );
}

/// Result returned from logbook confirmation.
class LogbookConfirmationResult {
  final String attendanceId;
  final String logbookId;
  final String attendanceStatus;
  final String logbookStatus;
  final String source;
  final String checkedOutAt;
  final String completedAt;

  const LogbookConfirmationResult({
    required this.attendanceId,
    required this.logbookId,
    required this.attendanceStatus,
    required this.logbookStatus,
    required this.source,
    required this.checkedOutAt,
    required this.completedAt,
  });

  factory LogbookConfirmationResult.fromJson(Map<String, dynamic> json) =>
      LogbookConfirmationResult(
        attendanceId: json['attendance_id'] as String,
        logbookId: json['logbook_id'] as String,
        attendanceStatus: json['attendance_status'] as String,
        logbookStatus: json['logbook_status'] as String,
        source: json['source'] as String,
        checkedOutAt: json['checked_out_at'] as String,
        completedAt: json['completed_at'] as String,
      );
}
