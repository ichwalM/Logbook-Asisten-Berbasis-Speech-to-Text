import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Logger } from '../logger.js';
import type { DualRouterPipeline } from '../providers/router-failover.js';
import { ProviderError } from '../providers/router-provider.js';
import type { MinioNodeRegistry } from '../storage/minio-client.js';
import type { SttJobRecord, SttJobRepository, WorkerMetricsSnapshot } from '../types.js';
import { computeBackoffDelaySec } from './backoff.js';
import { startLeaseHeartbeat } from './lease-heartbeat.js';

export interface SttWorkerOptions {
  workerId: string;
  pollIntervalMs: number;
  leaseDurationSec: number;
  heartbeatIntervalSec: number;
  baseBackoffSec: number;
  maxBackoffSec: number;
}

export class SttWorker {
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private wakeResolver: (() => void) | null = null;

  constructor(
    private readonly repo: SttJobRepository,
    private readonly minio: MinioNodeRegistry,
    private readonly pipeline: DualRouterPipeline,
    private readonly options: SttWorkerOptions,
    private readonly logger: Logger,
    private readonly metrics: WorkerMetricsSnapshot,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.info('stt_worker_started', {
      poll_interval_ms: this.options.pollIntervalMs,
      lease_duration_sec: this.options.leaseDurationSec,
      ...this.pipeline.getRouterSummary(),
    });
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.wakeResolver?.();
    await this.loopPromise;
    this.logger.info('stt_worker_stopped');
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        const processed = await this.runOnce();
        if (!processed && this.running) {
          await this.sleep(this.options.pollIntervalMs);
        }
      } catch (err) {
        this.logger.error('stt_worker_loop_error', { error: err });
        if (this.running) {
          await this.sleep(this.options.pollIntervalMs);
        }
      }
    }
  }

  async runOnce(): Promise<boolean> {
    const job = await this.repo.claimNextJob(this.options.workerId, this.options.leaseDurationSec);
    if (!job) return false;

    this.metrics.sttJobsClaimed += 1;
    await this.processJob(job);
    return true;
  }

  async processJob(job: SttJobRecord): Promise<void> {
    const leaseToken = job.leaseToken ?? '';
    this.logger.info('stt_job_claimed', {
      job_id: job.jobId,
      logbook_id: job.logbookId,
      attendance_id: job.attendanceId,
      attempt: job.attempts,
      max_attempts: job.maxAttempts,
      primary_minio_node: job.primaryMinioNode,
    });

    const heartbeat = startLeaseHeartbeat({
      jobId: job.jobId,
      jobKind: 'stt',
      intervalSec: this.options.heartbeatIntervalSec,
      renew: () =>
        this.repo.renewLease(
          job.jobId,
          this.options.workerId,
          leaseToken,
          this.options.leaseDurationSec,
        ),
      logger: this.logger,
      onLeaseLost: () => {
        this.metrics.staleLeaseCount += 1;
      },
    });

    try {
      // 1. Read audio from MinIO (preferring recorded primary node, fallback to secondary)
      const audioObj = await this.minio.readWithFallback(
        job.primaryMinioNode,
        job.minioBucket,
        job.minioObjectKey,
      );

      // Verify SHA-256 if stored in MySQL
      if (job.audioSha256 && audioObj.sha256.toLowerCase() !== job.audioSha256.toLowerCase()) {
        throw new ProviderError({
          message: `Audio SHA-256 mismatch for ${job.minioObjectKey}`,
          kind: 'INVALID_AUDIO',
          retryable: false,
          routerId: this.pipeline.getRouterSummary().primaryRouter,
        });
      }

      if (heartbeat.leaseLost()) {
        return;
      }

      // 2. Transcribe + format Indonesian logbook via 9Router A/B with automatic failover
      const filename = path.basename(job.minioObjectKey) || 'logbook_audio.m4a';
      const result = await this.pipeline.processAudio(
        {
          buffer: audioObj.buffer,
          filename,
          contentType: job.audioContentType || audioObj.contentType || 'audio/mp4',
          sha256: audioObj.sha256,
        },
        { jobId: job.jobId, logbookId: job.logbookId },
        heartbeat.signal,
      );

      if (result.failoverUsed) {
        this.metrics.sttFailoverCount += 1;
      }

      if (heartbeat.leaseLost()) {
        return;
      }

      // 3. Persist raw transcript & formatted logbook separately with lease + idempotency guard
      const resultFingerprint = createHash('sha256')
        .update(`${job.logbookId}:${result.rawTranscript}:${result.formattedContent}`)
        .digest('hex');

      const outcome = await this.repo.completeJob({
        jobId: job.jobId,
        logbookId: job.logbookId,
        leaseOwner: this.options.workerId,
        leaseToken,
        rawTranscript: result.rawTranscript,
        formattedContent: result.formattedContent,
        sttProvider: result.sttProvider,
        formatterProvider: result.formatterProvider,
        resultFingerprint,
      });

      if (outcome === 'STALE_LEASE') {
        this.metrics.staleLeaseCount += 1;
        this.logger.warn('stt_job_stale_lease_discarded', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
        });
        return;
      }

      this.metrics.sttJobsSucceeded += 1;
      this.logger.info('stt_job_completed', {
        job_id: job.jobId,
        logbook_id: job.logbookId,
        outcome,
        stt_provider: result.sttProvider,
        formatter_provider: result.formatterProvider,
        failover_used: result.failoverUsed,
        stt_failover_used: result.sttFailoverUsed,
        formatter_failover_used: result.formatterFailoverUsed,
        stt_latency_ms: result.sttLatencyMs,
        format_latency_ms: result.formatLatencyMs,
        audio_source_node: audioObj.sourceNode,
      });
    } catch (err) {
      if (heartbeat.leaseLost()) {
        this.logger.warn('stt_job_aborted_after_lease_loss', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
        });
        return;
      }

      const retryable = err instanceof ProviderError ? err.retryable : true;
      const errorCode = err instanceof ProviderError ? err.kind : 'WORKER_PROCESSING_ERROR';
      const errorMessage = err instanceof Error ? err.message : String(err);

      if (retryable && job.attempts < job.maxAttempts) {
        const delaySec = computeBackoffDelaySec(
          job.attempts,
          this.options.baseBackoffSec,
          this.options.maxBackoffSec,
        );
        await this.repo.scheduleRetry(
          job.jobId,
          this.options.workerId,
          leaseToken,
          delaySec,
          errorCode,
          errorMessage,
        );
        this.metrics.sttJobsRetried += 1;
        this.logger.warn('stt_job_retry_scheduled', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
          attempt: job.attempts,
          max_attempts: job.maxAttempts,
          delay_sec: delaySec,
          error_code: errorCode,
        });
      } else {
        await this.repo.markPermanentFailure(
          job.jobId,
          job.logbookId,
          this.options.workerId,
          leaseToken,
          errorCode,
          errorMessage,
        );
        this.metrics.sttJobsFailedPermanent += 1;
        this.logger.error('stt_job_failed_permanent_manual_fallback', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
          attempt: job.attempts,
          max_attempts: job.maxAttempts,
          error_code: errorCode,
          fallback: 'MANUAL_FALLBACK',
        });
      }
    } finally {
      heartbeat.stop();
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeResolver = null;
        resolve();
      }, ms);
      this.wakeResolver = () => {
        clearTimeout(timer);
        this.wakeResolver = null;
        resolve();
      };
    });
  }
}
