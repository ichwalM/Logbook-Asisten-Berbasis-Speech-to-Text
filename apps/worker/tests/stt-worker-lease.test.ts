import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HTTP_USER_AGENT } from '../src/config.js';
import { StructuredLogger } from '../src/logger.js';
import { DualRouterPipeline } from '../src/providers/router-failover.js';
import { NineRouterMockAdapter } from '../src/providers/router-mock.js';
import { ProviderError } from '../src/providers/router-provider.js';
import { MinioNodeRegistry, computeSha256Hex } from '../src/storage/minio-client.js';
import type {
  MinioStorageClient,
  ObjectHeadResult,
  ObjectReadResult,
  RouterEndpointConfig,
  RouterProviderAdapter,
  SttJobCompletionPayload,
  SttJobRecord,
  SttJobRepository,
  WorkerMetricsSnapshot,
} from '../src/types.js';
import { SttWorker } from '../src/workers/stt-worker.js';

interface InMemoryLogbookRow {
  logbookId: string;
  attendanceId: string;
  status: 'DRAFT' | 'AUDIO_PENDING' | 'PROCESSING' | 'READY_REVIEW' | 'MANUAL_REVIEW' | 'CONFIRMED';
  rawTranscript: string | null;
  aiFormattedText: string | null;
  sttProvider: string | null;
  formatterProvider: string | null;
  source: 'AI_REVIEWED' | 'MANUAL_FALLBACK' | null;
  version: number;
  writeCount: number;
}

class InMemorySttRepository implements SttJobRepository {
  readonly jobs = new Map<string, SttJobRecord & { nextAttemptAt: number | null; errorCode: string | null }>();
  readonly logbooks = new Map<string, InMemoryLogbookRow>();
  nowMs = Date.now();
  renewCount = 0;

  seed(job: SttJobRecord, logbookStatus: InMemoryLogbookRow['status'] = 'PROCESSING'): void {
    this.jobs.set(job.jobId, { ...job, nextAttemptAt: null, errorCode: null });
    this.logbooks.set(job.logbookId, {
      logbookId: job.logbookId,
      attendanceId: job.attendanceId,
      status: logbookStatus,
      rawTranscript: null,
      aiFormattedText: null,
      sttProvider: null,
      formatterProvider: null,
      source: null,
      version: 1,
      writeCount: 0,
    });
  }

  async claimNextJob(workerId: string, leaseDurationSec: number): Promise<SttJobRecord | null> {
    for (const job of this.jobs.values()) {
      const eligible =
        job.status === 'QUEUED' ||
        (job.status === 'RETRY_WAIT' && (job.nextAttemptAt === null || job.nextAttemptAt <= this.nowMs)) ||
        (job.status === 'LEASED' && job.leaseExpiresAt !== null && job.leaseExpiresAt.getTime() <= this.nowMs);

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
    this.renewCount += 1;
    return true;
  }

  async completeJob(
    payload: SttJobCompletionPayload,
  ): Promise<'COMPLETED' | 'ALREADY_FINALIZED' | 'STALE_LEASE'> {
    const job = this.jobs.get(payload.jobId);
    if (
      !job ||
      job.status !== 'LEASED' ||
      job.leaseOwner !== payload.leaseOwner ||
      job.leaseToken !== payload.leaseToken
    ) {
      return 'STALE_LEASE';
    }
    job.status = 'SUCCEEDED';
    job.leaseExpiresAt = null;

    const lb = this.logbooks.get(payload.logbookId)!;
    if (lb.status === 'PROCESSING' || lb.status === 'AUDIO_PENDING' || lb.status === 'DRAFT') {
      lb.rawTranscript = payload.rawTranscript;
      lb.aiFormattedText = payload.formattedContent;
      lb.sttProvider = payload.sttProvider;
      lb.formatterProvider = payload.formatterProvider;
      lb.source = 'AI_REVIEWED';
      lb.status = 'READY_REVIEW';
      lb.version += 1;
      lb.writeCount += 1;
      return 'COMPLETED';
    }
    return 'ALREADY_FINALIZED';
  }

  async scheduleRetry(
    jobId: string,
    workerId: string,
    leaseToken: string,
    delaySec: number,
    errorCode: string,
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
    job.errorCode = errorCode;
    return true;
  }

  async markPermanentFailure(
    jobId: string,
    logbookId: string,
    workerId: string,
    leaseToken: string,
    errorCode: string,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'LEASED' || job.leaseOwner !== workerId || job.leaseToken !== leaseToken) {
      return false;
    }
    job.status = 'FAILED_FINAL';
    job.leaseToken = null;
    job.leaseExpiresAt = null;
    job.errorCode = errorCode;

    const lb = this.logbooks.get(logbookId)!;
    if (lb.status === 'PROCESSING' || lb.status === 'AUDIO_PENDING' || lb.status === 'DRAFT') {
      lb.status = 'MANUAL_REVIEW';
      lb.source = 'MANUAL_FALLBACK';
      lb.version += 1;
    }
    return true;
  }
}

class InMemoryMinioClient implements MinioStorageClient {
  readonly objects = new Map<string, { buffer: Buffer; contentType: string; sha256: string }>();
  constructor(
    readonly nodeId: string,
    readonly bucket = 'presensi-audio',
  ) {}

  async getObject(bucket: string, objectKey: string): Promise<ObjectReadResult> {
    const obj = this.objects.get(`${bucket}/${objectKey}`);
    if (!obj) throw new Error('NoSuchKey');
    return {
      buffer: obj.buffer,
      contentType: obj.contentType,
      etag: `"${obj.sha256.slice(0, 32)}"`,
      sha256: obj.sha256,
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
    this.objects.set(`${bucket}/${objectKey}`, { buffer: body, contentType, sha256 });
    return { etag: sha256.slice(0, 32) };
  }

  async headObject(bucket: string, objectKey: string): Promise<ObjectHeadResult> {
    const obj = this.objects.get(`${bucket}/${objectKey}`);
    if (!obj) return { exists: false, contentLength: null, etag: null, sha256Metadata: null };
    return {
      exists: true,
      contentLength: obj.buffer.byteLength,
      etag: obj.sha256.slice(0, 32),
      sha256Metadata: obj.sha256,
    };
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

function makeEndpoint(id: 'A' | 'B'): RouterEndpointConfig {
  return {
    id,
    mode: 'mock',
    baseUrl: '',
    apiKey: '',
    sttModel: `mock-stt-${id}`,
    formatModel: `mock-fmt-${id}`,
    sttTimeoutMs: 2000,
    formatTimeoutMs: 2000,
    userAgent: DEFAULT_HTTP_USER_AGENT,
  };
}

describe('SttWorker Lease Recovery, Heartbeat & Manual Fallback', () => {
  const logger = new StructuredLogger('test', 'worker', 'error', () => {});

  it('recovers safely when worker-1 crashes mid-job and prevents duplicate logbooks', async () => {
    const audioBuf = Buffer.from('m4a-simulated-audio-payload-crash-recovery');
    const sha256 = computeSha256Hex(audioBuf);

    const minio1 = new InMemoryMinioClient('minio-1');
    await minio1.putObject(
      'presensi-audio',
      'audio/2026-12-02/att-1/lb-1.m4a',
      audioBuf,
      'audio/mp4',
      sha256,
    );
    const registry = new MinioNodeRegistry([minio1]);

    const repo = new InMemorySttRepository();
    repo.seed({
      jobId: 'job-crash-1',
      logbookId: 'lb-1',
      attendanceId: 'att-1',
      minioBucket: 'presensi-audio',
      minioObjectKey: 'audio/2026-12-02/att-1/lb-1.m4a',
      audioContentType: 'audio/mp4',
      audioSha256: sha256,
      primaryMinioNode: 'minio-1',
      status: 'QUEUED',
      attempts: 0,
      maxAttempts: 4,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    // Step 1: worker-1 claims job and then "crashes" mid-processing (never completes or renews)
    const worker1Claimed = await repo.claimNextJob('worker-1', 10);
    expect(worker1Claimed).not.toBeNull();
    expect(worker1Claimed!.leaseOwner).toBe('worker-1');
    expect(worker1Claimed!.attempts).toBe(1);

    // Before lease expiry, worker-2 cannot steal it
    expect(await repo.claimNextJob('worker-2', 10)).toBeNull();

    // Step 2: Advance clock past lease expiry (simulating dead worker-1)
    repo.nowMs += 11_000;

    // Step 3: worker-2 picks up the expired-lease job and completes it
    const metrics2 = makeMetrics();
    const pipeline2 = new DualRouterPipeline(
      'B',
      new NineRouterMockAdapter(makeEndpoint('A'), { simulatedLatencyMs: 5 }),
      new NineRouterMockAdapter(makeEndpoint('B'), { simulatedLatencyMs: 5 }),
      logger,
    );
    const worker2 = new SttWorker(
      repo,
      registry,
      pipeline2,
      {
        workerId: 'worker-2',
        pollIntervalMs: 100,
        leaseDurationSec: 10,
        heartbeatIntervalSec: 3,
        baseBackoffSec: 1,
        maxBackoffSec: 10,
      },
      logger,
      metrics2,
    );

    const processed = await worker2.runOnce();
    expect(processed).toBe(true);
    expect(metrics2.sttJobsSucceeded).toBe(1);

    const jobAfter = repo.jobs.get('job-crash-1')!;
    const lbAfter = repo.logbooks.get('lb-1')!;
    expect(jobAfter.status).toBe('SUCCEEDED');
    expect(jobAfter.attempts).toBe(2);
    expect(jobAfter.leaseOwner).toBe('worker-2');
    expect(lbAfter.status).toBe('READY_REVIEW');
    expect(lbAfter.rawTranscript).toBeTruthy();
    expect(lbAfter.aiFormattedText).toBeTruthy();
    expect(lbAfter.rawTranscript).not.toBe(lbAfter.aiFormattedText);
    expect(lbAfter.sttProvider).toBe('router_b_mock');
    expect(lbAfter.writeCount).toBe(1);

    // Step 4: Even if zombie worker-1 wakes up with its old leaseToken and tries to commit, it is rejected
    const staleOutcome = await repo.completeJob({
      jobId: 'job-crash-1',
      logbookId: 'lb-1',
      leaseOwner: 'worker-1',
      leaseToken: worker1Claimed!.leaseToken!,
      rawTranscript: 'stale zombie transcript',
      formattedContent: 'stale zombie formatted',
      sttProvider: 'router_a',
      formatterProvider: 'router_a',
      resultFingerprint: 'stale',
    });
    expect(staleOutcome).toBe('STALE_LEASE');
    expect(repo.logbooks.get('lb-1')!.writeCount).toBe(1);
    expect(repo.logbooks.get('lb-1')!.rawTranscript).not.toBe('stale zombie transcript');
  });

  it('transitions job to FAILED_FINAL and logbook to MANUAL_REVIEW with MANUAL_FALLBACK after permanent failure', async () => {
    const audioBuf = Buffer.from('m4a-audio-permanent-fail');
    const sha256 = computeSha256Hex(audioBuf);

    const minio1 = new InMemoryMinioClient('minio-1');
    await minio1.putObject('presensi-audio', 'audio/2026-12-02/att-2/lb-2.m4a', audioBuf, 'audio/mp4', sha256);
    const registry = new MinioNodeRegistry([minio1]);

    const repo = new InMemorySttRepository();
    repo.seed({
      jobId: 'job-fail-1',
      logbookId: 'lb-2',
      attendanceId: 'att-2',
      minioBucket: 'presensi-audio',
      minioObjectKey: 'audio/2026-12-02/att-2/lb-2.m4a',
      audioContentType: 'audio/mp4',
      audioSha256: sha256,
      primaryMinioNode: 'minio-1',
      status: 'QUEUED',
      attempts: 1, // Already tried once
      maxAttempts: 2, // This next claim is the final attempt
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    const alwaysFailRouter = (id: 'A' | 'B'): RouterProviderAdapter => ({
      id,
      mode: 'live',
      sttModel: 'x',
      formatModel: 'y',
      async transcribe() {
        throw new ProviderError({
          message: `Router ${id} unavailable`,
          kind: 'SERVER_ERROR',
          retryable: true,
          statusCode: 503,
          routerId: id,
        });
      },
      async formatLogbook() {
        throw new ProviderError({
          message: 'Router A 503',
          kind: 'SERVER_ERROR',
          retryable: true,
          statusCode: 503,
          routerId: 'A',
        });
      },
    });

    const metrics = makeMetrics();
    const pipeline = new DualRouterPipeline('A', alwaysFailRouter('A'), alwaysFailRouter('B'), logger);
    const worker = new SttWorker(
      repo,
      registry,
      pipeline,
      {
        workerId: 'worker-1',
        pollIntervalMs: 100,
        leaseDurationSec: 15,
        heartbeatIntervalSec: 5,
        baseBackoffSec: 1,
        maxBackoffSec: 10,
      },
      logger,
      metrics,
    );

    await worker.runOnce();

    expect(metrics.sttJobsFailedPermanent).toBe(1);
    expect(repo.jobs.get('job-fail-1')!.status).toBe('FAILED_FINAL');
    expect(repo.logbooks.get('lb-2')!.status).toBe('MANUAL_REVIEW');
    expect(repo.logbooks.get('lb-2')!.source).toBe('MANUAL_FALLBACK');
  });

  it('transitions to MANUAL_REVIEW / MANUAL_FALLBACK when Router B is disabled and Router A exhausts retries', async () => {
    const audioBuf = Buffer.from('m4a-audio-router-b-disabled');
    const sha256 = computeSha256Hex(audioBuf);

    const minio1 = new InMemoryMinioClient('minio-1');
    await minio1.putObject(
      'presensi-audio',
      'audio/2026-12-02/att-3/lb-3.m4a',
      audioBuf,
      'audio/mp4',
      sha256,
    );
    const registry = new MinioNodeRegistry([minio1]);

    const repo = new InMemorySttRepository();
    repo.seed({
      jobId: 'job-disabled-b-fallback',
      logbookId: 'lb-3',
      attendanceId: 'att-3',
      minioBucket: 'presensi-audio',
      minioObjectKey: 'audio/2026-12-02/att-3/lb-3.m4a',
      audioContentType: 'audio/mp4',
      audioSha256: sha256,
      primaryMinioNode: 'minio-1',
      status: 'QUEUED',
      attempts: 0,
      maxAttempts: 2,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    const failingRouterA: RouterProviderAdapter = {
      id: 'A',
      mode: 'live',
      sttModel: 'gemini/gemini-2.5-flash',
      formatModel: 'gemini/gemini-2.5-flash',
      async transcribe() {
        throw new ProviderError({
          message: 'Router A 503',
          kind: 'SERVER_ERROR',
          retryable: true,
          statusCode: 503,
          routerId: 'A',
        });
      },
      async formatLogbook() {
        throw new ProviderError({
          message: 'Router A 503',
          kind: 'SERVER_ERROR',
          retryable: true,
          statusCode: 503,
          routerId: 'A',
        });
      },
    };

    const metrics = makeMetrics();
    const pipeline = new DualRouterPipeline('A', failingRouterA, null, logger);
    const worker = new SttWorker(
      repo,
      registry,
      pipeline,
      {
        workerId: 'worker-1',
        pollIntervalMs: 100,
        leaseDurationSec: 15,
        heartbeatIntervalSec: 5,
        baseBackoffSec: 1,
        maxBackoffSec: 5,
      },
      logger,
      metrics,
    );

    // Attempt 1 -> RETRY_WAIT (no failover to disabled Router B)
    await worker.runOnce();
    expect(metrics.sttFailoverCount).toBe(0);
    expect(metrics.sttJobsRetried).toBe(1);
    expect(repo.jobs.get('job-disabled-b-fallback')!.status).toBe('RETRY_WAIT');

    // Attempt 2 (final) -> FAILED_FINAL + MANUAL_REVIEW / MANUAL_FALLBACK
    repo.nowMs += 10_000;
    await worker.runOnce();
    expect(metrics.sttFailoverCount).toBe(0);
    expect(metrics.sttJobsFailedPermanent).toBe(1);
    expect(repo.jobs.get('job-disabled-b-fallback')!.status).toBe('FAILED_FINAL');
    expect(repo.logbooks.get('lb-3')!.status).toBe('MANUAL_REVIEW');
    expect(repo.logbooks.get('lb-3')!.source).toBe('MANUAL_FALLBACK');
  });

  it('logs failover_used, stt_provider, and formatter_provider cleanly without leaking transcripts or secrets', async () => {
    const audioBuf = Buffer.from('m4a-audio-failover-log-proof');
    const sha256 = computeSha256Hex(audioBuf);

    const minio1 = new InMemoryMinioClient('minio-1');
    await minio1.putObject(
      'presensi-audio',
      'audio/2026-12-03/att-4/lb-4.m4a',
      audioBuf,
      'audio/mp4',
      sha256,
    );
    const registry = new MinioNodeRegistry([minio1]);

    const repo = new InMemorySttRepository();
    repo.seed({
      jobId: 'job-log-proof',
      logbookId: 'lb-4',
      attendanceId: 'att-4',
      minioBucket: 'presensi-audio',
      minioObjectKey: 'audio/2026-12-03/att-4/lb-4.m4a',
      audioContentType: 'audio/mp4',
      audioSha256: sha256,
      primaryMinioNode: 'minio-1',
      status: 'QUEUED',
      attempts: 0,
      maxAttempts: 3,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      version: 1,
    });

    const failingA: RouterProviderAdapter = {
      id: 'A',
      mode: 'live',
      sttModel: 'gemini/gemini-2.5-flash',
      formatModel: 'logbook',
      async transcribe() {
        throw new ProviderError({
          message: 'Router A 429',
          kind: 'RATE_LIMITED',
          retryable: true,
          statusCode: 429,
          routerId: 'A',
        });
      },
      async formatLogbook() {
        throw new ProviderError({
          message: 'Router A 503',
          kind: 'SERVER_ERROR',
          retryable: true,
          statusCode: 503,
          routerId: 'A',
        });
      },
    };

    const capturedLogs: Array<Record<string, unknown>> = [];
    const capturingLogger = new StructuredLogger('presensi-worker', 'worker-1', 'info', (line) => {
      capturedLogs.push(JSON.parse(line) as Record<string, unknown>);
    });

    const routerB = new NineRouterMockAdapter(makeEndpoint('B'), {
      simulatedLatencyMs: 5,
      customTranscript: 'Transkrip rahasia mahasiswa NIM 24069999',
    });

    const metrics = makeMetrics();
    const pipeline = new DualRouterPipeline('A', failingA, routerB, capturingLogger);
    const worker = new SttWorker(
      repo,
      registry,
      pipeline,
      {
        workerId: 'worker-1',
        pollIntervalMs: 100,
        leaseDurationSec: 15,
        heartbeatIntervalSec: 5,
        baseBackoffSec: 1,
        maxBackoffSec: 5,
      },
      capturingLogger,
      metrics,
    );

    await worker.runOnce();

    const completedEvent = capturedLogs.find((entry) => entry.event === 'stt_job_completed');
    expect(completedEvent).toBeDefined();
    expect(completedEvent?.stt_provider).toBe('router_b_mock');
    expect(completedEvent?.formatter_provider).toBe('router_b_mock');
    expect(completedEvent?.failover_used).toBe(true);
    expect(completedEvent?.stt_failover_used).toBe(true);
    expect(completedEvent?.formatter_failover_used).toBe(true);
    expect(JSON.stringify(capturedLogs)).not.toContain('24069999');
  });
});
