import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HTTP_USER_AGENT,
  DEFAULT_ROUTER_A_MODEL,
  loadConfig,
} from '../src/config.js';
import { startHealthServer } from '../src/health/health-server.js';
import { StructuredLogger } from '../src/logger.js';
import type { WorkerMetricsSnapshot } from '../src/types.js';

describe('Config, Redacted Logger & Health Server', () => {
  it('defaults Router A to live with gemini/gemini-2.5-flash, Router B to disabled, and sets default User-Agent', () => {
    const cfg = loadConfig({
      WORKER_ID: 'worker-1',
      PRIMARY_ROUTER: 'A',
      NINEROUTER_A_BASE_URL: 'https://router-a.example.com/v1',
      MYSQL_APP_USER: 'presensi_app',
      MYSQL_APP_PASSWORD: 'app-password',
      MINIO_ACCESS_KEY: 'bucket-scoped-key',
      MINIO_SECRET_KEY: 'bucket-scoped-secret',
    });

    expect(cfg.workerId).toBe('worker-1');
    expect(cfg.primaryRouter).toBe('A');
    expect(cfg.httpUserAgent).toBe(DEFAULT_HTTP_USER_AGENT);
    expect(cfg.routerA.mode).toBe('live');
    expect(cfg.routerA.sttModel).toBe(DEFAULT_ROUTER_A_MODEL);
    expect(cfg.routerA.formatModel).toBe(DEFAULT_ROUTER_A_MODEL);
    expect(cfg.routerB.mode).toBe('disabled');
    expect(cfg.minioPrimary.bucket).toBe('presensi-audio');
    expect(cfg.minioPrimary.accessKey).toBe('bucket-scoped-key');
    expect(cfg.minioPrimary.secretKey).toBe('bucket-scoped-secret');
    expect(cfg.mysql.user).toBe('presensi_app');
    expect(cfg.mysql.password).toBe('app-password');
    expect(cfg.mysql.database).toBe('presensi_asisten');
    expect(cfg.leaseDurationSec).toBe(30);
    expect(cfg.routerA.sttTimeoutMs).toBe(60000);
    expect(cfg.routerA.formatTimeoutMs).toBe(45000);
  });

  it('respects non-empty Router A model env values and only enables mock mode when explicitly configured', () => {
    const cfg = loadConfig({
      NINEROUTER_A_BASE_URL: 'https://router-a.example.com/v1',
      ROUTER_A_STT_MODEL: 'custom-stt-model',
      ROUTER_A_FORMATTER_MODEL: 'custom-formatter-model',
      ROUTER_B_MODE: 'mock',
      HTTP_USER_AGENT: 'CustomPresensiWorker/2.0',
    });

    expect(cfg.routerA.mode).toBe('live');
    expect(cfg.routerA.sttModel).toBe('custom-stt-model');
    expect(cfg.routerA.formatModel).toBe('custom-formatter-model');
    expect(cfg.routerB.mode).toBe('mock');
    expect(cfg.httpUserAgent).toBe('CustomPresensiWorker/2.0');
  });

  it('never silently falls back to mock when ROUTER_A_MODE is omitted and NINEROUTER_A_BASE_URL is missing', () => {
    expect(() => loadConfig({})).toThrow(/NINEROUTER_A_BASE_URL/);
  });

  it('rejects configuration where both Router A and Router B are disabled', () => {
    expect(() =>
      loadConfig({
        ROUTER_A_MODE: 'disabled',
        ROUTER_B_MODE: 'disabled',
      }),
    ).toThrow(/At least one router/);
  });

  it('strictly redacts secrets, API keys, bearer tokens, and raw transcripts in logs', () => {
    const lines: string[] = [];
    const logger = new StructuredLogger('presensi-worker', 'worker-1', 'info', (line) => {
      lines.push(line);
    });

    logger.info('sensitive_test', {
      api_key: 'sk-super-secret-1234567890',
      password: 'db-password-secret',
      raw_transcript: 'Ini adalah isi transkrip privat mahasiswa',
      error_msg: 'Upstream failed with Bearer eyJhbGciOiJIUzI1NiJ9.secret',
      safe_field: 'job-123',
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.api_key).toBe('[REDACTED]');
    expect(parsed.password).toBe('[REDACTED]');
    expect(parsed.raw_transcript).toBe('[REDACTED]');
    expect(String(parsed.error_msg)).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(parsed.safe_field).toBe('job-123');
  });

  it('exposes /health and /metrics explicitly reporting ROUTER_B_MODE=disabled, User-Agent, and DB status', async () => {
    const cfg = loadConfig({
      WORKER_ID: 'worker-1',
      PRIMARY_ROUTER: 'A',
      NINEROUTER_A_BASE_URL: 'https://router-a.example.com/v1',
      ROUTER_A_MODE: 'live',
      ROUTER_B_MODE: 'disabled',
      WORKER_HEALTH_PORT: '0',
    });
    const metrics: WorkerMetricsSnapshot = {
      sttJobsClaimed: 2,
      sttJobsSucceeded: 2,
      sttJobsRetried: 0,
      sttJobsFailedPermanent: 0,
      sttFailoverCount: 0,
      replicationJobsClaimed: 1,
      replicationJobsSucceeded: 1,
      replicationJobsRetried: 0,
      replicationJobsFailedPermanent: 0,
      staleLeaseCount: 0,
    };

    let dbHealthy = true;
    const handle = await startHealthServer({
      config: cfg,
      metrics,
      checkDb: async () => dbHealthy,
      logger: new StructuredLogger('test', 'worker-1', 'error', () => {}),
    });

    try {
      const okRes = await fetch(`http://127.0.0.1:${handle.port}/health`);
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as {
        status: string;
        worker_id: string;
        primary_router: string;
        http_user_agent: string;
        routers: {
          A: { mode: string; enabled: boolean; stt_model: string };
          B: { mode: string; enabled: boolean; note: string };
        };
      };
      expect(body.status).toBe('ok');
      expect(body.worker_id).toBe('worker-1');
      expect(body.primary_router).toBe('A');
      expect(body.http_user_agent).toBe(DEFAULT_HTTP_USER_AGENT);
      expect(body.routers.A.mode).toBe('live');
      expect(body.routers.A.enabled).toBe(true);
      expect(body.routers.A.stt_model).toBe(DEFAULT_ROUTER_A_MODEL);
      expect(body.routers.B.mode).toBe('disabled');
      expect(body.routers.B.enabled).toBe(false);
      expect(body.routers.B.note).toContain('disabled');

      dbHealthy = false;
      const degradedRes = await fetch(`http://127.0.0.1:${handle.port}/health`);
      expect(degradedRes.status).toBe(503);
      expect(degradedRes.headers.get('cache-control')).toBe('no-store');

      // /health/live MUST stay fast 200 OK independent of DB / 9Router health
      const liveRes = await fetch(`http://127.0.0.1:${handle.port}/health/live`);
      expect(liveRes.status).toBe(200);
      expect(liveRes.headers.get('cache-control')).toBe('no-store');
      const liveBody = (await liveRes.json()) as {
        status: string;
        live: boolean;
        worker_id: string;
        routers: { B: { mode: string } };
      };
      expect(liveBody.status).toBe('ok');
      expect(liveBody.live).toBe(true);
      expect(liveBody.worker_id).toBe('worker-1');
      expect(liveBody.routers.B.mode).toBe('disabled');

      const metricsRes = await fetch(`http://127.0.0.1:${handle.port}/metrics`);
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.headers.get('cache-control')).toBe('no-store');
      const metricsBody = (await metricsRes.json()) as { metrics: WorkerMetricsSnapshot };
      expect(metricsBody.metrics.sttJobsSucceeded).toBe(2);
    } finally {
      await handle.close();
    }
  });
});
