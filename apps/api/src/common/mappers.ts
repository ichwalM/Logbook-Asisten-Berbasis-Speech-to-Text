import { RowDataPacket } from 'mysql2/promise';
import { toIsoUtc } from './uuid';

export interface AttendanceRow extends RowDataPacket {
  attendance_id: string;
  user_id: string;
  lab_id: string;
  lab_code: string | null;
  lab_name: string | null;
  room?: string | null;
  business_date: string | Date;
  checked_in_at: string;
  checkout_scanned_at: string | null;
  checked_out_at: string | null;
  completed_at: string | null;
  status: 'CHECKED_IN' | 'PENDING_LOGBOOK' | 'COMPLETED' | 'VOIDED';
  version: number;
}

export interface LogbookRow extends RowDataPacket {
  logbook_id: string;
  attendance_id: string;
  status: 'DRAFT' | 'AUDIO_PENDING' | 'PROCESSING' | 'READY_REVIEW' | 'MANUAL_REVIEW' | 'CONFIRMED';
  audio_bucket: string | null;
  audio_object_key: string | null;
  audio_content_type: string | null;
  audio_size_bytes: number | string | null;
  audio_duration_seconds: number | null;
  audio_sha256: string | null;
  audio_primary_node: 'minio-1' | 'minio-2' | null;
  replicated_to_secondary: number;
  replicated_at: string | null;
  raw_transcript: string | null;
  ai_formatted_text: string | null;
  final_text: string | null;
  source: 'AI_REVIEWED' | 'MANUAL_FALLBACK' | null;
  stt_provider: string | null;
  formatter_provider: string | null;
  confirmed_at: string | null;
  version: number;
}

export interface SttJobRow extends RowDataPacket {
  job_id: string;
  logbook_id: string;
  attendance_id: string;
  status: 'QUEUED' | 'LEASED' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED_FINAL';
  attempts: number;
  max_attempts: number;
  provider_used: string | null;
  formatter_provider_used: string | null;
  error_code: string | null;
  error_message: string | null;
}

export interface AttendanceRecordDto {
  attendance_id: string;
  user_id: string;
  lab_id: string;
  lab_code: string | null;
  lab_name: string | null;
  business_date: string;
  checked_in_at: string;
  checkout_scanned_at: string | null;
  checked_out_at: string | null;
  completed_at: string | null;
  status: 'CHECKED_IN' | 'PENDING_LOGBOOK' | 'COMPLETED' | 'VOIDED';
  version: number;
}

export interface SttJobSummaryDto {
  job_id: string;
  status: 'QUEUED' | 'LEASED' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED_FINAL';
  attempts: number;
  max_attempts: number;
  provider_used: string | null;
  formatter_provider_used: string | null;
  error_code: string | null;
  error_message: string | null;
}

export interface LogbookDetailDto {
  logbook_id: string;
  attendance_id: string;
  status: 'DRAFT' | 'AUDIO_PENDING' | 'PROCESSING' | 'READY_REVIEW' | 'MANUAL_REVIEW' | 'CONFIRMED';
  has_audio: boolean;
  audio_content_type: string | null;
  audio_size_bytes: number | null;
  audio_sha256: string | null;
  audio_primary_node: 'minio-1' | 'minio-2' | null;
  replicated_to_secondary: boolean;
  raw_transcript: string | null;
  ai_formatted_text: string | null;
  final_text: string | null;
  source: 'AI_REVIEWED' | 'MANUAL_FALLBACK' | null;
  stt_provider: string | null;
  formatter_provider: string | null;
  confirmed_at: string | null;
  version: number;
  job: SttJobSummaryDto | null;
}

export interface PaginationMetaDto {
  page: number;
  limit: number;
  total_items: number;
  total_pages: number;
}

export function formatBusinessDateStr(value: string | Date): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

export function mapAttendanceRecord(row: AttendanceRow): AttendanceRecordDto {
  return {
    attendance_id: row.attendance_id,
    user_id: row.user_id,
    lab_id: row.lab_id,
    lab_code: row.lab_code ?? null,
    lab_name: row.lab_name ?? null,
    business_date: formatBusinessDateStr(row.business_date),
    checked_in_at: toIsoUtc(row.checked_in_at) ?? new Date().toISOString(),
    checkout_scanned_at: toIsoUtc(row.checkout_scanned_at),
    checked_out_at: toIsoUtc(row.checked_out_at),
    completed_at: toIsoUtc(row.completed_at),
    status: row.status,
    version: Number(row.version ?? 1),
  };
}

export function mapSttJobSummary(row: SttJobRow | null | undefined): SttJobSummaryDto | null {
  if (!row) return null;
  return {
    job_id: row.job_id,
    status: row.status,
    attempts: Number(row.attempts ?? 0),
    max_attempts: Number(row.max_attempts ?? 4),
    provider_used: row.provider_used ?? null,
    formatter_provider_used: row.formatter_provider_used ?? null,
    error_code: row.error_code ?? null,
    error_message: row.error_message ?? null,
  };
}

export function mapLogbookDetail(
  row: LogbookRow,
  job?: SttJobRow | null,
): LogbookDetailDto {
  return {
    logbook_id: row.logbook_id,
    attendance_id: row.attendance_id,
    status: row.status,
    has_audio: Boolean(row.audio_object_key),
    audio_content_type: row.audio_content_type ?? null,
    audio_size_bytes:
      row.audio_size_bytes !== null && row.audio_size_bytes !== undefined
        ? Number(row.audio_size_bytes)
        : null,
    audio_sha256: row.audio_sha256 ?? null,
    audio_primary_node: row.audio_primary_node ?? null,
    replicated_to_secondary: Boolean(row.replicated_to_secondary),
    raw_transcript: row.raw_transcript ?? null,
    ai_formatted_text: row.ai_formatted_text ?? null,
    final_text: row.final_text ?? null,
    source: row.source ?? null,
    stt_provider: row.stt_provider ?? null,
    formatter_provider: row.formatter_provider ?? null,
    confirmed_at: toIsoUtc(row.confirmed_at),
    version: Number(row.version ?? 1),
    job: mapSttJobSummary(job),
  };
}

export function buildPagination(page: number, limit: number, totalItems: number): PaginationMetaDto {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const safePage = Math.max(1, page);
  const totalPages = Math.max(1, Math.ceil(totalItems / safeLimit));
  return {
    page: safePage,
    limit: safeLimit,
    total_items: totalItems,
    total_pages: totalPages,
  };
}
