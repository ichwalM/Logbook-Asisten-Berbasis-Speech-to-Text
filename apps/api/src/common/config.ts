import os from 'os';

export const APP_CONFIG = 'APP_CONFIG';

export interface MinioNodeConfig {
  nodeId: string;
  endpoint: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
  region: string;
}

export interface AppConfig {
  port: number;
  instanceId: string;
  nodeEnv: string;
  corsOrigin: string;
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
    connectionLimit: number;
  };
  jwt: {
    accessSecret: string;
    refreshSecret: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
  };
  minio: {
    primary: MinioNodeConfig;
    secondary: MinioNodeConfig | null;
    timeoutMs: number;
    healthProbeTimeoutMs: number;
    healthProbeCacheMs: number;
  };
  audio: {
    maxSizeBytes: number;
    maxDurationSeconds: number;
  };
  migrationsDir: string;
}

export function loadConfig(): AppConfig {
  const primaryEndpoint = process.env.MINIO_PRIMARY_ENDPOINT || 'http://127.0.0.1:9000';
  const secondaryEndpoint = process.env.MINIO_SECONDARY_ENDPOINT || '';

  return {
    port: Number(process.env.PORT || 3000),
    instanceId: process.env.INSTANCE_ID || process.env.HOSTNAME || os.hostname() || 'api-1',
    nodeEnv: process.env.NODE_ENV || 'development',
    corsOrigin: process.env.CORS_ORIGIN || '*',
    db: {
      host: process.env.DB_HOST || process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || process.env.MYSQL_PORT || 3306),
      user: process.env.DB_USER || process.env.MYSQL_APP_USER || 'presensi_app',
      password: process.env.DB_PASSWORD || process.env.MYSQL_APP_PASSWORD || 'presensi_local_dev',
      database: process.env.DB_NAME || process.env.MYSQL_DATABASE || 'presensi_asisten',
      connectionLimit: Number(process.env.DB_POOL_SIZE || 15),
    },
    jwt: {
      accessSecret: process.env.JWT_ACCESS_SECRET || 'local-dev-access-secret-change-in-staging',
      refreshSecret: process.env.JWT_REFRESH_SECRET || 'local-dev-refresh-secret-change-in-staging',
      accessTtlSeconds: Number(process.env.JWT_ACCESS_TTL_SEC || 900),
      refreshTtlSeconds: Number(process.env.JWT_REFRESH_TTL_SEC || 60 * 60 * 24 * 7),
    },
    minio: {
      primary: {
        nodeId: process.env.MINIO_PRIMARY_NODE || 'minio-1',
        endpoint: primaryEndpoint,
        accessKey: process.env.MINIO_PRIMARY_ACCESS_KEY || process.env.MINIO_ACCESS_KEY || 'minioadmin',
        secretKey: process.env.MINIO_PRIMARY_SECRET_KEY || process.env.MINIO_SECRET_KEY || 'minioadmin123',
        bucket: process.env.MINIO_PRIMARY_BUCKET || process.env.MINIO_BUCKET || 'presensi-audio',
        region: process.env.MINIO_REGION || 'us-east-1',
      },
      secondary: secondaryEndpoint
        ? {
            nodeId: process.env.MINIO_SECONDARY_NODE || 'minio-2',
            endpoint: secondaryEndpoint,
            accessKey:
              process.env.MINIO_SECONDARY_ACCESS_KEY || process.env.MINIO_ACCESS_KEY || 'minioadmin',
            secretKey:
              process.env.MINIO_SECONDARY_SECRET_KEY || process.env.MINIO_SECRET_KEY || 'minioadmin123',
            bucket: process.env.MINIO_SECONDARY_BUCKET || process.env.MINIO_BUCKET || 'presensi-audio',
            region: process.env.MINIO_REGION || 'us-east-1',
          }
        : null,
      timeoutMs: Number(process.env.MINIO_TIMEOUT_MS || 5000),
      healthProbeTimeoutMs: Number(process.env.MINIO_HEALTH_PROBE_TIMEOUT_MS || 700),
      healthProbeCacheMs: Number(process.env.MINIO_HEALTH_CACHE_MS || 2500),
    },
    audio: {
      maxSizeBytes: Number(process.env.MAX_AUDIO_SIZE_BYTES || 15 * 1024 * 1024),
      maxDurationSeconds: Number(process.env.MAX_AUDIO_DURATION_SECONDS || 180),
    },
    migrationsDir: process.env.MIGRATIONS_DIR || '../../db/migrations',
  };
}
