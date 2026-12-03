import dns from 'node:dns';
import { loadConfig } from './config.js';

dns.setDefaultResultOrder('ipv4first');
import { createMysqlPool, pingMysql } from './db/pool.js';
import { MysqlReplicationJobRepository } from './db/replication-job-repo.js';
import { MysqlSttJobRepository } from './db/stt-job-repo.js';
import { startHealthServer } from './health/health-server.js';
import { StructuredLogger } from './logger.js';
import { DualRouterPipeline, createRouterAdapter } from './providers/router-failover.js';
import { AwsMinioStorageClient, MinioNodeRegistry } from './storage/minio-client.js';
import { AudioReplicator } from './storage/replicator.js';
import type { WorkerMetricsSnapshot } from './types.js';
import { ReplicationWorker } from './workers/replication-worker.js';
import { SttWorker } from './workers/stt-worker.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = new StructuredLogger('presensi-worker', config.workerId, config.logLevel);

  logger.info('worker_booting', {
    primary_router: config.primaryRouter,
    http_user_agent: config.httpUserAgent,
    router_a_mode: config.routerA.mode,
    router_a_stt_model: config.routerA.sttModel,
    router_a_format_model: config.routerA.formatModel,
    router_b_mode: config.routerB.mode,
    router_b_stt_model: config.routerB.sttModel || null,
    router_b_format_model: config.routerB.formatModel || null,
    router_b_status_note:
      config.routerB.mode === 'disabled'
        ? '9Router B is DISABLED (pending staging STT model confirmation)'
        : config.routerB.mode === 'mock'
          ? '9Router B running in MOCK mode (local testing only)'
          : '9Router B running in LIVE HTTP mode',
    mysql_host: config.mysql.host,
    mysql_port: config.mysql.port,
    mysql_database: config.mysql.database,
    minio_primary_node: config.minioPrimary.nodeId,
    minio_secondary_node: config.minioSecondary.nodeId,
    minio_bucket: config.minioPrimary.bucket,
    lease_duration_sec: config.leaseDurationSec,
    heartbeat_interval_sec: config.heartbeatIntervalSec,
    poll_interval_ms: config.pollIntervalMs,
  });

  const metrics: WorkerMetricsSnapshot = {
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

  const pool = createMysqlPool(config.mysql);
  const sttRepo = new MysqlSttJobRepository(pool);
  const replRepo = new MysqlReplicationJobRepository(pool);

  const minioPrimary = new AwsMinioStorageClient(config.minioPrimary);
  const minioSecondary = new AwsMinioStorageClient(config.minioSecondary);
  const minioRegistry = new MinioNodeRegistry([minioPrimary, minioSecondary]);

  const routerA = createRouterAdapter(config.routerA);
  const routerB = createRouterAdapter(config.routerB);
  const pipeline = new DualRouterPipeline(config.primaryRouter, routerA, routerB, logger);

  const sttWorker = new SttWorker(
    sttRepo,
    minioRegistry,
    pipeline,
    {
      workerId: config.workerId,
      pollIntervalMs: config.pollIntervalMs,
      leaseDurationSec: config.leaseDurationSec,
      heartbeatIntervalSec: config.heartbeatIntervalSec,
      baseBackoffSec: config.baseBackoffSec,
      maxBackoffSec: config.maxBackoffSec,
    },
    logger,
    metrics,
  );

  const replicator = new AudioReplicator(minioRegistry, logger);
  const replicationWorker = new ReplicationWorker(
    replRepo,
    replicator,
    {
      workerId: config.workerId,
      pollIntervalMs: config.pollIntervalMs,
      leaseDurationSec: config.leaseDurationSec,
      heartbeatIntervalSec: config.heartbeatIntervalSec,
      baseBackoffSec: config.replicationBaseBackoffSec,
      maxBackoffSec: config.replicationMaxBackoffSec,
    },
    logger,
    metrics,
  );

  const healthServer =
    config.healthPort > 0
      ? await startHealthServer({
          config,
          metrics,
          checkDb: () => pingMysql(pool),
          logger,
        })
      : null;

  if (config.enableSttWorker) {
    sttWorker.start();
  }
  if (config.enableReplicationWorker) {
    replicationWorker.start();
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('worker_shutting_down', { signal });
    await Promise.allSettled([
      sttWorker.stop(),
      replicationWorker.stop(),
      healthServer ? healthServer.close() : Promise.resolve(),
    ]);
    await pool.end();
    logger.info('worker_shutdown_complete');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  process.stderr.write(`Fatal worker startup error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
