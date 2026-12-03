import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { StructuredLogger } from '../src/logger.js';
import { MinioNodeRegistry, computeSha256Hex } from '../src/storage/minio-client.js';
import { AudioReplicator } from '../src/storage/replicator.js';
import type {
  AudioReplicationJobRecord,
  MinioStorageClient,
  ObjectHeadResult,
  ObjectReadResult,
  ReplicationJobRepository,
  WorkerMetricsSnapshot,
} from '../src/types.js';
import { ReplicationWorker } from '../src/workers/replication-worker.js';

class FaultableMinioClient implements MinioStorageClient {
  offline = false;
  readonly objects = new Map<
    string,
    { buffer: Buffer; contentType: string; sha256: string; etag: string }
  >();
  putCalls = 0;

  constructor(
    readonly nodeId: string,
    readonly bucket = 'presensi-audio',
  ) {}

  private assertOnline(): void {
    if (this.offline) {
      throw new Error(`ECONNREFUSED ${this.nodeId}`);
    }
  }

  async getObject(bucket: string, objectKey: string): Promise<ObjectReadResult> {
    this.assertOnline();
    const obj = this.objects.get(`${bucket}/${objectKey}`);
    if (!obj) throw new Error(`NoSuchKey ${bucket}/${objectKey}`);
    return {
      buffer: obj.buffer,
      contentType: obj.contentType,
      etag: obj.etag,
      sha256: computeSha256Hex(obj.buffer),
      sourceNode: this.nodeId,
    };
  }

  async putObject(
    bucket: string,
    objectKey: string,
    body: Buffer,
    contentType: string,
    sha256: string,
  ): Promise<{ etag: string | null }> {
    this.assertOnline();
    this.putCalls += 1;
    const etag = computeSha256Hex(body).slice(0, 32);
    this.objects.set(`${bucket}/${objectKey}`, {
      buffer: Buffer.from(body),
      contentType,
      sha256,
      etag,
    });
    return { etag };
  }

  async headObject(bucket: string, objectKey: string): Promise<ObjectHeadResult> {
    this.assertOnline();
    const obj = this.objects.get(`${bucket}/${objectKey}`);
    if (!obj) {
      return { exists: false, contentLength: null, etag: null, sha256Metadata: null };
    }
    return {
      exists: true,
      contentLength: obj.buffer.byteLength,
      etag: obj.etag,
      sha256Metadata: obj.sha256,
    };
  }
}

class InMemoryReplRepo implements ReplicationJobRepository {
  readonly jobs = new Map<
    string,
    AudioReplicationJobRecord & { nextAttemptAt: number | null; error: string | null }
  >();
  readonly replicatedLogbooks = new Set<string>();
  nowMs = Date.now();

  seed(job: AudioReplicationJobRecord): void {
    this.jobs.set(job.jobId, { ...job, nextAttemptAt: null, error: null });
  }

  async claimNextJob(
    workerId: string,
    leaseDurationSec: number,
  ): Promise<AudioReplicationJobRecord | null> {
    for (const job of this.jobs.values()) {
      const eligible =
        job.status === 'QUEUED' ||
        (job.status === 'RETRY_WAIT' &&
          (job.nextAttemptAt === null || job.nextAttemptAt <= this.nowMs)) ||
        (job.status === 'LEASED' &&
          job.leaseExpiresAt !== null &&
          job.leaseExpiresAt.getTime() <= this.nowMs);
      if (eligible && job.attempts < job.maxAttempts) {
        job.status = 'LEASED';
        job.leaseOwner = workerId;
        job.leaseToken = randomUUID();
        job.leaseExpiresAt = new Date(this.nowMs + leaseDurationSec * 1000);
        job.attempts += 1;
        return { ...job };
      }
    }
    return null;
  }

  async renewLease(
    jobId: string,
    workerId: string,
    leaseToken: string,
    leaseDurationSec: number,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'LEASED' || job.leaseOwner !== workerId || job.leaseToken !== leaseToken) {
      return false;
    }
    job.leaseExpiresAt = new Date(this.nowMs + leaseDurationSec * 1000);
    return true;
  }

  async completeJob(
    jobId: string,
    logbookId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<'COMPLETED' | 'STALE_LEASE'> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'LEASED' || job.leaseOwner !== workerId || job.leaseToken !== leaseToken) {
      return 'STALE_LEASE';
    }
    job.status = 'SUCCEEDED';
    job.leaseExpiresAt = null;
    this.replicatedLogbooks.add(logbookId);
    return 'COMPLETED';
  }

  async scheduleRetry(
    jobId: string,
    workerId: string,
    leaseToken: string,
    delaySec: number,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'LEASED' || job.leaseOwner !== workerId || job.leaseToken !== leaseToken) {
      return false;
    }
    job.status = 'RETRY_WAIT';
    job.nextAttemptAt = this.nowMs + delaySec * 1000;
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAt = null;
    job.error = `${errorCode}: ${errorMessage}`;
    return true;
  }

  async markPermanentFailure(
    jobId: string,
    workerId: string,
    leaseToken: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'LEASED' || job.leaseOwner !== workerId || job.leaseToken !== leaseToken) {
      return false;
    }
    job.status = 'FAILED_FINAL';
    job.leaseToken = null;
    job.leaseExpiresAt = null;
    job.error = `${errorCode}: ${errorMessage}`;
    return true;
  }
}

function makeMetrics(): WorkerMetricsSnapshot {
  return {
    sttJobsClaimed: 0,
    sttJobsSucceeded: 0,
    sttJobsRetried: 0,
    sttJobsFailedPermanent: 0,
    sttFailoverCount: 0,
    replicationJobsClaimed: 0,
    replicationJobsSucceeded: 0,
    replicationJobsRetried: 0,
    replicationJobsFailedPermanent: 0,
    staleLeaseCount: 0,
  };
}

describe('Async MinIO Audio Replication Worker', () => {
  const logger = new StructuredLogger('test', 'worker', 'error', () => {});

  it('replicates audio from minio-1 to minio-2 with identical key and verified SHA-256', async () => {
    const audioBytes = Buffer.from('flutter-m4a-audio-binary-content-123456');
    const sha256 = computeSha256Hex(audioBytes);
    const key = 'audio/2026-12-02/att-10/lb-10.m4a';

    const minio1 = new FaultableMinioClient('minio-1');
    const minio2 = new FaultableMinioClient('minio-2');
    await minio1.putObject('presensi-audio', key, audioBytes, 'audio/mp4', sha256);

    const repo = new InMemoryReplRepo();
    repo.seed({
      jobId: 'repl-1',
      logbookId: 'lb-10',
      sourceNode: 'minio-1',
      targetNode: 'minio-2',
      bucket: 'presensi-audio',
      objectKey: key,
      expectedSha256: sha256,
      contentType: 'audio/mp4',
      status: 'QUEUED',
      attempts: 0,
      maxAttempts: 10,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    const registry = new MinioNodeRegistry([minio1, minio2]);
    const replicator = new AudioReplicator(registry, logger);
    const metrics = makeMetrics();
    const worker = new ReplicationWorker(
      repo,
      replicator,
      {
        workerId: 'worker-1',
        pollIntervalMs: 100,
        leaseDurationSec: 30,
        heartbeatIntervalSec: 10,
        baseBackoffSec: 2,
        maxBackoffSec: 30,
      },
      logger,
      metrics,
    );

    const ran = await worker.runOnce();
    expect(ran).toBe(true);
    expect(metrics.replicationJobsSucceeded).toBe(1);
    expect(repo.jobs.get('repl-1')!.status).toBe('SUCCEEDED');
    expect(repo.replicatedLogbooks.has('lb-10')).toBe(true);

    const replicatedObj = await minio2.getObject('presensi-audio', key);
    expect(replicatedObj.sha256).toBe(sha256);
    expect(replicatedObj.buffer.equals(audioBytes)).toBe(true);
  });

  it('backs off cleanly while target MinIO is down and completes once target recovers (including minio-2 -> minio-1 fallback)', async () => {
    const audioBytes = Buffer.from('uploaded-while-minio1-was-down');
    const sha256 = computeSha256Hex(audioBytes);
    const key = 'audio/2026-12-02/att-11/lb-11.m4a';

    const minio1 = new FaultableMinioClient('minio-1');
    const minio2 = new FaultableMinioClient('minio-2');
    // MinIO-1 is down, API wrote to MinIO-2 and queued replication minio-2 -> minio-1
    minio1.offline = true;
    await minio2.putObject('presensi-audio', key, audioBytes, 'audio/mp4', sha256);

    const repo = new InMemoryReplRepo();
    repo.seed({
      jobId: 'repl-recover',
      logbookId: 'lb-11',
      sourceNode: 'minio-2',
      targetNode: 'minio-1',
      bucket: 'presensi-audio',
      objectKey: key,
      expectedSha256: sha256,
      contentType: 'audio/mp4',
      status: 'QUEUED',
      attempts: 0,
      maxAttempts: 10,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    const registry = new MinioNodeRegistry([minio1, minio2]);
    const metrics = makeMetrics();
    const worker = new ReplicationWorker(
      repo,
      new AudioReplicator(registry, logger),
      {
        workerId: 'worker-2',
        pollIntervalMs: 100,
        leaseDurationSec: 30,
        heartbeatIntervalSec: 10,
        baseBackoffSec: 2,
        maxBackoffSec: 30,
      },
      logger,
      metrics,
    );

    // Attempt 1: target minio-1 is down -> RETRY_WAIT
    await worker.runOnce();
    expect(metrics.replicationJobsRetried).toBe(1);
    expect(repo.jobs.get('repl-recover')!.status).toBe('RETRY_WAIT');
    expect(repo.replicatedLogbooks.has('lb-11')).toBe(false);

    // MinIO-1 comes back online and backoff elapses
    minio1.offline = false;
    repo.nowMs += 10_000;

    // Attempt 2: succeeds and copies object to minio-1 with matching SHA-256
    await worker.runOnce();
    expect(metrics.replicationJobsSucceeded).toBe(1);
    expect(repo.jobs.get('repl-recover')!.status).toBe('SUCCEEDED');
    expect(repo.replicatedLogbooks.has('lb-11')).toBe(true);

    const restored = await minio1.getObject('presensi-audio', key);
    expect(restored.sha256).toBe(sha256);
    expect(restored.buffer.equals(audioBytes)).toBe(true);
  });

  it('fails permanently on SHA-256 checksum mismatch without writing corrupted bytes to target', async () => {
    const audioBytes = Buffer.from('corrupted-source-bytes');
    const wrongSha256 = 'a'.repeat(64);
    const key = 'audio/2026-12-02/att-12/lb-12.m4a';

    const minio1 = new FaultableMinioClient('minio-1');
    const minio2 = new FaultableMinioClient('minio-2');
    await minio1.putObject('presensi-audio', key, audioBytes, 'audio/mp4', computeSha256Hex(audioBytes));

    const repo = new InMemoryReplRepo();
    repo.seed({
      jobId: 'repl-bad-sha',
      logbookId: 'lb-12',
      sourceNode: 'minio-1',
      targetNode: 'minio-2',
      bucket: 'presensi-audio',
      objectKey: key,
      expectedSha256: wrongSha256,
      contentType: 'audio/mp4',
      status: 'QUEUED',
      attempts: 0,
      maxAttempts: 5,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    const metrics = makeMetrics();
    const worker = new ReplicationWorker(
      repo,
      new AudioReplicator(new MinioNodeRegistry([minio1, minio2]), logger),
      {
        workerId: 'worker-1',
        pollIntervalMs: 100,
        leaseDurationSec: 30,
        heartbeatIntervalSec: 10,
        baseBackoffSec: 2,
        maxBackoffSec: 30,
      },
      logger,
      metrics,
    );

    await worker.runOnce();
    expect(metrics.replicationJobsFailedPermanent).toBe(1);
    expect(repo.jobs.get('repl-bad-sha')!.status).toBe('FAILED_FINAL');
    expect(minio2.putCalls).toBe(0);
  });
});
