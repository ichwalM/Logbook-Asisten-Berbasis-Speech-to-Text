export type UserRole = 'ADMIN' | 'ASSISTANT';
export type AccountStatus = 'ACTIVE' | 'DISABLED';

export type AttendanceStatus = 'CHECKED_IN' | 'PENDING_LOGBOOK' | 'COMPLETED' | 'VOIDED';

export type LogbookStatus =
  | 'DRAFT'
  | 'AUDIO_PENDING'
  | 'PROCESSING'
  | 'READY_REVIEW'
  | 'MANUAL_REVIEW'
  | 'CONFIRMED';

export type LogbookSource = 'AI_REVIEWED' | 'MANUAL_FALLBACK';

export type JobStatus = 'QUEUED' | 'LEASED' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED_FINAL';

export interface ResponseMeta {
  request_id: string;
  server_time: string;
  instance_id?: string;
}

export interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  meta?: ResponseMeta;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total_items: number;
  total_pages: number;
}

export interface PaginatedList<T> {
  items: T[];
  pagination: PaginationMeta;
}

export interface UserProfile {
  user_id: string;
  nim: string;
  email: string;
  full_name: string;
  role: UserRole;
  status: AccountStatus;
  created_at?: string;
}

export interface LoginResponse {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: UserProfile;
}

export interface HealthStatus {
  status: 'ok' | 'degraded';
  service: string;
  instance_id: string;
  db: 'ok' | 'error';
  minio?: {
    primary: 'ok' | 'degraded' | 'error';
    secondary: 'ok' | 'degraded' | 'error';
  };
  uptime_seconds?: number;
  timestamp: string;
}

export interface LaboratoryDetail {
  lab_id: string;
  lab_code: string;
  name: string;
  room?: string | null;
  status: AccountStatus;
  qr_version: number;
  qr_payload: string;
  qr_rotated_at?: string;
}

export interface SttJobSummary {
  job_id: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  provider_used?: string | null;
  formatter_provider_used?: string | null;
  error_code?: string | null;
  error_message?: string | null;
}

export interface LogbookDetail {
  logbook_id: string;
  attendance_id: string;
  status: LogbookStatus;
  has_audio: boolean;
  audio_content_type?: string | null;
  audio_size_bytes?: number | null;
  audio_sha256?: string | null;
  audio_primary_node?: 'minio-1' | 'minio-2' | null;
  replicated_to_secondary?: boolean;
  raw_transcript?: string | null;
  ai_formatted_text?: string | null;
  final_text?: string | null;
  source?: LogbookSource | null;
  stt_provider?: string | null;
  formatter_provider?: string | null;
  confirmed_at?: string | null;
  version: number;
  job?: SttJobSummary | null;
}

export interface AttendanceRecord {
  attendance_id: string;
  user_id: string;
  lab_id: string;
  lab_code?: string | null;
  lab_name?: string | null;
  business_date: string;
  checked_in_at: string;
  checkout_scanned_at?: string | null;
  checked_out_at?: string | null;
  completed_at?: string | null;
  status: AttendanceStatus;
  version: number;
}

export interface AdminAttendanceItem extends AttendanceRecord {
  assistant?: {
    user_id: string;
    nim: string;
    email?: string;
    full_name: string;
  };
  room?: string | null;
  logbook?: LogbookDetail | null;
}

export interface AuditLogEntry {
  audit_id: string;
  event_type: string;
  actor_user_id?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface AdminAttendanceDetail extends AdminAttendanceItem {
  audit_logs?: AuditLogEntry[];
}

export interface AdminLogbookItem extends LogbookDetail {
  assistant?: {
    user_id: string;
    nim: string;
    full_name: string;
  };
  lab?: {
    lab_id: string;
    lab_code: string;
    lab_name: string;
    room?: string | null;
  };
  attendance?: {
    business_date: string;
    checked_in_at: string;
    checkout_scanned_at?: string | null;
    checked_out_at?: string | null;
    completed_at?: string | null;
    status: AttendanceStatus;
  };
}

export interface AdminSummaryResponse {
  date: string;
  stats: {
    total_sessions: number;
    active_count: number;
    pending_logbook_count: number;
    completed_count: number;
    total_labs: number;
    active_assistants: number;
  };
  lab_activity: Array<{
    lab_id: string;
    lab_code: string;
    lab_name: string;
    room?: string | null;
    session_count: number;
  }>;
  pending_queue: AdminAttendanceItem[];
  recent_sessions: AdminAttendanceItem[];
  system_status?: {
    instance_id: string;
    db_status: string;
    minio_primary: string;
    minio_secondary: string;
    queued_stt_jobs: number;
    queued_replication_jobs: number;
  };
}

export interface CreateUserInput {
  nim: string;
  email: string;
  full_name: string;
  password: string;
  role: UserRole;
}

export interface UpdateUserInput {
  nim?: string;
  email?: string;
  full_name?: string;
  role?: UserRole;
  status?: AccountStatus;
  password?: string;
}

export interface CreateLaboratoryInput {
  lab_code: string;
  name: string;
  room?: string;
}

export interface UpdateLaboratoryInput {
  name?: string;
  room?: string;
  status?: AccountStatus;
}
