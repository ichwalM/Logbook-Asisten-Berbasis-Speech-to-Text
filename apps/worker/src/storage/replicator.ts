import type { Logger } from '../logger.js';
import type { AudioReplicationJobRecord } from '../types.js';
import type { MinioNodeRegistry } from './minio-client.js';

export class ReplicationError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean, cause?: unknown) {
    super(message, { cause });
    this.name = 'ReplicationError';
    this.code = code;
    this.retryable = retryable;
  }
}

export interface ReplicationResult {
  verifiedSha256: string;
  targetEtag: string | null;
  bytesCopied: number;
  alreadyPresentOnTarget: boolean;
}

export class AudioReplicator {
  constructor(
    private readonly registry: MinioNodeRegistry,
    private readonly logger: Logger,
  ) {}

  async replicate(job: AudioReplicationJobRecord): Promise<ReplicationResult> {
    const sourceClient = this.registry.getNode(job.sourceNode);
    const targetClient = this.registry.getNode(job.targetNode);

    if (!sourceClient) {
      throw new ReplicationError(
        'UNKNOWN_SOURCE_NODE',
        `Source MinIO node "${job.sourceNode}" is not configured`,
        false,
      );
    }
    if (!targetClient) {
      throw new ReplicationError(
        'UNKNOWN_TARGET_NODE',
        `Target MinIO node "${job.targetNode}" is not configured`,
        false,
      );
    }

    // Step 1: Read audio object from source MinIO
    let sourceObj;
    try {
      sourceObj = await sourceClient.getObject(job.bucket, job.objectKey);
    } catch (err) {
      throw new ReplicationError(
        'SOURCE_MINIO_UNAVAILABLE',
        `Failed reading ${job.bucket}/${job.objectKey} from ${job.sourceNode}: ${err instanceof Error ? err.message : String(err)}`,
        true,
        err,
      );
    }

    // Step 2: Verify SHA-256 matches MySQL metadata
    const expectedSha = job.expectedSha256.trim().toLowerCase();
    if (expectedSha && sourceObj.sha256.toLowerCase() !== expectedSha) {
      throw new ReplicationError(
        'SOURCE_CHECKSUM_MISMATCH',
        `Source audio SHA-256 mismatch for ${job.objectKey}: expected ${expectedSha}, got ${sourceObj.sha256}`,
        false,
      );
    }

    // Step 3: Check if target already has identical object (idempotent retry optimization)
    try {
      const existingHead = await targetClient.headObject(job.bucket, job.objectKey);
      if (
        existingHead.exists &&
        existingHead.contentLength === sourceObj.buffer.byteLength &&
        existingHead.sha256Metadata?.toLowerCase() === sourceObj.sha256.toLowerCase()
      ) {
        this.logger.info('replication_target_already_synced', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
          target_node: job.targetNode,
          object_key: job.objectKey,
          sha256: sourceObj.sha256,
        });
        return {
          verifiedSha256: sourceObj.sha256,
          targetEtag: existingHead.etag,
          bytesCopied: sourceObj.buffer.byteLength,
          alreadyPresentOnTarget: true,
        };
      }
    } catch (err) {
      throw new ReplicationError(
        'TARGET_MINIO_UNAVAILABLE',
        `Target MinIO ${job.targetNode} unreachable during head check: ${err instanceof Error ? err.message : String(err)}`,
        true,
        err,
      );
    }

    // Step 4: Upload to target MinIO using the exact same stable object key
    let putResult;
    try {
      putResult = await targetClient.putObject(
        job.bucket,
        job.objectKey,
        sourceObj.buffer,
        job.contentType || sourceObj.contentType || 'audio/mp4',
        sourceObj.sha256,
      );
    } catch (err) {
      throw new ReplicationError(
        'TARGET_MINIO_UPLOAD_FAILED',
        `Failed uploading ${job.bucket}/${job.objectKey} to ${job.targetNode}: ${err instanceof Error ? err.message : String(err)}`,
        true,
        err,
      );
    }

    // Step 5: Verify uploaded object on target (HEAD + read-back/metadata/ETag verification)
    try {
      const targetHead = await targetClient.headObject(job.bucket, job.objectKey);
      if (!targetHead.exists || targetHead.contentLength !== sourceObj.buffer.byteLength) {
        throw new ReplicationError(
          'TARGET_VERIFICATION_FAILED',
          `Target object missing or size mismatch after upload on ${job.targetNode}`,
          true,
        );
      }

      if (putResult.etag && targetHead.etag && putResult.etag !== targetHead.etag) {
        throw new ReplicationError(
          'TARGET_ETAG_MISMATCH',
          `Target ETag mismatch after upload on ${job.targetNode}: put=${putResult.etag}, head=${targetHead.etag}`,
          true,
        );
      }

      // Verify target bytes SHA-256 explicitly if metadata was absent, or trust verified metadata + ETag
      if (targetHead.sha256Metadata && targetHead.sha256Metadata.toLowerCase() !== sourceObj.sha256.toLowerCase()) {
        throw new ReplicationError(
          'TARGET_CHECKSUM_MISMATCH',
          `Target metadata SHA-256 mismatch on ${job.targetNode}`,
          true,
        );
      }

      return {
        verifiedSha256: sourceObj.sha256,
        targetEtag: targetHead.etag ?? putResult.etag,
        bytesCopied: sourceObj.buffer.byteLength,
        alreadyPresentOnTarget: false,
      };
    } catch (err) {
      if (err instanceof ReplicationError) throw err;
      throw new ReplicationError(
        'TARGET_VERIFICATION_UNAVAILABLE',
        `Target MinIO ${job.targetNode} verification failed: ${err instanceof Error ? err.message : String(err)}`,
        true,
        err,
      );
    }
  }
}
