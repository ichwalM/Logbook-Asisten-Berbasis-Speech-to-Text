import { randomUUID } from 'node:crypto';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { sanitizeString } from '../logger.js';
import type {
  AudioReplicationJobRecord,
  ReplicationJobRepository,
} from '../types.js';
import { withTransaction } from './pool.js';

interface ClaimedReplRow extends RowDataPacket {
  job_id: string;
  logbook_id: string;
  source_node: string;
  target_node: string;
  bucket: string;
  object_key: string;
  expected_sha256: string;
  audio_content_type: string | null;
  status: AudioReplicationJobRecord['status'];
  attempts: number;
  max_attempts: number;
}

interface LockedReplRow extends RowDataPacket {
  job_id: string;
}

export class MysqlReplicationJobRepository implements ReplicationJobRepository {
  constructor(private readonly pool: Pool) {}

  async claimNextJob(
    workerId: string,
    leaseDurationSec: number,
  ): Promise<AudioReplicationJobRecord | null> {
    return withTransaction(this.pool, async (conn) => {
      const [rows] = await conn.query<ClaimedReplRow[]>(
        `SELECT
            r.job_id,
            r.logbook_id,
            r.source_node,
            r.target_node,
            r.bucket,
            r.object_key,
            r.expected_sha256,
            l.audio_content_type,
            r.status,
            r.attempts,
            r.max_attempts
         FROM audio_replication_jobs r
         LEFT JOIN logbooks l ON l.logbook_id = r.logbook_id
         WHERE (
             r.status = 'QUEUED'
             OR (r.status = 'RETRY_WAIT' AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= UTC_TIMESTAMP(3)))
             OR (r.status = 'LEASED' AND r.lease_expires_at <= UTC_TIMESTAMP(3))
           )
           AND r.attempts < r.max_attempts
         ORDER BY r.created_at ASC
         LIMIT 1
         FOR UPDATE OF r SKIP LOCKED`,
      );

      const row = rows[0];
      if (!row) {
        return null;
      }

      const leaseToken = randomUUID();
      const nextAttempts = Number(row.attempts) + 1;

      await conn.query<ResultSetHeader>(
        `UPDATE audio_replication_jobs
         SET status = 'LEASED',
             lease_owner = ?,
             lease_token = ?,
             lease_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
             attempts = ?,
             updated_at = UTC_TIMESTAMP(3)
         WHERE job_id = ?`,
        [workerId, leaseToken, leaseDurationSec, nextAttempts, row.job_id],
      );

      return {
        jobId: row.job_id,
        logbookId: row.logbook_id,
        sourceNode: row.source_node,
        targetNode: row.target_node,
        bucket: row.bucket,
        objectKey: row.object_key,
        expectedSha256: row.expected_sha256,
        contentType: row.audio_content_type ?? 'audio/mp4',
        status: 'LEASED',
        attempts: nextAttempts,
        maxAttempts: Number(row.max_attempts),
        leaseOwner: workerId,
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + leaseDurationSec * 1000),
        version: 1,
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
      `UPDATE audio_replication_jobs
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
    jobId: string,
    logbookId: string,
    workerId: string,
    leaseToken: string,
    _verifiedSha256: string,
    _targetEtag: string | null,
  ): Promise<'COMPLETED' | 'STALE_LEASE'> {
    return withTransaction(this.pool, async (conn) => {
      const [locked] = await conn.query<LockedReplRow[]>(
        `SELECT job_id
         FROM audio_replication_jobs
         WHERE job_id = ?
           AND lease_owner = ?
           AND lease_token = ?
           AND status = 'LEASED'
         FOR UPDATE`,
        [jobId, workerId, leaseToken],
      );

      if (locked.length === 0) {
        return 'STALE_LEASE';
      }

      await conn.query<ResultSetHeader>(
        `UPDATE audio_replication_jobs
         SET status = 'SUCCEEDED',
             error_message = NULL,
             lease_expires_at = NULL,
             completed_at = UTC_TIMESTAMP(3),
             updated_at = UTC_TIMESTAMP(3)
         WHERE job_id = ?`,
        [jobId],
      );

      await conn.query<ResultSetHeader>(
        `UPDATE logbooks
         SET replicated_to_secondary = 1,
             replicated_at = COALESCE(replicated_at, UTC_TIMESTAMP(3)),
             updated_at = UTC_TIMESTAMP(3)
         WHERE logbook_id = ?`,
        [logbookId],
      );

      return 'COMPLETED';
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
      `UPDATE audio_replication_jobs
       SET status = 'RETRY_WAIT',
           next_attempt_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND),
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           error_message = ?,
           updated_at = UTC_TIMESTAMP(3)
       WHERE job_id = ?
         AND lease_owner = ?
         AND lease_token = ?
         AND status = 'LEASED'`,
      [
        delaySec,
        sanitizeString(`${errorCode}: ${errorMessage}`),
        jobId,
        workerId,
        leaseToken,
      ],
    );
    return result.affectedRows > 0;
  }

  async markPermanentFailure(
    jobId: string,
    workerId: string,
    leaseToken: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean> {
    const [result] = await this.pool.query<ResultSetHeader>(
      `UPDATE audio_replication_jobs
       SET status = 'FAILED_FINAL',
           lease_token = NULL,
           lease_expires_at = NULL,
           error_message = ?,
           completed_at = UTC_TIMESTAMP(3),
           updated_at = UTC_TIMESTAMP(3)
       WHERE job_id = ?
         AND lease_owner = ?
         AND lease_token = ?
         AND status = 'LEASED'`,
      [sanitizeString(`${errorCode}: ${errorMessage}`), jobId, workerId, leaseToken],
    );
    return result.affectedRows > 0;
  }
}
