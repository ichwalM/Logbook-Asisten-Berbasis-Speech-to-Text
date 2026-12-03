import type { Logger } from '../logger.js';
import { AudioReplicator, ReplicationError } from '../storage/replicator.js';
import type {
  AudioReplicationJobRecord,
  ReplicationJobRepository,
  WorkerMetricsSnapshot,
} from '../types.js';
import { computeBackoffDelaySec } from './backoff.js';
import { startLeaseHeartbeat } from './lease-heartbeat.js';

export interface ReplicationWorkerOptions {
  workerId: string;
  pollIntervalMs: number;
  leaseDurationSec: number;
  heartbeatIntervalSec: number;
  baseBackoffSec: number;
  maxBackoffSec: number;
}

export class ReplicationWorker {
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private wakeResolver: (() => void) | null = null;

  constructor(
    private readonly repo: ReplicationJobRepository,
    private readonly replicator: AudioReplicator,
    private readonly options: ReplicationWorkerOptions,
    private readonly logger: Logger,
    private readonly metrics: WorkerMetricsSnapshot,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.info('replication_worker_started', {
      poll_interval_ms: this.options.pollIntervalMs,
      lease_duration_sec: this.options.leaseDurationSec,
    });
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.wakeResolver?.();
    await this.loopPromise;
    this.logger.info('replication_worker_stopped');
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        const processed = await this.runOnce();
        if (!processed && this.running) {
          await this.sleep(this.options.pollIntervalMs);
        }
      } catch (err) {
        this.logger.error('replication_worker_loop_error', { error: err });
        if (this.running) {
          await this.sleep(this.options.pollIntervalMs);
        }
      }
    }
  }

  async runOnce(): Promise<boolean> {
    const job = await this.repo.claimNextJob(this.options.workerId, this.options.leaseDurationSec);
    if (!job) return false;

    this.metrics.replicationJobsClaimed += 1;
    await this.processJob(job);
    return true;
  }

  async processJob(job: AudioReplicationJobRecord): Promise<void> {
    const leaseToken = job.leaseToken ?? '';
    this.logger.info('replication_job_claimed', {
      job_id: job.jobId,
      logbook_id: job.logbookId,
      source_node: job.sourceNode,
      target_node: job.targetNode,
      object_key: job.objectKey,
      attempt: job.attempts,
      max_attempts: job.maxAttempts,
    });

    const heartbeat = startLeaseHeartbeat({
      jobId: job.jobId,
      jobKind: 'replication',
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
      const result = await this.replicator.replicate(job);

      if (heartbeat.leaseLost()) {
        return;
      }

      const outcome = await this.repo.completeJob(
        job.jobId,
        job.logbookId,
        this.options.workerId,
        leaseToken,
        result.verifiedSha256,
        result.targetEtag,
      );

      if (outcome === 'STALE_LEASE') {
        this.metrics.staleLeaseCount += 1;
        this.logger.warn('replication_job_stale_lease_discarded', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
        });
        return;
      }

      this.metrics.replicationJobsSucceeded += 1;
      this.logger.info('replication_job_completed', {
        job_id: job.jobId,
        logbook_id: job.logbookId,
        source_node: job.sourceNode,
        target_node: job.targetNode,
        object_key: job.objectKey,
        bytes_copied: result.bytesCopied,
        already_present: result.alreadyPresentOnTarget,
        sha256: result.verifiedSha256,
      });
    } catch (err) {
      if (heartbeat.leaseLost()) {
        return;
      }

      const retryable = err instanceof ReplicationError ? err.retryable : true;
      const errorCode = err instanceof ReplicationError ? err.code : 'REPLICATION_ERROR';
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
        this.metrics.replicationJobsRetried += 1;
        this.logger.warn('replication_job_retry_scheduled', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
          target_node: job.targetNode,
          attempt: job.attempts,
          max_attempts: job.maxAttempts,
          delay_sec: delaySec,
          error_code: errorCode,
        });
      } else {
        await this.repo.markPermanentFailure(
          job.jobId,
          this.options.workerId,
          leaseToken,
          errorCode,
          errorMessage,
        );
        this.metrics.replicationJobsFailedPermanent += 1;
        this.logger.error('replication_job_failed_permanent', {
          job_id: job.jobId,
          logbook_id: job.logbookId,
          target_node: job.targetNode,
          attempt: job.attempts,
          max_attempts: job.maxAttempts,
          error_code: errorCode,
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
