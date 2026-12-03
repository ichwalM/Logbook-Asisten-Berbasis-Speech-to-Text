import { randomUUID } from 'node:crypto';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { sanitizeString } from '../logger.js';
import type {
  SttJobCompletionPayload,
  SttJobRecord,
  SttJobRepository,
} from '../types.js';
import { withTransaction } from './pool.js';

interface ClaimedSttRow extends RowDataPacket {
  job_id: string;
  logbook_id: string;
  attendance_id: string;
  status: SttJobRecord['status'];
  attempts: number;
  max_attempts: number;
  audio_bucket: string | null;
  audio_object_key: string | null;
  audio_content_type: string | null;
  audio_sha256: string | null;
  audio_primary_node: string | null;
  logbook_version: number;
}

interface LockedJobRow extends RowDataPacket {
  job_id: string;
  logbook_id: string;
  status: string;
}

export class MysqlSttJobRepository implements SttJobRepository {
  constructor(private readonly pool: Pool) {}

  async claimNextJob(workerId: string, leaseDurationSec: number): Promise<SttJobRecord | null> {
    return withTransaction(this.pool, async (conn) => {
      // Reap any expired leases that already exhausted max_attempts so they transition cleanly to manual fallback
      const [exhausted] = await conn.query<LockedJobRow[]>(
        `SELECT job_id, logbook_id
         FROM stt_jobs
         WHERE status = 'LEASED'
           AND lease_expires_at <= UTC_TIMESTAMP(3)
           AND attempts >= max_attempts
         LIMIT 5
         FOR UPDATE SKIP LOCKED`,
      );
      for (const stale of exhausted) {
        await conn.query(
          `UPDATE stt_jobs
           SET status = 'FAILED_FINAL',
               lease_token = NULL,
               lease_expires_at = NULL,
               error_code = COALESCE(error_code, 'LEASE_EXHAUSTED'),
               error_message = COALESCE(error_message, 'Worker lease expired at max_attempts'),
               completed_at = UTC_TIMESTAMP(3),
               updated_at = UTC_TIMESTAMP(3)
           WHERE job_id = ?`,
          [stale.job_id],
        );
        await conn.query(
          `UPDATE logbooks
           SET status = 'MANUAL_REVIEW',
               source = 'MANUAL_FALLBACK',
               version = version + 1,
               updated_at = UTC_TIMESTAMP(3)
           WHERE logbook_id = ?
             AND status IN ('PROCESSING', 'AUDIO_PENDING', 'DRAFT')`,
          [stale.logbook_id],
        );
      }

      const [rows] = await conn.query<ClaimedSttRow[]>(
        `SELECT
            j.job_id,
            j.logbook_id,
            j.attendance_id,
            j.status,
            j.attempts,
            j.max_attempts,
            l.audio_bucket,
            l.audio_object_key,
            l.audio_content_type,
            l.audio_sha256,
            l.audio_primary_node,
            l.version AS logbook_version
         FROM stt_jobs j
         INNER JOIN logbooks l ON l.logbook_id = j.logbook_id
         WHERE (
             j.status = 'QUEUED'
             OR (j.status = 'RETRY_WAIT' AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= UTC_TIMESTAMP(3)))
             OR (j.status = 'LEASED' AND j.lease_expires_at <= UTC_TIMESTAMP(3))
           )
           AND j.attempts < j.max_attempts
         ORDER BY j.created_at ASC
         LIMIT 1
         FOR UPDATE OF j SKIP LOCKED`,
      );

      const row = rows[0];
      if (!row) {
        return null;
      }

      const leaseToken = randomUUID();
      const nextAttempts = Number(row.attempts) + 1;

      await conn.query<ResultSetHeader>(
        `UPDATE stt_jobs
         SET status = 'LEASED',
             lease_owner = ?,
             lease_token = ?,
             lease_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
             attempts = ?,
             started_at = COALESCE(started_at, UTC_TIMESTAMP(3)),
             updated_at = UTC_TIMESTAMP(3)
         WHERE job_id = ?`,
        [workerId, leaseToken, leaseDurationSec, nextAttempts, row.job_id],
      );

      return {
        jobId: row.job_id,
        logbookId: row.logbook_id,
        attendanceId: row.attendance_id,
        minioBucket: row.audio_bucket ?? 'presensi-audio',
        minioObjectKey: row.audio_object_key ?? '',
        audioContentType: row.audio_content_type ?? 'audio/mp4',
        audioSha256: row.audio_sha256,
        primaryMinioNode: row.audio_primary_node ?? 'minio-1',
        status: 'LEASED',
        attempts: nextAttempts,
        maxAttempts: Number(row.max_attempts),
        leaseOwner: workerId,
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + leaseDurationSec * 1000),
        version: Number(row.logbook_version ?? 1),
      };
    });
  }

  async renewLease(
    jobId: string,
    workerId: string,
    leaseToken: string,
    leaseDurationSec: number,
  ): Promise<boolean> {
    const [result] = await this.pool.query<ResultSetHeader>(
      `UPDATE stt_jobs
       SET lease_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
           updated_at = UTC_TIMESTAMP(3)
       WHERE job_id = ?
         AND lease_owner = ?
         AND lease_token = ?
         AND status = 'LEASED'`,
      [leaseDurationSec, jobId, workerId, leaseToken],
    );
    return result.affectedRows > 0;
  }

  async completeJob(
    payload: SttJobCompletionPayload,
  ): Promise<'COMPLETED' | 'ALREADY_FINALIZED' | 'STALE_LEASE'> {
    return withTransaction(this.pool, async (conn) => {
      const [locked] = await conn.query<LockedJobRow[]>(
        `SELECT job_id, logbook_id, status
         FROM stt_jobs
         WHERE job_id = ?
           AND lease_owner = ?
           AND lease_token = ?
           AND status = 'LEASED'
         FOR UPDATE`,
        [payload.jobId, payload.leaseOwner, payload.leaseToken],
      );

      if (locked.length === 0) {
        return 'STALE_LEASE';
      }

      await conn.query<ResultSetHeader>(
        `UPDATE stt_jobs
         SET status = 'SUCCEEDED',
             provider_used = ?,
             formatter_provider_used = ?,
             error_code = NULL,
             error_message = NULL,
             lease_expires_at = NULL,
             completed_at = UTC_TIMESTAMP(3),
             updated_at = UTC_TIMESTAMP(3)
         WHERE job_id = ?`,
        [payload.sttProvider, payload.formatterProvider, payload.jobId],
      );

      // Guarded update: never overwrite CONFIRMED logbooks and never insert duplicates (logbooks has UNIQUE(attendance_id))
      const [logbookUpdate] = await conn.query<ResultSetHeader>(
        `UPDATE logbooks
         SET raw_transcript = ?,
             ai_formatted_text = ?,
             stt_provider = ?,
             formatter_provider = ?,
             source = 'AI_REVIEWED',
             status = 'READY_REVIEW',
             version = version + 1,
             updated_at = UTC_TIMESTAMP(3)
         WHERE logbook_id = ?
           AND status IN ('PROCESSING', 'AUDIO_PENDING', 'DRAFT')`,
        [
          payload.rawTranscript,
          payload.formattedContent,
          payload.sttProvider,
          payload.formatterProvider,
          payload.logbookId,
        ],
      );

      return logbookUpdate.affectedRows > 0 ? 'COMPLETED' : 'ALREADY_FINALIZED';
    });
  }

  async scheduleRetry(
    jobId: string,
    workerId: string,
    leaseToken: string,
    delaySec: number,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean> {
    const [result] = await this.pool.query<ResultSetHeader>(
      `UPDATE stt_jobs
       SET status = 'RETRY_WAIT',
           next_attempt_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           error_code = ?,
           error_message = ?,
           updated_at = UTC_TIMESTAMP(3)
       WHERE job_id = ?
         AND lease_owner = ?
         AND lease_token = ?
         AND status = 'LEASED'`,
      [
        delaySec,
        errorCode.slice(0, 64),
        sanitizeString(errorMessage),
        jobId,
        workerId,
        leaseToken,
      ],
    );
    return result.affectedRows > 0;
  }

  async markPermanentFailure(
    jobId: string,
    logbookId: string,
    workerId: string,
    leaseToken: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean> {
    return withTransaction(this.pool, async (conn) => {
      const [jobRes] = await conn.query<ResultSetHeader>(
        `UPDATE stt_jobs
         SET status = 'FAILED_FINAL',
             lease_token = NULL,
             lease_expires_at = NULL,
             error_code = ?,
             error_message = ?,
             completed_at = UTC_TIMESTAMP(3),
             updated_at = UTC_TIMESTAMP(3)
         WHERE job_id = ?
           AND lease_owner = ?
           AND lease_token = ?
           AND status = 'LEASED'`,
        [
          errorCode.slice(0, 64),
          sanitizeString(errorMessage),
          jobId,
          workerId,
          leaseToken,
        ],
      );

      if (jobRes.affectedRows === 0) {
        return false;
      }

      // Transition logbook to MANUAL_REVIEW with MANUAL_FALLBACK marker so assistant can enter logbook manually
      await conn.query<ResultSetHeader>(
        `UPDATE logbooks
         SET status = 'MANUAL_REVIEW',
             source = 'MANUAL_FALLBACK',
             version = version + 1,
             updated_at = UTC_TIMESTAMP(3)
         WHERE logbook_id = ?
           AND status IN ('PROCESSING', 'AUDIO_PENDING', 'DRAFT')`,
        [logbookId],
      );

      return true;
    });
  }
}
