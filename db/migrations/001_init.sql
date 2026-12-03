-- Sistem Presensi Asisten Terdistribusi
-- Migration 001: Initial MySQL 8.0 InnoDB Cluster-compatible schema
-- Every table uses InnoDB, utf8mb4, explicit PRIMARY KEY, and UTC DATETIME(3).

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(128) NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  user_id CHAR(36) NOT NULL,
  nim VARCHAR(32) NOT NULL,
  email VARCHAR(191) NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('ASSISTANT','ADMIN') NOT NULL DEFAULT 'ASSISTANT',
  status ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_users_nim (nim),
  UNIQUE KEY uq_users_email (email),
  INDEX idx_users_role_status (role, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_sessions (
  session_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  refresh_token_hash CHAR(64) NOT NULL,
  device_label VARCHAR(120) NULL,
  expires_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (session_id),
  UNIQUE KEY uq_auth_sessions_token_hash (refresh_token_hash),
  INDEX idx_auth_sessions_user (user_id, revoked_at, expires_at),
  CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS labs (
  lab_id CHAR(36) NOT NULL,
  lab_code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  room VARCHAR(120) NULL,
  status ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (lab_id),
  UNIQUE KEY uq_labs_code (lab_code),
  INDEX idx_labs_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lab_qr_codes (
  qr_id CHAR(36) NOT NULL,
  lab_id CHAR(36) NOT NULL,
  qr_version INT UNSIGNED NOT NULL,
  qr_token VARCHAR(128) NOT NULL,
  qr_payload VARCHAR(255) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  rotated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (qr_id),
  UNIQUE KEY uq_lab_qr_token (qr_token),
  UNIQUE KEY uq_lab_qr_payload (qr_payload),
  UNIQUE KEY uq_lab_qr_version (lab_id, qr_version),
  INDEX idx_lab_qr_active (lab_id, is_active),
  CONSTRAINT fk_lab_qr_lab FOREIGN KEY (lab_id) REFERENCES labs (lab_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attendance_sessions (
  attendance_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  lab_id CHAR(36) NOT NULL,
  business_date DATE NOT NULL,
  checked_in_at DATETIME(3) NOT NULL,
  checkout_scanned_at DATETIME(3) NULL,
  checked_out_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  status ENUM('CHECKED_IN','PENDING_LOGBOOK','COMPLETED','VOIDED') NOT NULL DEFAULT 'CHECKED_IN',
  active_user_guard CHAR(36) GENERATED ALWAYS AS (
    IF(status IN ('CHECKED_IN','PENDING_LOGBOOK'), user_id, NULL)
  ) STORED,
  checkin_latitude DECIMAL(10,7) NULL,
  checkin_longitude DECIMAL(10,7) NULL,
  checkout_latitude DECIMAL(10,7) NULL,
  checkout_longitude DECIMAL(10,7) NULL,
  void_reason VARCHAR(255) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (attendance_id),
  UNIQUE KEY uq_attendance_one_active_per_user (active_user_guard),
  INDEX idx_attendance_user_checked_in (user_id, checked_in_at),
  INDEX idx_attendance_business_date (business_date, status),
  INDEX idx_attendance_lab_date (lab_id, business_date),
  CONSTRAINT fk_attendance_user FOREIGN KEY (user_id) REFERENCES users (user_id),
  CONSTRAINT fk_attendance_lab FOREIGN KEY (lab_id) REFERENCES labs (lab_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS logbooks (
  logbook_id CHAR(36) NOT NULL,
  attendance_id CHAR(36) NOT NULL,
  status ENUM('DRAFT','AUDIO_PENDING','PROCESSING','READY_REVIEW','MANUAL_REVIEW','CONFIRMED') NOT NULL DEFAULT 'DRAFT',
  audio_bucket VARCHAR(128) NULL,
  audio_object_key VARCHAR(255) NULL,
  audio_content_type VARCHAR(100) NULL,
  audio_size_bytes BIGINT UNSIGNED NULL,
  audio_duration_seconds INT UNSIGNED NULL,
  audio_sha256 CHAR(64) NULL,
  audio_primary_node ENUM('minio-1','minio-2') NULL,
  replicated_to_secondary TINYINT(1) NOT NULL DEFAULT 0,
  replicated_at DATETIME(3) NULL,
  raw_transcript MEDIUMTEXT NULL,
  ai_formatted_text MEDIUMTEXT NULL,
  final_text MEDIUMTEXT NULL,
  source ENUM('AI_REVIEWED','MANUAL_FALLBACK') NULL,
  stt_provider VARCHAR(64) NULL,
  formatter_provider VARCHAR(64) NULL,
  confirmed_at DATETIME(3) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (logbook_id),
  UNIQUE KEY uq_logbooks_attendance (attendance_id),
  INDEX idx_logbooks_status (status, updated_at),
  CONSTRAINT fk_logbooks_attendance FOREIGN KEY (attendance_id) REFERENCES attendance_sessions (attendance_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stt_jobs (
  job_id CHAR(36) NOT NULL,
  logbook_id CHAR(36) NOT NULL,
  attendance_id CHAR(36) NOT NULL,
  status ENUM('QUEUED','LEASED','RETRY_WAIT','SUCCEEDED','FAILED_FINAL') NOT NULL DEFAULT 'QUEUED',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 4,
  lease_owner VARCHAR(128) NULL,
  lease_token CHAR(36) NULL,
  lease_expires_at DATETIME(3) NULL,
  next_attempt_at DATETIME(3) NULL,
  provider_used VARCHAR(64) NULL,
  formatter_provider_used VARCHAR(64) NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  error_code VARCHAR(64) NULL,
  error_message TEXT NULL,
  started_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (job_id),
  UNIQUE KEY uq_stt_jobs_idempotency (idempotency_key),
  INDEX idx_stt_jobs_claim (status, next_attempt_at, lease_expires_at),
  INDEX idx_stt_jobs_logbook (logbook_id),
  CONSTRAINT fk_stt_jobs_logbook FOREIGN KEY (logbook_id) REFERENCES logbooks (logbook_id),
  CONSTRAINT fk_stt_jobs_attendance FOREIGN KEY (attendance_id) REFERENCES attendance_sessions (attendance_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audio_replication_jobs (
  job_id CHAR(36) NOT NULL,
  logbook_id CHAR(36) NOT NULL,
  source_node ENUM('minio-1','minio-2') NOT NULL,
  target_node ENUM('minio-1','minio-2') NOT NULL,
  bucket VARCHAR(128) NOT NULL,
  object_key VARCHAR(255) NOT NULL,
  expected_sha256 CHAR(64) NOT NULL,
  status ENUM('QUEUED','LEASED','RETRY_WAIT','SUCCEEDED','FAILED_FINAL') NOT NULL DEFAULT 'QUEUED',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 20,
  lease_owner VARCHAR(128) NULL,
  lease_token CHAR(36) NULL,
  lease_expires_at DATETIME(3) NULL,
  next_attempt_at DATETIME(3) NULL,
  error_message TEXT NULL,
  completed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (job_id),
  UNIQUE KEY uq_repl_logbook_target (logbook_id, target_node, object_key),
  INDEX idx_repl_jobs_claim (status, next_attempt_at, lease_expires_at),
  CONSTRAINT fk_repl_jobs_logbook FOREIGN KEY (logbook_id) REFERENCES logbooks (logbook_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS idempotency_keys (
  operation_key VARCHAR(255) NOT NULL,
  actor_id CHAR(36) NOT NULL,
  operation VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_fingerprint CHAR(64) NOT NULL,
  target_entity_type VARCHAR(64) NULL,
  target_id CHAR(36) NULL,
  http_status INT UNSIGNED NOT NULL,
  response_body LONGTEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (operation_key),
  INDEX idx_idem_actor_created (actor_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  audit_id CHAR(36) NOT NULL,
  actor_user_id CHAR(36) NULL,
  actor_role VARCHAR(32) NULL,
  event_type VARCHAR(64) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id CHAR(36) NULL,
  request_id VARCHAR(64) NULL,
  instance_id VARCHAR(64) NULL,
  metadata_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (audit_id),
  INDEX idx_audit_entity (entity_type, entity_id, created_at),
  INDEX idx_audit_actor (actor_user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
