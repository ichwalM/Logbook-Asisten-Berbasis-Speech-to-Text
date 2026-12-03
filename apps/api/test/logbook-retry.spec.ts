import { HttpStatus } from '@nestjs/common';
import { AuditService } from '../src/common/audit.service';
import { loadConfig } from '../src/common/config';
import { IdempotencyService } from '../src/common/idempotency.service';
import { DatabaseService } from '../src/db/database.service';
import { LogbooksService } from '../src/logbooks/logbooks.service';
import { MinioStorageService } from '../src/storage/minio.service';

describe('LogbooksService AI retry & MANUAL_REVIEW audio re-upload', () => {
  const config = { ...loadConfig(), instanceId: 'api-retry-test' };

  function makeLogbookRow(overrides: Record<string, unknown> = {}) {
    return {
      logbook_id: '01938000-0000-7000-8000-000000009101',
      attendance_id: '01938000-0000-7000-8000-000000009001',
      owner_user_id: 'user-1',
      business_date: '2026-12-03',
      attendance_status: 'PENDING_LOGBOOK',
      checkout_scanned_at: '2026-12-03 03:00:00.000',
      status: 'MANUAL_REVIEW',
      audio_bucket: 'presensi-audio',
      audio_object_key: 'audio/2026-12-03/att-1/lb-1.m4a',
      audio_content_type: 'audio/mp4',
      audio_size_bytes: 14421,
      audio_duration_seconds: 10,
      audio_sha256: 'a'.repeat(64),
      audio_primary_node: 'minio-1',
      replicated_to_secondary: 1,
      replicated_at: '2026-12-03 03:01:00.000',
      raw_transcript: null,
      ai_formatted_text: null,
      final_text: null,
      source: 'MANUAL_FALLBACK',
      stt_provider: null,
      formatter_provider: null,
      confirmed_at: null,
      version: 2,
      ...overrides,
    };
  }

  it('retries AI from MANUAL_REVIEW -> 202 PROCESSING, resets source to AI_REVIEWED, and inserts fresh QUEUED stt_jobs', async () => {
    const fakeConn = {} as never;
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const lbRow = makeLogbookRow();

    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM idempotency_keys')) return [];
        if (sql.includes('FROM logbooks')) return [lbRow];
        if (sql.includes('FROM stt_jobs')) return [];
        return [];
      }),
      execute: jest.fn(async (sql: string, params: unknown[]) => {
        executed.push({ sql, params });
        return { affectedRows: 1 };
      }),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const svc = new LogbooksService(
      db,
      {} as MinioStorageService,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    const res = await svc.retryAiProcessing({
      logbookId: lbRow.logbook_id,
      actorId: 'user-1',
      actorRole: 'ASSISTANT',
      idempotencyKey: '01938a7c-9999-7000-8000-000000000001',
      requestId: 'req-retry-1',
    });

    expect(res.statusCode).toBe(HttpStatus.ACCEPTED);
    expect(res.data.status).toBe('PROCESSING');
    expect(res.data.source).toBe('AI_REVIEWED');
    expect(res.data.has_audio).toBe(true);
    expect(res.data.version).toBe(3);
    expect(res.data.job?.status).toBe('QUEUED');
    expect(res.data.job?.attempts).toBe(0);

    const lbUpdate = executed.find((e) => e.sql.includes('UPDATE logbooks'));
    expect(lbUpdate?.sql).toContain("status = 'PROCESSING'");
    expect(lbUpdate?.sql).toContain("source = 'AI_REVIEWED'");

    const jobInsert = executed.find((e) => e.sql.includes('INSERT INTO stt_jobs'));
    expect(jobInsert).toBeDefined();
    expect(String(jobInsert?.params[3])).toContain(`stt:${lbRow.logbook_id}:retry:`);

    const auditInsert = executed.find((e) => e.sql.includes('INSERT INTO audit_logs'));
    expect(auditInsert?.params).toContain('LOGBOOK_AI_RETRY_REQUESTED');
  });

  it('returns 202 idempotently without creating duplicate stt_jobs when already PROCESSING with active job', async () => {
    const fakeConn = {} as never;
    const executed: string[] = [];
    const lbRow = makeLogbookRow({ status: 'PROCESSING', source: 'AI_REVIEWED' });

    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM logbooks')) return [lbRow];
        if (sql.includes('FROM stt_jobs')) {
          return [
            {
              job_id: 'job-existing-1',
              logbook_id: lbRow.logbook_id,
              attendance_id: lbRow.attendance_id,
              status: 'LEASED',
              attempts: 1,
              max_attempts: 4,
              provider_used: null,
              formatter_provider_used: null,
              error_code: null,
              error_message: null,
            },
          ];
        }
        return [];
      }),
      execute: jest.fn(async (sql: string) => {
        executed.push(sql);
        return { affectedRows: 1 };
      }),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const svc = new LogbooksService(
      db,
      {} as MinioStorageService,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    // Also verifies optional Idempotency-Key (omitted) works cleanly
    const res = await svc.retryAiProcessing({
      logbookId: lbRow.logbook_id,
      actorId: 'user-1',
      actorRole: 'ASSISTANT',
      requestId: 'req-retry-dup',
    });

    expect(res.statusCode).toBe(HttpStatus.ACCEPTED);
    expect(res.data.status).toBe('PROCESSING');
    expect(res.data.job?.job_id).toBe('job-existing-1');
    expect(executed.some((s) => s.includes('INSERT INTO stt_jobs'))).toBe(false);
    expect(executed.some((s) => s.includes('UPDATE logbooks'))).toBe(false);
  });

  it('rejects retry with 422 AUDIO_MISSING when audio_object_key is null', async () => {
    const fakeConn = {} as never;
    const lbRow = makeLogbookRow({ audio_object_key: null, audio_sha256: null });

    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM logbooks')) return [lbRow];
        return [];
      }),
      execute: jest.fn(async () => ({ affectedRows: 1 })),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const svc = new LogbooksService(
      db,
      {} as MinioStorageService,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    await expect(
      svc.retryAiProcessing({
        logbookId: lbRow.logbook_id,
        actorId: 'user-1',
        actorRole: 'ASSISTANT',
        requestId: 'req-no-audio',
      }),
    ).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY, code: 'AUDIO_MISSING' });
  });

  it('rejects retry with 409 LOGBOOK_ALREADY_CONFIRMED when logbook is CONFIRMED', async () => {
    const fakeConn = {} as never;
    const lbRow = makeLogbookRow({ status: 'CONFIRMED', attendance_status: 'COMPLETED' });

    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM logbooks')) return [lbRow];
        return [];
      }),
      execute: jest.fn(async () => ({ affectedRows: 1 })),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const svc = new LogbooksService(
      db,
      {} as MinioStorageService,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    await expect(
      svc.retryAiProcessing({
        logbookId: lbRow.logbook_id,
        actorId: 'user-1',
        actorRole: 'ASSISTANT',
        requestId: 'req-confirmed',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      code: 'LOGBOOK_ALREADY_CONFIRMED',
    });
  });

  it('allows re-uploading fresh M4A audio from MANUAL_REVIEW and resets status/source + enqueues stt & replication jobs', async () => {
    const fakeConn = {} as never;
    const executed: string[] = [];
    const lbRow = makeLogbookRow({ status: 'MANUAL_REVIEW', source: 'MANUAL_FALLBACK' });

    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM idempotency_keys')) return [];
        if (sql.includes('FROM logbooks')) return [lbRow];
        if (sql.includes('FROM stt_jobs')) return [];
        return [];
      }),
      execute: jest.fn(async (sql: string) => {
        executed.push(sql);
        return { affectedRows: 1 };
      }),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const minio = {
      uploadAudioWithFallback: jest.fn(async () => ({
        storedNode: 'minio-1' as const,
        targetNode: 'minio-2' as const,
        bucket: 'presensi-audio',
        objectKey: `audio/2026-12-03/${lbRow.attendance_id}/${lbRow.logbook_id}.m4a`,
        etag: 'etag-reupload',
        usedFallback: false,
      })),
    } as unknown as MinioStorageService;

    const svc = new LogbooksService(
      db,
      minio,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    const res = await svc.uploadAudio({
      logbookId: lbRow.logbook_id,
      actorId: 'user-1',
      actorRole: 'ASSISTANT',
      idempotencyKey: '01938a7c-8888-7000-8000-000000000002',
      requestId: 'req-reupload-1',
      durationSeconds: '15',
      file: {
        buffer: Buffer.from('00000018ftypM4A new-audio-bytes'),
        mimetype: 'application/octet-stream',
        originalname: 'reupload.m4a',
      } as Express.Multer.File,
    });

    expect(res.statusCode).toBe(HttpStatus.ACCEPTED);
    expect(res.data.status).toBe('PROCESSING');
    expect(res.data.stored_node).toBe('minio-1');

    const lbUpdate = executed.find((s) => s.includes('UPDATE logbooks')) || '';
    expect(lbUpdate).toContain("status = 'PROCESSING'");
    expect(lbUpdate).toContain("source = 'AI_REVIEWED'");
    expect(executed.some((s) => s.includes('INSERT INTO stt_jobs'))).toBe(true);
    expect(executed.some((s) => s.includes('INSERT INTO audio_replication_jobs'))).toBe(true);
  });
});
