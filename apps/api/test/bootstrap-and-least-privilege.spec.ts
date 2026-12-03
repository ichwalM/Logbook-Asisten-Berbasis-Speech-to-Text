import fs from 'fs';
import path from 'path';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { TokenService } from '../src/auth/token.service';
import { bootstrapAdmin, BootstrapDbConnection } from '../src/cli/bootstrap-admin';
import { AppConfig, loadConfig } from '../src/common/config';
import { MinioStorageService } from '../src/storage/minio.service';

describe('Idempotent bootstrap-admin & staging demo-account isolation', () => {
  const config = loadConfig();
  const tokenService = new TokenService(config);

  function createFakeUsersDb() {
    const users: Array<{
      user_id: string;
      nim: string;
      email: string;
      full_name: string;
      password_hash: string;
      role: 'ASSISTANT' | 'ADMIN';
      status: 'ACTIVE' | 'DISABLED';
    }> = [];
    const audits: Array<{ event_type: string; metadata_json: string }> = [];

    const conn: BootstrapDbConnection = {
      query: jest.fn(async (sql: string, params: unknown[] = []): Promise<[never, unknown]> => {
        if (sql.includes('WHERE LOWER(email) = LOWER(?)')) {
          const email = String(params[0]).toLowerCase();
          return [users.filter((u) => u.email.toLowerCase() === email) as never, []];
        }
        if (sql.includes('WHERE nim = ?')) {
          const nim = String(params[0]);
          return [users.filter((u) => u.nim === nim) as never, []];
        }
        return [[] as never, []];
      }),
      execute: jest.fn(async (sql: string, params: unknown[] = []): Promise<[unknown, unknown]> => {
        if (sql.includes('INSERT INTO users')) {
          users.push({
            user_id: String(params[0]),
            nim: String(params[1]),
            email: String(params[2]),
            full_name: String(params[3]),
            password_hash: String(params[4]),
            role: 'ADMIN',
            status: 'ACTIVE',
          });
        } else if (sql.includes('UPDATE users SET')) {
          const userId = String(params[params.length - 1]);
          const found = users.find((u) => u.user_id === userId);
          if (found) {
            found.role = 'ADMIN';
            found.status = 'ACTIVE';
            if (sql.includes('password_hash = ?')) {
              found.password_hash = String(params[0]);
            }
          }
        } else if (sql.includes('INSERT INTO audit_logs')) {
          const match = sql.match(/'(BOOTSTRAP_ADMIN_[A-Z]+)'/);
          audits.push({
            event_type: match ? match[1] : 'UNKNOWN',
            metadata_json: String(params[2]),
          });
        }
        return [{ affectedRows: 1 }, []];
      }),
    };

    return { conn, users, audits };
  }

  it('creates an ADMIN account with bcrypt hash verified by AuthService TokenService and is idempotent on re-run', async () => {
    const { conn, users, audits } = createFakeUsersDb();
    const rawPassword = 'StagingSecurePassword!2026';

    const first = await bootstrapAdmin(conn, tokenService, {
      email: 'ops-admin@staging.example.edu',
      password: rawPassword,
      fullName: 'Staging Admin',
      nim: 'ADM0001',
    });

    expect(first.action).toBe('created');
    expect(first.role).toBe('ADMIN');
    expect(first.status).toBe('ACTIVE');
    expect(users).toHaveLength(1);
    expect(users[0].password_hash).not.toContain(rawPassword);
    expect(await tokenService.verifyPassword(rawPassword, users[0].password_hash)).toBe(true);
    expect(audits[0].metadata_json).not.toContain(rawPassword);

    // Re-running must be strictly idempotent (no duplicate, no error)
    const second = await bootstrapAdmin(conn, tokenService, {
      email: 'OPS-ADMIN@staging.example.edu',
      password: rawPassword,
      fullName: 'Staging Admin',
      nim: 'ADM0001',
    });

    expect(second.action).toBe('unchanged');
    expect(second.userId).toBe(first.userId);
    expect(users).toHaveLength(1);
  });

  it('repairs disabled/demoted bootstrap admin on re-run without duplicating', async () => {
    const { conn, users } = createFakeUsersDb();
    await bootstrapAdmin(conn, tokenService, {
      email: 'ops-admin@staging.example.edu',
      password: 'StagingSecurePassword!2026',
    });

    users[0].status = 'DISABLED';
    users[0].role = 'ASSISTANT';

    const repaired = await bootstrapAdmin(conn, tokenService, {
      email: 'ops-admin@staging.example.edu',
      password: 'StagingSecurePassword!2026',
    });

    expect(repaired.action).toBe('updated');
    expect(users).toHaveLength(1);
    expect(users[0].role).toBe('ADMIN');
    expect(users[0].status).toBe('ACTIVE');
  });

  it('rejects invalid email or short password without echoing the password', async () => {
    const { conn } = createFakeUsersDb();
    await expect(
      bootstrapAdmin(conn, tokenService, { email: 'not-an-email', password: 'ValidPassword123' }),
    ).rejects.toThrow(/BOOTSTRAP_ADMIN_EMAIL/);

    await expect(
      bootstrapAdmin(conn, tokenService, { email: 'ok@example.edu', password: 'short' }),
    ).rejects.toThrow(/BOOTSTRAP_ADMIN_PASSWORD/);
  });

  it('ensures db/migrations/001_init.sql contains zero demo user seed accounts', () => {
    const migrationPath = path.resolve(__dirname, '../../../db/migrations/001_init.sql');
    const sql = fs.readFileSync(migrationPath, 'utf8');
    expect(sql).not.toMatch(/INSERT\s+(IGNORE\s+)?INTO\s+users/i);
    expect(sql).not.toContain('Admin1234!');
    expect(sql).not.toContain('Asisten1234!');
    expect(sql).not.toContain('dinda@lab.example.edu');
  });
});

describe('MinioStorageService least-privilege bucket-scoped operations', () => {
  function makeBucketScopedConfig(): AppConfig {
    const base = loadConfig();
    return {
      ...base,
      minio: {
        timeoutMs: 2000,
        healthProbeTimeoutMs: 700,
        healthProbeCacheMs: 2500,
        primary: {
          nodeId: 'minio-1',
          endpoint: 'http://minio-1:9000',
          accessKey: 'presensi_audio_svc',
          secretKey: 'scoped_secret_key',
          bucket: 'presensi-audio',
          region: 'us-east-1',
        },
        secondary: {
          nodeId: 'minio-2',
          endpoint: 'http://minio-2:9000',
          accessKey: 'presensi_audio_svc',
          secretKey: 'scoped_secret_key',
          bucket: 'presensi-audio',
          region: 'us-east-1',
        },
      },
    };
  }

  it('uploads audio directly with PutObjectCommand and never invokes CreateBucket or ListBuckets', async () => {
    const storage = new MinioStorageService(makeBucketScopedConfig());
    const sentCommands: unknown[] = [];
    const internals = storage as unknown as {
      primary: { client: { send: jest.Mock } };
      secondary: { client: { send: jest.Mock } };
    };

    internals.primary.client.send = jest.fn(async (cmd: unknown) => {
      sentCommands.push(cmd);
      return { ETag: '"etag-1"' };
    });

    const result = await storage.uploadAudioWithFallback({
      objectKey: 'audio/2026-12-02/att-1/lb-1.m4a',
      body: Buffer.from('m4a-data'),
      contentType: 'audio/mp4',
      sha256: 'a'.repeat(64),
      attendanceId: 'att-1',
      logbookId: 'lb-1',
    });

    expect(result.storedNode).toBe('minio-1');
    expect(sentCommands).toHaveLength(1);
    expect(sentCommands[0]).toBeInstanceOf(PutObjectCommand);
    expect(sentCommands.some((c) => c instanceof CreateBucketCommand)).toBe(false);
    expect(sentCommands.some((c) => c instanceof ListBucketsCommand)).toBe(false);
  });

  it('passes health check with bucket-scoped HeadBucket and tolerates object-only 403 via HeadObject 404 probe', async () => {
    const storage = new MinioStorageService(makeBucketScopedConfig());
    const internals = storage as unknown as {
      primary: { probeClient: { send: jest.Mock } };
      secondary: { probeClient: { send: jest.Mock } };
    };

    // Primary allows HeadBucket
    internals.primary.probeClient.send = jest.fn(async (cmd: unknown) => {
      expect(cmd).toBeInstanceOf(HeadBucketCommand);
      return {};
    });

    // Secondary has ultra-strict object-only policy: HeadBucket -> 403, HeadObject -> 404 NotFound
    internals.secondary.probeClient.send = jest.fn(async (cmd: unknown) => {
      if (cmd instanceof HeadBucketCommand) {
        throw { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } };
      }
      if (cmd instanceof HeadObjectCommand) {
        throw { name: 'NotFound', $metadata: { httpStatusCode: 404 } };
      }
      throw new Error('Unexpected command');
    });

    const health = await storage.checkHealthSummary();
    expect(health).toEqual({ primary: 'ok', secondary: 'ok' });
  });
});
