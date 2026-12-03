import os from 'node:os';
import type { LogLevel } from './logger.js';
import type { RouterId, RouterMode, WorkerConfig } from './types.js';

export const DEFAULT_HTTP_USER_AGENT =
  'PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)';
export const DEFAULT_ROUTER_A_MODEL = 'gemini/gemini-2.5-flash';

function firstDefined(env: NodeJS.ProcessEnv, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = env[key];
    if (val !== undefined && val.trim() !== '') {
      return val;
    }
  }
  return undefined;
}

function parseIntEnv(
  env: NodeJS.ProcessEnv,
  keys: string | string[],
  defaultValue: number,
  min = 1,
): number {
  const keyList = Array.isArray(keys) ? keys : [keys];
  const raw = firstDefined(env, keyList);
  if (raw === undefined) return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(
      `Invalid integer environment variable ${keyList[0]}: "${raw}" (must be >= ${min})`,
    );
  }
  return parsed;
}

function parseBoolEnv(env: NodeJS.ProcessEnv, key: string, defaultValue: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`Invalid boolean environment variable ${key}: "${raw}"`);
}

function parseRouterId(raw: string | undefined): RouterId {
  const normalized = (raw ?? 'A').trim().toUpperCase();
  if (normalized === 'A' || normalized === 'B') return normalized;
  throw new Error(`Invalid PRIMARY_ROUTER value "${raw}". Expected "A" or "B".`);
}

function parseRouterMode(
  env: NodeJS.ProcessEnv,
  key: string,
  defaultMode: RouterMode,
): RouterMode {
  const raw = env[key];
  if (!raw || raw.trim() === '') return defaultMode;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'live' || normalized === 'mock' || normalized === 'disabled') {
    return normalized;
  }
  throw new Error(`Invalid ${key} value "${raw}". Expected "live", "mock", or "disabled".`);
}

function parseLogLevel(raw: string | undefined): LogLevel {
  const normalized = (raw ?? 'info').trim().toLowerCase();
  if (
    normalized === 'debug' ||
    normalized === 'info' ||
    normalized === 'warn' ||
    normalized === 'error'
  ) {
    return normalized;
  }
  throw new Error(`Invalid LOG_LEVEL value "${raw}". Expected debug|info|warn|error.`);
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const workerId = (env.WORKER_ID ?? `worker-${os.hostname()}`).trim();
  const primaryRouter = parseRouterId(env.PRIMARY_ROUTER);
  const httpUserAgent =
    firstDefined(env, ['HTTP_USER_AGENT', 'WORKER_USER_AGENT'])?.trim() ?? DEFAULT_HTTP_USER_AGENT;

  const routerABaseUrl = normalizeBaseUrl(
    firstDefined(env, ['NINEROUTER_A_BASE_URL', 'ROUTER_A_BASE_URL']) ?? '',
  );
  const routerAApiKey = (
    firstDefined(env, ['NINEROUTER_A_API_KEY', 'ROUTER_A_API_KEY']) ?? ''
  ).trim();
  const routerASttModel = (
    firstDefined(env, ['ROUTER_A_STT_MODEL', 'NINEROUTER_A_STT_MODEL']) ?? DEFAULT_ROUTER_A_MODEL
  ).trim();
  const routerAFormatModel = (
    firstDefined(env, [
      'ROUTER_A_FORMATTER_MODEL',
      'ROUTER_A_FORMAT_MODEL',
      'NINEROUTER_A_FORMAT_MODEL',
      'NINEROUTER_A_LLM_MODEL',
    ]) ?? DEFAULT_ROUTER_A_MODEL
  ).trim();
  // Safe default: Router A defaults to 'live' (never silently switches to mock unless explicitly requested)
  const routerAMode = parseRouterMode(env, 'ROUTER_A_MODE', 'live');

  const routerBBaseUrl = normalizeBaseUrl(
    firstDefined(env, ['NINEROUTER_B_BASE_URL', 'ROUTER_B_BASE_URL']) ?? '',
  );
  const routerBApiKey = (
    firstDefined(env, ['NINEROUTER_B_API_KEY', 'ROUTER_B_API_KEY']) ?? ''
  ).trim();
  const routerBSttModel = (
    firstDefined(env, ['ROUTER_B_STT_MODEL', 'NINEROUTER_B_STT_MODEL']) ?? ''
  ).trim();
  const routerBFormatModel = (
    firstDefined(env, [
      'ROUTER_B_FORMATTER_MODEL',
      'ROUTER_B_FORMAT_MODEL',
      'NINEROUTER_B_FORMAT_MODEL',
      'NINEROUTER_B_LLM_MODEL',
    ]) ?? ''
  ).trim();
  // Safe staging default: Router B defaults to 'disabled' until real STT model is ready; 'mock' is strictly opt-in for local tests
  const routerBMode = parseRouterMode(env, 'ROUTER_B_MODE', 'disabled');

  const defaultSttTimeoutMs = parseIntEnv(
    env,
    ['STT_TIMEOUT_MS', 'NINEROUTER_TIMEOUT_MS'],
    60000,
    500,
  );
  const defaultFormatTimeoutMs = parseIntEnv(
    env,
    ['FORMAT_TIMEOUT_MS', 'NINEROUTER_TIMEOUT_MS'],
    45000,
    500,
  );

  if (routerAMode === 'disabled' && routerBMode === 'disabled') {
    throw new Error('At least one router (ROUTER_A_MODE or ROUTER_B_MODE) must be enabled');
  }
  if (routerAMode === 'live' && !routerABaseUrl) {
    throw new Error('ROUTER_A_MODE=live requires NINEROUTER_A_BASE_URL to be set');
  }
  if (routerBMode === 'live' && !routerBBaseUrl) {
    throw new Error('ROUTER_B_MODE=live requires NINEROUTER_B_BASE_URL to be set');
  }

  const defaultBucket = (env.MINIO_BUCKET ?? env.S3_BUCKET ?? 'presensi-audio').trim();

  const minioPrimaryEndpoint = normalizeBaseUrl(
    firstDefined(env, ['MINIO_PRIMARY_ENDPOINT', 'MINIO_1_ENDPOINT', 'MINIO_ENDPOINT']) ??
      'http://minio-1:9000',
  );
  const minioSecondaryEndpoint = normalizeBaseUrl(
    firstDefined(env, ['MINIO_SECONDARY_ENDPOINT', 'MINIO_2_ENDPOINT']) ?? 'http://minio-2:9000',
  );

  const leaseDurationSec = parseIntEnv(
    env,
    ['LEASE_DURATION_SECONDS', 'WORKER_LEASE_SECONDS', 'WORKER_LEASE_DURATION_SEC'],
    30,
    5,
  );
  const heartbeatIntervalSec = parseIntEnv(
    env,
    ['WORKER_HEARTBEAT_INTERVAL_SEC', 'HEARTBEAT_INTERVAL_SECONDS'],
    Math.max(2, Math.floor(leaseDurationSec / 3)),
    1,
  );

  if (heartbeatIntervalSec >= leaseDurationSec) {
    throw new Error(
      `WORKER_HEARTBEAT_INTERVAL_SEC (${heartbeatIntervalSec}) must be smaller than LEASE_DURATION_SECONDS (${leaseDurationSec})`,
    );
  }

  const replicationBaseMs = parseIntEnv(env, 'REPLICATION_RETRY_BASE_MS', 2000, 500);
  const replicationBaseBackoffSec = Math.max(1, Math.ceil(replicationBaseMs / 1000));
  const replicationMaxBackoffSec = parseIntEnv(env, 'REPLICATION_RETRY_MAX_SEC', 30, 2);

  return {
    workerId,
    primaryRouter,
    httpUserAgent,
    routerA: {
      id: 'A',
      mode: routerAMode,
      baseUrl: routerABaseUrl,
      apiKey: routerAApiKey,
      sttModel: routerASttModel,
      formatModel: routerAFormatModel,
      sttTimeoutMs: parseIntEnv(env, 'NINEROUTER_A_STT_TIMEOUT_MS', defaultSttTimeoutMs, 500),
      formatTimeoutMs: parseIntEnv(
        env,
        'NINEROUTER_A_FORMAT_TIMEOUT_MS',
        defaultFormatTimeoutMs,
        500,
      ),
      userAgent: httpUserAgent,
    },
    routerB: {
      id: 'B',
      mode: routerBMode,
      baseUrl: routerBBaseUrl,
      apiKey: routerBApiKey,
      sttModel: routerBSttModel,
      formatModel: routerBFormatModel,
      sttTimeoutMs: parseIntEnv(env, 'NINEROUTER_B_STT_TIMEOUT_MS', defaultSttTimeoutMs, 500),
      formatTimeoutMs: parseIntEnv(
        env,
        'NINEROUTER_B_FORMAT_TIMEOUT_MS',
        defaultFormatTimeoutMs,
        500,
      ),
      userAgent: httpUserAgent,
    },
    mysql: {
      host: (env.MYSQL_HOST ?? '127.0.0.1').trim(),
      port: parseIntEnv(env, 'MYSQL_PORT', 3306, 1),
      user: (firstDefined(env, ['MYSQL_APP_USER', 'MYSQL_USER']) ?? 'presensi_app').trim(),
      password: firstDefined(env, ['MYSQL_APP_PASSWORD', 'MYSQL_PASSWORD']) ?? '',
      database: (env.MYSQL_DATABASE ?? 'presensi_asisten').trim(),
      connectionLimit: parseIntEnv(env, 'MYSQL_POOL_SIZE', 10, 1),
    },
    minioPrimary: {
      nodeId: (env.MINIO_PRIMARY_NODE_ID ?? 'minio-1').trim(),
      endpoint: minioPrimaryEndpoint,
      region: (env.MINIO_REGION ?? 'us-east-1').trim(),
      bucket: (env.MINIO_PRIMARY_BUCKET ?? defaultBucket).trim(),
      accessKey: (
        firstDefined(env, [
          'MINIO_PRIMARY_ACCESS_KEY',
          'MINIO_1_ACCESS_KEY',
          'MINIO_ACCESS_KEY',
        ]) ?? ''
      ).trim(),
      secretKey: (
        firstDefined(env, [
          'MINIO_PRIMARY_SECRET_KEY',
          'MINIO_1_SECRET_KEY',
          'MINIO_SECRET_KEY',
        ]) ?? ''
      ).trim(),
      forcePathStyle: true,
    },
    minioSecondary: {
      nodeId: (env.MINIO_SECONDARY_NODE_ID ?? 'minio-2').trim(),
      endpoint: minioSecondaryEndpoint,
      region: (env.MINIO_REGION ?? 'us-east-1').trim(),
      bucket: (env.MINIO_SECONDARY_BUCKET ?? defaultBucket).trim(),
      accessKey: (
        firstDefined(env, [
          'MINIO_SECONDARY_ACCESS_KEY',
          'MINIO_2_ACCESS_KEY',
          'MINIO_ACCESS_KEY',
        ]) ?? ''
      ).trim(),
      secretKey: (
        firstDefined(env, [
          'MINIO_SECONDARY_SECRET_KEY',
          'MINIO_2_SECRET_KEY',
          'MINIO_SECRET_KEY',
        ]) ?? ''
      ).trim(),
      forcePathStyle: true,
    },
    pollIntervalMs: parseIntEnv(env, 'WORKER_POLL_INTERVAL_MS', 2000, 100),
    leaseDurationSec,
    heartbeatIntervalSec,
    baseBackoffSec: parseIntEnv(env, 'WORKER_BASE_BACKOFF_SEC', 3, 1),
    maxBackoffSec: parseIntEnv(env, 'WORKER_MAX_BACKOFF_SEC', 60, 5),
    replicationBaseBackoffSec,
    replicationMaxBackoffSec,
    healthPort: parseIntEnv(env, ['WORKER_HEALTH_PORT', 'PORT'], 3100, 0),
    enableSttWorker: parseBoolEnv(env, 'ENABLE_STT_WORKER', true),
    enableReplicationWorker: parseBoolEnv(env, 'ENABLE_REPLICATION_WORKER', true),
    logLevel: parseLogLevel(env.LOG_LEVEL),
  };
}
