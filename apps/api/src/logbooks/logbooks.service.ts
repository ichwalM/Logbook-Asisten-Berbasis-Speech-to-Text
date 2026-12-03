import { HttpStatus, Injectable } from '@nestjs/common';
import path from 'path';
import { RowDataPacket } from 'mysql2/promise';
import { AuditService } from '../common/audit.service';
import { AppConfig } from '../common/config';
import { AppError } from '../common/envelope';
import { IdempotencyService } from '../common/idempotency.service';
import {
  formatBusinessDateStr,
  LogbookDetailDto,
  LogbookRow,
  mapLogbookDetail,
  SttJobRow,
} from '../common/mappers';
import { generateUuidV7, sha256Hex, toIsoUtc, toMysqlDatetime } from '../common/uuid';
import { DatabaseService } from '../db/database.service';
import { MinioDownloadResult, MinioStorageService } from '../storage/minio.service';

interface LogbookWithAttendanceRow extends LogbookRow {
  owner_user_id: string;
  business_date: string | Date;
  attendance_status: 'CHECKED_IN' | 'PENDING_LOGBOOK' | 'COMPLETED' | 'VOIDED';
  checkout_scanned_at: string | null;
}

export interface AudioUploadResultDto {
  logbook_id: string;
  job_id: string;
  status: 'PROCESSING';
  audio_content_type: string;
  audio_size_bytes: number;
  audio_sha256: string;
  stored_node: 'minio-1' | 'minio-2';
}

export interface LogbookConfirmationResultDto {
  attendance_id: string;
  logbook_id: string;
  attendance_status: 'COMPLETED';
  logbook_status: 'CONFIRMED';
  source: 'AI_REVIEWED' | 'MANUAL_FALLBACK';
  checked_out_at: string;
  completed_at: string;
}

const AUDIO_FORMAT_BY_MIME: Record<string, { ext: string; mime: string }> = {
  'audio/mp4': { ext: 'm4a', mime: 'audio/mp4' },
  'audio/m4a': { ext: 'm4a', mime: 'audio/mp4' },
  'audio/x-m4a': { ext: 'm4a', mime: 'audio/mp4' },
  'audio/aac': { ext: 'm4a', mime: 'audio/mp4' },
  'video/mp4': { ext: 'm4a', mime: 'audio/mp4' },
  'audio/wav': { ext: 'wav', mime: 'audio/wav' },
  'audio/x-wav': { ext: 'wav', mime: 'audio/wav' },
  'audio/wave': { ext: 'wav', mime: 'audio/wav' },
  'audio/webm': { ext: 'webm', mime: 'audio/webm' },
  'audio/ogg': { ext: 'ogg', mime: 'audio/ogg' },
  'audio/mpeg': { ext: 'mp3', mime: 'audio/mpeg' },
  'audio/mp3': { ext: 'mp3', mime: 'audio/mpeg' },
};

const AUDIO_FORMAT_BY_EXT: Record<string, { ext: string; mime: string }> = {
  '.m4a': { ext: 'm4a', mime: 'audio/mp4' },
  '.mp4': { ext: 'm4a', mime: 'audio/mp4' },
  '.wav': { ext: 'wav', mime: 'audio/wav' },
  '.webm': { ext: 'webm', mime: 'audio/webm' },
  '.ogg': { ext: 'ogg', mime: 'audio/ogg' },
  '.mp3': { ext: 'mp3', mime: 'audio/mpeg' },
};

export function resolveAudioFormat(
  mimetype: string | undefined,
  originalname: string | undefined,
): { ext: string; mime: string } {
  const cleanMime = (mimetype || '').split(';')[0].trim().toLowerCase();
  const ext = path.extname(originalname || '').toLowerCase();

  if (cleanMime && AUDIO_FORMAT_BY_MIME[cleanMime]) {
    return AUDIO_FORMAT_BY_MIME[cleanMime];
  }
  if (
    (!cleanMime || cleanMime === 'application/octet-stream') &&
    ext &&
    AUDIO_FORMAT_BY_EXT[ext]
  ) {
    return AUDIO_FORMAT_BY_EXT[ext];
  }
  if (ext && AUDIO_FORMAT_BY_EXT[ext] && cleanMime.startsWith('audio/')) {
    return AUDIO_FORMAT_BY_EXT[ext];
  }

  throw new AppError({
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    code: 'INVALID_AUDIO',
    message: `Format audio tidak didukung (${cleanMime || ext || 'unknown'}). Gunakan M4A, WAV, WEBM, OGG, atau MP3.`,
    retryable: false,
  });
}

@Injectable()
export class LogbooksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly minio: MinioStorageService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  async getLogbook(
    logbookId: string,
    actorId: string,
    actorRole: string,
  ): Promise<LogbookDetailDto> {
    const rows = await this.db.query<LogbookWithAttendanceRow[]>(
      `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
              a.status AS attendance_status, a.checkout_scanned_at
       FROM logbooks l
       JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
       WHERE l.logbook_id = ?
       LIMIT 1`,
      [logbookId],
    );

    if (rows.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Logbook tidak ditemukan.',
        retryable: false,
      });
    }

    const row = rows[0];
    if (row.owner_user_id !== actorId && actorRole !== 'ADMIN') {
      throw new AppError({
        status: HttpStatus.FORBIDDEN,
        code: 'FORBIDDEN',
        message: 'Anda tidak memiliki akses ke logbook ini.',
        retryable: false,
      });
    }

    const jobs = await this.db.query<SttJobRow[]>(
      `SELECT job_id, logbook_id, attendance_id, status, attempts, max_attempts,
              provider_used, formatter_provider_used, error_code, error_message
       FROM stt_jobs
       WHERE logbook_id = ?
       ORDER BY created_at DESC
       LIMIT 1`,
      [logbookId],
    );

    return mapLogbookDetail(row, jobs[0] ?? null);
  }

  async uploadAudio(options: {
    logbookId: string;
    actorId: string;
    actorRole: string;
    idempotencyKey: string | undefined;
    requestId: string;
    file: Express.Multer.File | undefined;
    durationSeconds?: string | number;
  }): Promise<{ statusCode: number; data: AudioUploadResultDto }> {
    if (!options.idempotencyKey?.trim()) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Header Idempotency-Key wajib disertakan saat mengunggah audio.',
        retryable: false,
      });
    }

    const file = options.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'INVALID_AUDIO',
        message: 'Berkas audio (field "file") wajib disertakan dan tidak boleh kosong.',
        retryable: false,
      });
    }

    if (file.buffer.length > this.config.audio.maxSizeBytes) {
      throw new AppError({
        status: HttpStatus.PAYLOAD_TOO_LARGE,
        code: 'AUDIO_TOO_LARGE',
        message: `Ukuran berkas audio melebihi batas maksimal ${Math.round(this.config.audio.maxSizeBytes / (1024 * 1024))} MB.`,
        retryable: false,
      });
    }

    const parsedDuration =
      options.durationSeconds !== undefined && options.durationSeconds !== ''
        ? Number(options.durationSeconds)
        : null;
    if (
      parsedDuration !== null &&
      (Number.isNaN(parsedDuration) || parsedDuration < 0 || parsedDuration > this.config.audio.maxDurationSeconds)
    ) {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'INVALID_AUDIO',
        message: `Durasi audio tidak valid (maksimal ${this.config.audio.maxDurationSeconds} detik).`,
        retryable: false,
      });
    }

    const format = resolveAudioFormat(file.mimetype, file.originalname);
    const sha256 = sha256Hex(file.buffer);
    const fingerprintPayload = {
      logbook_id: options.logbookId,
      audio_sha256: sha256,
      audio_size_bytes: file.buffer.length,
      duration_seconds: parsedDuration,
    };

    // Fast-path idempotency lookup before performing S3 I/O
    const cached = await this.idempotency.lookupExisting<AudioUploadResultDto>(
      options.actorId,
      `LOGBOOK_UPLOAD_AUDIO:${options.logbookId}`,
      options.idempotencyKey,
      fingerprintPayload,
    );
    if (cached) {
      return { statusCode: cached.statusCode, data: cached.data };
    }

    // Validate logbook & ownership before uploading binary to MinIO
    const preRows = await this.db.query<LogbookWithAttendanceRow[]>(
      `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
              a.status AS attendance_status, a.checkout_scanned_at
       FROM logbooks l
       JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
       WHERE l.logbook_id = ?
       LIMIT 1`,
      [options.logbookId],
    );

    if (preRows.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Logbook tidak ditemukan.',
        retryable: false,
      });
    }

    const pre = preRows[0];
    if (pre.owner_user_id !== options.actorId && options.actorRole !== 'ADMIN') {
      throw new AppError({
        status: HttpStatus.FORBIDDEN,
        code: 'FORBIDDEN',
        message: 'Anda tidak memiliki akses untuk mengunggah audio pada logbook ini.',
        retryable: false,
      });
    }

    if (pre.status === 'CONFIRMED' || pre.attendance_status !== 'PENDING_LOGBOOK') {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'LOGBOOK_ALREADY_CONFIRMED',
        message: 'Logbook sudah dikonfirmasi atau sesi tidak dalam status PENDING_LOGBOOK.',
        retryable: false,
      });
    }

    const businessDate = formatBusinessDateStr(pre.business_date);
    const objectKey = `audio/${businessDate}/${pre.attendance_id}/${pre.logbook_id}.${format.ext}`;

    // Upload to primary MinIO with automatic fallback to healthy secondary MinIO
    const upload = await this.minio.uploadAudioWithFallback({
      objectKey,
      body: file.buffer,
      contentType: format.mime,
      sha256,
      attendanceId: pre.attendance_id,
      logbookId: pre.logbook_id,
    });

    // Atomically persist metadata + stt_jobs + audio_replication_jobs + idempotency key
    const result = await this.idempotency.execute<AudioUploadResultDto>({
      actorId: options.actorId,
      operation: `LOGBOOK_UPLOAD_AUDIO:${options.logbookId}`,
      idempotencyKey: options.idempotencyKey,
      payloadForFingerprint: fingerprintPayload,
      defaultStatus: HttpStatus.ACCEPTED,
      targetEntityType: 'logbook',
      requireKey: true,
      run: async (conn) => {
        const locked = await this.db.query<LogbookWithAttendanceRow[]>(
          `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
                  a.status AS attendance_status, a.checkout_scanned_at
           FROM logbooks l
           JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
           WHERE l.logbook_id = ?
           FOR UPDATE`,
          [options.logbookId],
          conn,
        );

        if (locked.length === 0) {
          throw new AppError({
            status: HttpStatus.NOT_FOUND,
            code: 'NOT_FOUND',
            message: 'Logbook tidak ditemukan.',
            retryable: false,
          });
        }

        const lb = locked[0];
        if (lb.status === 'CONFIRMED' || lb.attendance_status !== 'PENDING_LOGBOOK') {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'LOGBOOK_ALREADY_CONFIRMED',
            message: 'Logbook sudah dikonfirmasi dan tidak dapat menerima audio baru.',
            retryable: false,
          });
        }

        const nowSql = toMysqlDatetime();

        await this.db.execute(
          `UPDATE logbooks
           SET status = 'PROCESSING',
               source = 'AI_REVIEWED',
               audio_bucket = ?,
               audio_object_key = ?,
               audio_content_type = ?,
               audio_size_bytes = ?,
               audio_duration_seconds = ?,
               audio_sha256 = ?,
               audio_primary_node = ?,
               replicated_to_secondary = 0,
               replicated_at = NULL,
               version = version + 1,
               updated_at = ?
           WHERE logbook_id = ?`,
          [
            upload.bucket,
            upload.objectKey,
            format.mime,
            file.buffer.length,
            parsedDuration,
            sha256,
            upload.storedNode,
            nowSql,
            lb.logbook_id,
          ],
          conn,
        );

        const sttIdempotencyKey = `stt:${lb.logbook_id}:${sha256}`;
        const existingJobs = await this.db.query<RowDataPacket[]>(
          `SELECT job_id FROM stt_jobs WHERE idempotency_key = ? LIMIT 1`,
          [sttIdempotencyKey],
          conn,
        );

        let sttJobId: string;
        if (existingJobs.length > 0) {
          sttJobId = String(existingJobs[0].job_id);
          await this.db.execute(
            `UPDATE stt_jobs
             SET status = 'QUEUED',
                 attempts = 0,
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 next_attempt_at = NULL,
                 error_code = NULL,
                 error_message = NULL,
                 completed_at = NULL,
                 updated_at = ?
             WHERE job_id = ?`,
            [nowSql, sttJobId],
            conn,
          );
        } else {
          sttJobId = generateUuidV7();
          await this.db.execute(
            `INSERT INTO stt_jobs (
               job_id, logbook_id, attendance_id, status, attempts, max_attempts,
               idempotency_key, created_at, updated_at
             ) VALUES (?, ?, ?, 'QUEUED', 0, 4, ?, ?, ?)`,
            [sttJobId, lb.logbook_id, lb.attendance_id, sttIdempotencyKey, nowSql, nowSql],
            conn,
          );
        }

        if (upload.targetNode) {
          const replJobId = generateUuidV7();
          await this.db.execute(
            `INSERT INTO audio_replication_jobs (
               job_id, logbook_id, source_node, target_node, bucket, object_key,
               expected_sha256, status, attempts, max_attempts, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'QUEUED', 0, 20, ?, ?)
             ON DUPLICATE KEY UPDATE
               source_node = VALUES(source_node),
               bucket = VALUES(bucket),
               expected_sha256 = VALUES(expected_sha256),
               status = 'QUEUED',
               attempts = 0,
               lease_owner = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               next_attempt_at = NULL,
               error_message = NULL,
               completed_at = NULL,
               updated_at = VALUES(updated_at)`,
            [
              replJobId,
              lb.logbook_id,
              upload.storedNode,
              upload.targetNode,
              upload.bucket,
              upload.objectKey,
              sha256,
              nowSql,
              nowSql,
            ],
            conn,
          );
        }

        await this.audit.log(
          {
            actorUserId: options.actorId,
            actorRole: options.actorRole,
            eventType: 'LOGBOOK_AUDIO_UPLOADED',
            entityType: 'logbook',
            entityId: lb.logbook_id,
            requestId: options.requestId,
            instanceId: this.config.instanceId,
            metadata: {
              attendance_id: lb.attendance_id,
              stt_job_id: sttJobId,
              stored_node: upload.storedNode,
              target_node: upload.targetNode,
              used_fallback: upload.usedFallback,
              audio_sha256: sha256,
              audio_size_bytes: file.buffer.length,
            },
          },
          conn,
        );

        const dto: AudioUploadResultDto = {
          logbook_id: lb.logbook_id,
          job_id: sttJobId,
          status: 'PROCESSING',
          audio_content_type: format.mime,
          audio_size_bytes: file.buffer.length,
          audio_sha256: sha256,
          stored_node: upload.storedNode,
        };

        return {
          statusCode: HttpStatus.ACCEPTED,
          data: dto,
          targetId: lb.logbook_id,
        };
      },
    });

    return { statusCode: result.statusCode, data: result.data };
  }

  async retryAiProcessing(options: {
    logbookId: string;
    actorId: string;
    actorRole: string;
    idempotencyKey?: string;
    requestId: string;
  }): Promise<{ statusCode: number; data: LogbookDetailDto }> {
    const result = await this.idempotency.execute<LogbookDetailDto>({
      actorId: options.actorId,
      operation: `LOGBOOK_RETRY_AI:${options.logbookId}`,
      idempotencyKey: options.idempotencyKey,
      payloadForFingerprint: {
        logbook_id: options.logbookId,
      },
      defaultStatus: HttpStatus.ACCEPTED,
      targetEntityType: 'logbook',
      requireKey: false,
      run: async (conn) => {
        const rows = await this.db.query<LogbookWithAttendanceRow[]>(
          `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
                  a.status AS attendance_status, a.checkout_scanned_at
           FROM logbooks l
           JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
           WHERE l.logbook_id = ?
           FOR UPDATE`,
          [options.logbookId],
          conn,
        );

        if (rows.length === 0) {
          throw new AppError({
            status: HttpStatus.NOT_FOUND,
            code: 'NOT_FOUND',
            message: 'Logbook tidak ditemukan.',
            retryable: false,
          });
        }

        const lb = rows[0];
        if (lb.owner_user_id !== options.actorId && options.actorRole !== 'ADMIN') {
          throw new AppError({
            status: HttpStatus.FORBIDDEN,
            code: 'FORBIDDEN',
            message: 'Anda tidak memiliki akses ke logbook ini.',
            retryable: false,
          });
        }

        if (lb.status === 'CONFIRMED' || lb.attendance_status === 'COMPLETED') {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'LOGBOOK_ALREADY_CONFIRMED',
            message: 'Logbook sudah dikonfirmasi dan tidak dapat diproses ulang.',
            retryable: false,
          });
        }

        if (lb.attendance_status !== 'PENDING_LOGBOOK') {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'ATTENDANCE_NOT_PENDING',
            message: `Sesi presensi tidak dalam status PENDING_LOGBOOK (saat ini: ${lb.attendance_status}).`,
            retryable: false,
          });
        }

        if (!lb.audio_object_key || !lb.audio_object_key.trim()) {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'AUDIO_MISSING',
            message: 'Rekaman audio belum tersedia. Silakan rekam dan unggah audio terlebih dahulu.',
            retryable: false,
          });
        }

        // Guard against duplicate active jobs when already PROCESSING
        const activeJobs = await this.db.query<SttJobRow[]>(
          `SELECT job_id, logbook_id, attendance_id, status, attempts, max_attempts,
                  provider_used, formatter_provider_used, error_code, error_message
           FROM stt_jobs
           WHERE logbook_id = ? AND status IN ('QUEUED', 'LEASED', 'RETRY_WAIT')
           ORDER BY created_at DESC
           LIMIT 1`,
          [lb.logbook_id],
          conn,
        );

        if (lb.status === 'PROCESSING' && activeJobs.length > 0) {
          return {
            statusCode: HttpStatus.ACCEPTED,
            data: mapLogbookDetail(lb, activeJobs[0]),
            targetId: lb.logbook_id,
          };
        }

        const nowSql = toMysqlDatetime();

        await this.db.execute(
          `UPDATE logbooks
           SET status = 'PROCESSING',
               source = 'AI_REVIEWED',
               version = version + 1,
               updated_at = ?
           WHERE logbook_id = ?`,
          [nowSql, lb.logbook_id],
          conn,
        );

        let jobRow: SttJobRow;
        if (activeJobs.length > 0) {
          jobRow = activeJobs[0];
        } else {
          const newJobId = generateUuidV7();
          const retryIdempotencyKey = `stt:${lb.logbook_id}:retry:${newJobId}`;

          await this.db.execute(
            `INSERT INTO stt_jobs (
               job_id, logbook_id, attendance_id, status, attempts, max_attempts,
               idempotency_key, created_at, updated_at
             ) VALUES (?, ?, ?, 'QUEUED', 0, 4, ?, ?, ?)`,
            [newJobId, lb.logbook_id, lb.attendance_id, retryIdempotencyKey, nowSql, nowSql],
            conn,
          );

          jobRow = {
            job_id: newJobId,
            logbook_id: lb.logbook_id,
            attendance_id: lb.attendance_id,
            status: 'QUEUED',
            attempts: 0,
            max_attempts: 4,
            provider_used: null,
            formatter_provider_used: null,
            error_code: null,
            error_message: null,
          } as SttJobRow;
        }

        await this.audit.log(
          {
            actorUserId: options.actorId,
            actorRole: options.actorRole,
            eventType: 'LOGBOOK_AI_RETRY_REQUESTED',
            entityType: 'logbook',
            entityId: lb.logbook_id,
            requestId: options.requestId,
            instanceId: this.config.instanceId,
            metadata: {
              attendance_id: lb.attendance_id,
              previous_status: lb.status,
              job_id: jobRow.job_id,
            },
          },
          conn,
        );

        const updatedLogbook: LogbookRow = {
          ...lb,
          status: 'PROCESSING',
          source: 'AI_REVIEWED',
          version: Number(lb.version ?? 1) + 1,
        };

        return {
          statusCode: HttpStatus.ACCEPTED,
          data: mapLogbookDetail(updatedLogbook, jobRow),
          targetId: lb.logbook_id,
        };
      },
    });

    return { statusCode: result.statusCode, data: result.data };
  }

  async submitManualFallback(options: {
    logbookId: string;
    actorId: string;
    actorRole: string;
    idempotencyKey: string | undefined;
    requestId: string;
    body: { final_text?: string; reason?: string };
  }): Promise<{ statusCode: number; data: LogbookDetailDto }> {
    const finalText = (options.body?.final_text || '').trim();
    if (!finalText) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Teks logbook manual (final_text) wajib diisi.',
        retryable: false,
      });
    }

    const result = await this.idempotency.execute<LogbookDetailDto>({
      actorId: options.actorId,
      operation: `LOGBOOK_MANUAL_FALLBACK:${options.logbookId}`,
      idempotencyKey: options.idempotencyKey,
      payloadForFingerprint: {
        logbook_id: options.logbookId,
        final_text: finalText,
        reason: options.body?.reason?.trim() ?? null,
      },
      defaultStatus: HttpStatus.OK,
      targetEntityType: 'logbook',
      requireKey: true,
      run: async (conn) => {
        const rows = await this.db.query<LogbookWithAttendanceRow[]>(
          `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
                  a.status AS attendance_status, a.checkout_scanned_at
           FROM logbooks l
           JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
           WHERE l.logbook_id = ?
           FOR UPDATE`,
          [options.logbookId],
          conn,
        );

        if (rows.length === 0) {
          throw new AppError({
            status: HttpStatus.NOT_FOUND,
            code: 'NOT_FOUND',
            message: 'Logbook tidak ditemukan.',
            retryable: false,
          });
        }

        const lb = rows[0];
        if (lb.owner_user_id !== options.actorId && options.actorRole !== 'ADMIN') {
          throw new AppError({
            status: HttpStatus.FORBIDDEN,
            code: 'FORBIDDEN',
            message: 'Anda tidak memiliki akses ke logbook ini.',
            retryable: false,
          });
        }

        if (lb.status === 'CONFIRMED' || lb.attendance_status === 'COMPLETED') {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'LOGBOOK_ALREADY_CONFIRMED',
            message: 'Logbook sudah dikonfirmasi.',
            retryable: false,
          });
        }

        const nowSql = toMysqlDatetime();
        // Preserve raw_transcript & ai_formatted_text untouched
        await this.db.execute(
          `UPDATE logbooks
           SET final_text = ?,
               status = 'MANUAL_REVIEW',
               source = 'MANUAL_FALLBACK',
               version = version + 1,
               updated_at = ?
           WHERE logbook_id = ?`,
          [finalText, nowSql, lb.logbook_id],
          conn,
        );

        await this.audit.log(
          {
            actorUserId: options.actorId,
            actorRole: options.actorRole,
            eventType: 'LOGBOOK_MANUAL_FALLBACK',
            entityType: 'logbook',
            entityId: lb.logbook_id,
            requestId: options.requestId,
            instanceId: this.config.instanceId,
            metadata: { reason: options.body?.reason?.trim() ?? null },
          },
          conn,
        );

        const updatedRows = await this.db.query<LogbookRow[]>(
          `SELECT * FROM logbooks WHERE logbook_id = ? LIMIT 1`,
          [lb.logbook_id],
          conn,
        );
        const jobs = await this.db.query<SttJobRow[]>(
          `SELECT job_id, logbook_id, attendance_id, status, attempts, max_attempts,
                  provider_used, formatter_provider_used, error_code, error_message
           FROM stt_jobs
           WHERE logbook_id = ?
           ORDER BY created_at DESC
           LIMIT 1`,
          [lb.logbook_id],
          conn,
        );

        return {
          statusCode: HttpStatus.OK,
          data: mapLogbookDetail(updatedRows[0], jobs[0] ?? null),
          targetId: lb.logbook_id,
        };
      },
    });

    return { statusCode: result.statusCode, data: result.data };
  }

  async confirmLogbook(options: {
    logbookId: string;
    actorId: string;
    actorRole: string;
    idempotencyKey: string | undefined;
    requestId: string;
    body: { final_text?: string; acknowledged?: boolean };
  }): Promise<{ statusCode: number; data: LogbookConfirmationResultDto }> {
    const finalText = (options.body?.final_text || '').trim();
    if (!finalText) {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'VALIDATION_ERROR',
        message: 'Isi logbook (final_text) wajib diisi.',
        retryable: false,
      });
    }
    if (options.body?.acknowledged !== true) {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'VALIDATION_ERROR',
        message: 'Konfirmasi persetujuan (acknowledged: true) wajib dicentang.',
        retryable: false,
      });
    }

    const result = await this.idempotency.execute<LogbookConfirmationResultDto>({
      actorId: options.actorId,
      operation: `LOGBOOK_CONFIRM:${options.logbookId}`,
      idempotencyKey: options.idempotencyKey,
      payloadForFingerprint: {
        logbook_id: options.logbookId,
        final_text: finalText,
        acknowledged: true,
      },
      defaultStatus: HttpStatus.OK,
      targetEntityType: 'logbook',
      requireKey: true,
      run: async (conn) => {
        const rows = await this.db.query<LogbookWithAttendanceRow[]>(
          `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
                  a.status AS attendance_status, a.checkout_scanned_at
           FROM logbooks l
           JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
           WHERE l.logbook_id = ?
           FOR UPDATE`,
          [options.logbookId],
          conn,
        );

        if (rows.length === 0) {
          throw new AppError({
            status: HttpStatus.NOT_FOUND,
            code: 'NOT_FOUND',
            message: 'Logbook tidak ditemukan.',
            retryable: false,
          });
        }

        const lb = rows[0];
        if (lb.owner_user_id !== options.actorId && options.actorRole !== 'ADMIN') {
          throw new AppError({
            status: HttpStatus.FORBIDDEN,
            code: 'FORBIDDEN',
            message: 'Anda tidak memiliki akses untuk mengonfirmasi logbook ini.',
            retryable: false,
          });
        }

        if (lb.status === 'CONFIRMED' || lb.attendance_status === 'COMPLETED') {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'LOGBOOK_ALREADY_CONFIRMED',
            message: 'Logbook sudah dikonfirmasi sebelumnya.',
            retryable: false,
          });
        }

        if (lb.attendance_status !== 'PENDING_LOGBOOK') {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'ATTENDANCE_NOT_PENDING',
            message: `Sesi presensi tidak dalam status PENDING_LOGBOOK (saat ini: ${lb.attendance_status}).`,
            retryable: false,
          });
        }

        if (lb.status !== 'READY_REVIEW' && lb.status !== 'MANUAL_REVIEW') {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'LOGBOOK_NOT_READY',
            message: `Logbook belum siap dikonfirmasi (status saat ini: ${lb.status}). Tunggu proses AI selesai atau gunakan input manual.`,
            retryable: false,
          });
        }

        const confirmedAt = new Date();
        const confirmedAtSql = toMysqlDatetime(confirmedAt);
        const source: 'AI_REVIEWED' | 'MANUAL_FALLBACK' =
          lb.source ?? (lb.status === 'MANUAL_REVIEW' ? 'MANUAL_FALLBACK' : 'AI_REVIEWED');
        const checkedOutAtIso = toIsoUtc(lb.checkout_scanned_at) ?? confirmedAt.toISOString();
        const checkedOutAtSql = lb.checkout_scanned_at ?? confirmedAtSql;

        // 1. Update logbooks preserving raw_transcript and ai_formatted_text
        await this.db.execute(
          `UPDATE logbooks
           SET final_text = ?,
               status = 'CONFIRMED',
               source = ?,
               confirmed_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE logbook_id = ?`,
          [finalText, source, confirmedAtSql, confirmedAtSql, lb.logbook_id],
          conn,
        );

        // 2. Update attendance_sessions to COMPLETED with separate checked_out_at & completed_at
        await this.db.execute(
          `UPDATE attendance_sessions
           SET status = 'COMPLETED',
               checked_out_at = ?,
               completed_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE attendance_id = ?`,
          [checkedOutAtSql, confirmedAtSql, confirmedAtSql, lb.attendance_id],
          conn,
        );

        await this.audit.log(
          {
            actorUserId: options.actorId,
            actorRole: options.actorRole,
            eventType: 'LOGBOOK_CONFIRMED',
            entityType: 'logbook',
            entityId: lb.logbook_id,
            requestId: options.requestId,
            instanceId: this.config.instanceId,
            metadata: {
              attendance_id: lb.attendance_id,
              source,
              checked_out_at: checkedOutAtIso,
              completed_at: confirmedAt.toISOString(),
            },
          },
          conn,
        );

        const dto: LogbookConfirmationResultDto = {
          attendance_id: lb.attendance_id,
          logbook_id: lb.logbook_id,
          attendance_status: 'COMPLETED',
          logbook_status: 'CONFIRMED',
          source,
          checked_out_at: checkedOutAtIso,
          completed_at: confirmedAt.toISOString(),
        };

        return {
          statusCode: HttpStatus.OK,
          data: dto,
          targetId: lb.logbook_id,
        };
      },
    });

    return { statusCode: result.statusCode, data: result.data };
  }

  async getPrivateAudio(
    logbookId: string,
    actorId: string,
    actorRole: string,
  ): Promise<MinioDownloadResult & { sha256: string | null; filename: string }> {
    const rows = await this.db.query<LogbookWithAttendanceRow[]>(
      `SELECT l.*, a.user_id AS owner_user_id, a.business_date,
              a.status AS attendance_status, a.checkout_scanned_at
       FROM logbooks l
       JOIN attendance_sessions a ON a.attendance_id = l.attendance_id
       WHERE l.logbook_id = ?
       LIMIT 1`,
      [logbookId],
    );

    if (rows.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Logbook tidak ditemukan.',
        retryable: false,
      });
    }

    const lb = rows[0];
    if (lb.owner_user_id !== actorId && actorRole !== 'ADMIN') {
      throw new AppError({
        status: HttpStatus.FORBIDDEN,
        code: 'FORBIDDEN',
        message: 'Anda tidak memiliki izin mengakses audio privat ini.',
        retryable: false,
      });
    }

    if (!lb.audio_object_key) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'OBJECT_NOT_FOUND',
        message: 'Logbook ini tidak memiliki rekaman audio.',
        retryable: false,
      });
    }

    const download = await this.minio.downloadAudioWithFallback(
      lb.audio_object_key,
      lb.audio_primary_node,
    );

    return {
      ...download,
      contentType: lb.audio_content_type || download.contentType,
      sha256: lb.audio_sha256,
      filename: path.basename(lb.audio_object_key),
    };
  }
}
