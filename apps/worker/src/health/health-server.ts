import http from 'node:http';
import type { Logger } from '../logger.js';
import type { WorkerConfig, WorkerMetricsSnapshot } from '../types.js';

export interface HealthServerHandle {
  port: number;
  close(): Promise<void>;
}

function buildRouterStatusSummary(config: WorkerConfig) {
  const routerNote = (id: 'A' | 'B', mode: 'live' | 'mock' | 'disabled'): string => {
    if (mode === 'disabled') {
      return id === 'B'
        ? 'Router B disabled (pending staging STT model confirmation)'
        : 'Router A disabled';
    }
    if (mode === 'mock') {
      return `Local mock adapter active for 9Router ${id} (local testing only)`;
    }
    return `Live 9Router ${id} HTTP adapter active`;
  };

  return {
    A: {
      mode: config.routerA.mode,
      enabled: config.routerA.mode !== 'disabled',
      stt_model: config.routerA.sttModel,
      format_model: config.routerA.formatModel,
      note: routerNote('A', config.routerA.mode),
    },
    B: {
      mode: config.routerB.mode,
      enabled: config.routerB.mode !== 'disabled',
      stt_model: config.routerB.sttModel || null,
      format_model: config.routerB.formatModel || null,
      note: routerNote('B', config.routerB.mode),
    },
  };
}

export function startHealthServer(params: {
  config: WorkerConfig;
  metrics: WorkerMetricsSnapshot;
  checkDb: () => Promise<boolean>;
  logger: Logger;
}): Promise<HealthServerHandle> {
  const startedAt = Date.now();

  const server = http.createServer(async (req, res) => {
    const url = req.url?.split('?')[0] ?? '/';

    if (req.method === 'GET' && url === '/health/live') {
      const payload = {
        status: 'ok',
        live: true,
        service: 'presensi-worker',
        worker_id: params.config.workerId,
        primary_router: params.config.primaryRouter,
        routers: buildRouterStatusSummary(params.config),
        uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
      };

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload));
      return;
    }

    if (req.method === 'GET' && url === '/health') {
      const dbOk = await params.checkDb().catch(() => false);
      const status = dbOk ? 200 : 503;

      const payload = {
        status: dbOk ? 'ok' : 'degraded',
        service: 'presensi-worker',
        worker_id: params.config.workerId,
        primary_router: params.config.primaryRouter,
        http_user_agent: params.config.httpUserAgent,
        routers: buildRouterStatusSummary(params.config),
        db: dbOk ? 'connected' : 'disconnected',
        uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
        metrics: { ...params.metrics },
      };

      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload));
      return;
    }

    if (req.method === 'GET' && url === '/metrics') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          worker_id: params.config.workerId,
          primary_router: params.config.primaryRouter,
          uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
          metrics: { ...params.metrics },
        }),
      );
      return;
    }

    res.writeHead(404, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(params.config.healthPort, '0.0.0.0', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : params.config.healthPort;
      params.logger.info('health_server_listening', { port: boundPort });
      resolve({
        port: boundPort,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}
