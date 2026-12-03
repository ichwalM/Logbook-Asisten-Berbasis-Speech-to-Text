import { HttpStatus } from '@nestjs/common';
import { AppConfig, loadConfig } from '../src/common/config';
import { AppError } from '../src/common/envelope';
import { IdempotencyService } from '../src/common/idempotency.service';
import { DatabaseService } from '../src/db/database.service';
import { MinioStorageService } from '../src/storage/minio.service';

describe('IdempotencyService (MySQL-backed cross-instance replay)', () => {
  function createInMemoryDbMock() {
    const store = new Map<string, Record<string, unknown>>();
    const fakeConn = {} as never;

    const db = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes('FROM idempotency_keys')) {
          const row = store.get(String(params[0]));
          return row ? [row] : [];
        }
        return [];
      }),
      execute: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes('INSERT INTO idempotency_keys')) {
          const key = String(params[0]);
          if (store.has(key)) {
            const dup = new Error('Duplicate entry') as Error & { code?: string };
            dup.code = 'ER_DUP_ENTRY';
            throw dup;
          }
          store.set(key, {
            operation_key: params[0],
            request_fingerprint: params[4],
            target_entity_type: params[5],
            target_id: params[6],
            http_status: params[7],
            response_body: params[8],
          });
        }
        return { affectedRows: 1 };
      }),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    };

    return { db: db as unknown as DatabaseService, store };
  }

  it('rejects missing Idempotency-Key when requireKey is true', async () => {
    const { db } = createInMemoryDbMock();
    const svc = new IdempotencyService(db);

    await expect(
      svc.execute({
        actorId: 'u1',
        operation: 'ATTENDANCE_CHECK_IN',
        idempotencyKey: undefined,
        payloadForFingerprint: { qr_payload: 'LABQR:v1:abc' },
        requireKey: true,
        run: async () => ({ data: { ok: true } }),
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });

  it('replays identical response across separate backend instances without duplicating mutation', async () => {
    const { db } = createInMemoryDbMock();
    const backend1 = new IdempotencyService(db);
    const backend2 = new IdempotencyService(db);

    let sideEffects = 0;
    const key = '01938a7c-1111-7000-8000-000000000001';

    const first = await backend1.execute({
      actorId: 'u1',
      operation: 'ATTENDANCE_CHECK_IN',
      idempotencyKey: key,
      payloadForFingerprint: { qr_payload: 'LABQR:v1:lab-jar' },
      defaultStatus: HttpStatus.CREATED,
      requireKey: true,
      run: async () => {
        sideEffects += 1;
        return { statusCode: HttpStatus.CREATED, data: { attendance_id: 'att-1' }, targetId: 'att-1' };
      },
    });

    const second = await backend2.execute({
      actorId: 'u1',
      operation: 'ATTENDANCE_CHECK_IN',
      idempotencyKey: key,
      payloadForFingerprint: { qr_payload: 'LABQR:v1:lab-jar' },
      defaultStatus: HttpStatus.CREATED,
      requireKey: true,
      run: async () => {
        sideEffects += 1;
        return { statusCode: HttpStatus.CREATED, data: { attendance_id: 'att-2' }, targetId: 'att-2' };
      },
    });

    expect(sideEffects).toBe(1);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.statusCode).toBe(HttpStatus.CREATED);
    expect(second.data).toEqual(first.data);
  });

  it('returns 409 IDEMPOTENCY_KEY_REUSED when same key is sent with a different payload', async () => {
    const { db } = createInMemoryDbMock();
    const svc = new IdempotencyService(db);
    const key = '01938a7c-2222-7000-8000-000000000002';

    await svc.execute({
      actorId: 'u1',
      operation: 'ATTENDANCE_CHECK_IN',
      idempotencyKey: key,
      payloadForFingerprint: { qr_payload: 'LABQR:v1:lab-a' },
      requireKey: true,
      run: async () => ({ data: { id: 'a' } }),
    });

    await expect(
      svc.execute({
        actorId: 'u1',
        operation: 'ATTENDANCE_CHECK_IN',
        idempotencyKey: key,
        payloadForFingerprint: { qr_payload: 'LABQR:v1:lab-b' },
        requireKey: true,
        run: async () => ({ data: { id: 'b' } }),
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });
});

describe('MinioStorageService (Primary + automatic Secondary fallback)', () => {
  function makeConfig(): AppConfig {
    const base = loadConfig();
    return {
      ...base,
      minio: {
        timeoutMs: 2000,
        healthProbeTimeoutMs: 200,
        healthProbeCacheMs: 2500,
        primary: {
          nodeId: 'minio-1',
          endpoint: 'http://minio-1:9000',
          accessKey: 'minioadmin',
          secretKey: 'minioadmin123',
          bucket: 'presensi-audio',
          region: 'us-east-1',
        },
        secondary: {
          nodeId: 'minio-2',
          endpoint: 'http://minio-2:9000',
          accessKey: 'minioadmin',
          secretKey: 'minioadmin123',
          bucket: 'presensi-audio',
          region: 'us-east-1',
        },
      },
    };
  }

  it('falls back to minio-2 automatically when minio-1 is unreachable', async () => {
    const storage = new MinioStorageService(makeConfig());
    const internals = storage as unknown as {
      primary: { client: { send: jest.Mock } };
      secondary: { client: { send: jest.Mock } };
    };

    internals.primary.client.send = jest.fn().mockRejectedValue(new Error('ECONNREFUSED minio-1'));
    internals.secondary.client.send = jest.fn().mockResolvedValue({ ETag: '"abc123"' });

    const res = await storage.uploadAudioWithFallback({
      objectKey: 'audio/2026-12-02/att-1/lb-1.m4a',
      body: Buffer.from('fake-m4a-bytes'),
      contentType: 'audio/mp4',
      sha256: 'a'.repeat(64),
      attendanceId: 'att-1',
      logbookId: 'lb-1',
    });

    expect(res.usedFallback).toBe(true);
    expect(res.storedNode).toBe('minio-2');
    expect(res.targetNode).toBe('minio-1');
    expect(res.bucket).toBe('presensi-audio');
  });

  it('throws 503 STORAGE_UNAVAILABLE when both minio-1 and minio-2 fail', async () => {
    const storage = new MinioStorageService(makeConfig());
    const internals = storage as unknown as {
      primary: { client: { send: jest.Mock } };
      secondary: { client: { send: jest.Mock } };
    };

    internals.primary.client.send = jest.fn().mockRejectedValue(new Error('down 1'));
    internals.secondary.client.send = jest.fn().mockRejectedValue(new Error('down 2'));

    await expect(
      storage.uploadAudioWithFallback({
        objectKey: 'audio/2026-12-02/att-1/lb-1.m4a',
        body: Buffer.from('fake'),
        contentType: 'audio/mp4',
        sha256: 'b'.repeat(64),
        attendanceId: 'att-1',
        logbookId: 'lb-1',
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('downloads from alternate MinIO node when preferred node fails', async () => {
    const storage = new MinioStorageService(makeConfig());
    const internals = storage as unknown as {
      primary: { client: { send: jest.Mock } };
      secondary: { client: { send: jest.Mock } };
    };

    internals.primary.client.send = jest.fn().mockRejectedValue(new Error('minio-1 down'));
    internals.secondary.client.send = jest.fn().mockResolvedValue({
      Body: Uint8Array.from(Buffer.from('audio-content')),
      ContentType: 'audio/mp4',
      ContentLength: 13,
    });

    const dl = await storage.downloadAudioWithFallback('audio/2026-12-02/att-1/lb-1.m4a', 'minio-1');
    expect(dl.sourceNode).toBe('minio-2');
    expect(dl.buffer.toString()).toBe('audio-content');
  });

  it('aborts hanging MinIO health probes quickly within healthProbeTimeoutMs so /health stays well below Caddy timeout', async () => {
    const storage = new MinioStorageService(makeConfig());
    const internals = storage as unknown as {
      primary: { probeClient: { send: jest.Mock } };
      secondary: { probeClient: { send: jest.Mock } };
    };

    let primaryAborted = false;
    internals.primary.probeClient.send = jest.fn(
      (_cmd: unknown, opts?: { abortSignal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts?.abortSignal?.addEventListener('abort', () => {
            primaryAborted = true;
            reject(new Error('Aborted'));
          });
        }),
    );
    internals.secondary.probeClient.send = jest.fn().mockResolvedValue({});

    const started = Date.now();
    const summary = await storage.checkHealthSummary();
    const elapsedMs = Date.now() - started;

    expect(primaryAborted).toBe(true);
    expect(summary).toEqual({ primary: 'error', secondary: 'ok' });
    expect(elapsedMs).toBeLessThan(800);
  });

  it('coalesces concurrent health probes and caches result within TTL to prevent libuv threadpool exhaustion', async () => {
    const storage = new MinioStorageService(makeConfig());
    const internals = storage as unknown as {
      primary: { probeClient: { send: jest.Mock } };
      secondary: { probeClient: { send: jest.Mock } };
    };

    internals.primary.probeClient.send = jest.fn(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({}), 40);
        }),
    );
    internals.secondary.probeClient.send = jest.fn().mockResolvedValue({});

    // 5 concurrent health checks coalesce to 1 probe per node
    const concurrent = await Promise.all([
      storage.checkHealthSummary(),
      storage.checkHealthSummary(),
      storage.checkHealthSummary(),
      storage.checkHealthSummary(),
      storage.checkHealthSummary(),
    ]);
    for (const s of concurrent) {
      expect(s).toEqual({ primary: 'ok', secondary: 'ok' });
    }
    expect(internals.primary.probeClient.send).toHaveBeenCalledTimes(1);
    expect(internals.secondary.probeClient.send).toHaveBeenCalledTimes(1);

    // Subsequent call within 2500ms cache TTL hits cache without calling S3 again
    const cached = await storage.checkHealthSummary();
    expect(cached).toEqual({ primary: 'ok', secondary: 'ok' });
    expect(internals.primary.probeClient.send).toHaveBeenCalledTimes(1);
  });
});
