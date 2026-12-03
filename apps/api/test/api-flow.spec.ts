import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AdminController } from '../src/admin/admin.controller';
import { AdminService } from '../src/admin/admin.service';
import { AttendanceController } from '../src/attendance/attendance.controller';
import { AttendanceService } from '../src/attendance/attendance.service';
import { AuthController } from '../src/auth/auth.controller';
import { JwtAuthGuard, RolesGuard } from '../src/auth/auth.guards';
import { AuthService } from '../src/auth/auth.service';
import { TokenService } from '../src/auth/token.service';
import { APP_CONFIG, loadConfig } from '../src/common/config';
import { GlobalExceptionFilter } from '../src/common/envelope';
import { DatabaseService } from '../src/db/database.service';
import { HealthController } from '../src/health/health.controller';
import { LogbooksController } from '../src/logbooks/logbooks.controller';
import { LogbooksService } from '../src/logbooks/logbooks.service';
import { MinioStorageService } from '../src/storage/minio.service';

describe('HTTP API Contract, Envelope, Health & RBAC Integration', () => {
  let app: INestApplication;
  const config = { ...loadConfig(), instanceId: 'api-test-1' };
  const tokenService = new TokenService(config);

  const dbMock = {
    healthCheck: jest.fn(async () => ({ ok: true, latency_ms: 2 })),
  };
  const minioMock = {
    checkHealthSummary: jest.fn(async () => ({ primary: 'ok', secondary: 'ok' })),
  };
  const authMock = {
    login: jest.fn(async () => ({
      access_token: 'mock-access',
      refresh_token: 'mock-refresh',
      token_type: 'Bearer',
      expires_in: 900,
      user: {
        user_id: '01938000-0000-7000-8000-000000000101',
        nim: '24061001',
        email: 'dinda@lab.example.edu',
        full_name: 'Dinda Pratiwi',
        role: 'ASSISTANT',
        status: 'ACTIVE',
        created_at: '2026-12-01T00:00:00.000Z',
      },
    })),
    refresh: jest.fn(),
    logout: jest.fn(async () => ({ revoked: true })),
    getMe: jest.fn(),
  };
  const attendanceMock = {
    getCurrentAttendance: jest.fn(async () => ({
      state: 'NO_ACTIVE_ATTENDANCE',
      attendance: null,
      logbook: null,
      last_completed_attendance: null,
    })),
    getHistory: jest.fn(),
    checkIn: jest.fn(async () => ({
      statusCode: 201,
      data: {
        attendance_id: '01938000-0000-7000-8000-000000009001',
        user_id: '01938000-0000-7000-8000-000000000101',
        lab_id: '01938000-0000-7000-8000-000000001001',
        lab_code: 'LAB-JAR',
        lab_name: 'Lab Jaringan',
        business_date: '2026-12-02',
        checked_in_at: '2026-12-02T01:00:00.000Z',
        checkout_scanned_at: null,
        checked_out_at: null,
        completed_at: null,
        status: 'CHECKED_IN',
        version: 1,
      },
    })),
    checkOut: jest.fn(),
  };
  const logbooksMock = {
    uploadAudio: jest.fn(async () => ({
      statusCode: 202,
      data: {
        logbook_id: '01938000-0000-7000-8000-000000009101',
        job_id: '01938000-0000-7000-8000-000000009201',
        status: 'PROCESSING',
        audio_content_type: 'audio/mp4',
        audio_size_bytes: 16,
        audio_sha256: 'a'.repeat(64),
        stored_node: 'minio-1',
      },
    })),
    getLogbook: jest.fn(),
    retryAiProcessing: jest.fn(async () => ({
      statusCode: 202,
      data: {
        logbook_id: '01938000-0000-7000-8000-000000009101',
        attendance_id: '01938000-0000-7000-8000-000000009001',
        status: 'PROCESSING',
        has_audio: true,
        audio_content_type: 'audio/mp4',
        audio_size_bytes: 16,
        audio_sha256: 'a'.repeat(64),
        audio_primary_node: 'minio-1',
        replicated_to_secondary: true,
        raw_transcript: null,
        ai_formatted_text: null,
        final_text: null,
        source: 'AI_REVIEWED',
        stt_provider: null,
        formatter_provider: null,
        confirmed_at: null,
        version: 3,
        job: {
          job_id: '01938000-0000-7000-8000-000000009202',
          status: 'QUEUED',
          attempts: 0,
          max_attempts: 4,
          provider_used: null,
          formatter_provider_used: null,
          error_code: null,
          error_message: null,
        },
      },
    })),
    submitManualFallback: jest.fn(async () => ({
      statusCode: 200,
      data: {
        logbook_id: '01938000-0000-7000-8000-000000009101',
        attendance_id: '01938000-0000-7000-8000-000000009001',
        status: 'MANUAL_REVIEW',
        has_audio: false,
        audio_content_type: null,
        audio_size_bytes: null,
        audio_sha256: null,
        audio_primary_node: null,
        replicated_to_secondary: false,
        raw_transcript: null,
        ai_formatted_text: null,
        final_text: 'Manual logbook text',
        source: 'MANUAL_FALLBACK',
        stt_provider: null,
        formatter_provider: null,
        confirmed_at: null,
        version: 2,
        job: null,
      },
    })),
    confirmLogbook: jest.fn(),
    getPrivateAudio: jest.fn(async () => ({
      buffer: Buffer.from('binary-m4a-data'),
      contentType: 'audio/mp4',
      contentLength: 15,
      sourceNode: 'minio-1',
      sha256: 'c'.repeat(64),
      filename: 'lb-1.m4a',
    })),
  };
  const adminMock = {
    getSummary: jest.fn(async () => ({
      date: '2026-12-02',
      stats: {
        total_sessions: 2,
        active_count: 1,
        pending_logbook_count: 0,
        completed_count: 1,
        total_labs: 3,
        active_assistants: 4,
      },
      lab_activity: [],
      pending_queue: [],
      recent_sessions: [],
      system_status: {
        instance_id: 'api-test-1',
        db_status: 'ok',
        minio_primary: 'ok',
        minio_secondary: 'ok',
        queued_stt_jobs: 0,
        queued_replication_jobs: 0,
      },
    })),
    rotateLabQr: jest.fn(async () => ({
      lab_id: '01938000-0000-7000-8000-000000001001',
      lab_code: 'LAB-JAR',
      name: 'Lab Jaringan',
      room: 'Ruang A.02',
      status: 'ACTIVE',
      qr_version: 2,
      qr_payload: 'LABQR:v1:rotated-token',
      qr_rotated_at: '2026-12-02T02:00:00.000Z',
    })),
  };

  const assistantToken = tokenService.signAccessToken({
    sub: '01938000-0000-7000-8000-000000000101',
    nim: '24061001',
    email: 'dinda@lab.example.edu',
    role: 'ASSISTANT',
    full_name: 'Dinda Pratiwi',
  });

  const adminToken = tokenService.signAccessToken({
    sub: '01938000-0000-7000-8000-000000000001',
    nim: 'ADM0001',
    email: 'admin@lab.example.edu',
    role: 'ADMIN',
    full_name: 'Administrator Lab',
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        HealthController,
        AuthController,
        AttendanceController,
        LogbooksController,
        AdminController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: TokenService, useValue: tokenService },
        { provide: DatabaseService, useValue: dbMock },
        { provide: MinioStorageService, useValue: minioMock },
        { provide: AuthService, useValue: authMock },
        { provide: AttendanceService, useValue: attendanceMock },
        { provide: LogbooksService, useValue: logbooksMock },
        { provide: AdminService, useValue: adminMock },
        JwtAuthGuard,
        RolesGuard,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter(config.instanceId));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves /health and /api/v1/health with instance_id and returns 503 when DB is unreachable', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.instance_id).toBe('api-test-1');
    expect(res.body.data.db).toBe('ok');
    expect(res.body.meta.server_time).toBeDefined();
    expect(res.headers['x-instance-id']).toBe('api-test-1');

    dbMock.healthCheck.mockResolvedValueOnce({ ok: false, latency_ms: 5 });
    const down = await request(app.getHttpServer()).get('/health').expect(503);
    expect(down.body.success).toBe(false);
    expect(down.body.error.code).toBe('DB_UNAVAILABLE');
    expect(down.body.error.retryable).toBe(true);
  });

  it('enforces JWT authentication and ADMIN RBAC on /api/v1/admin/*', async () => {
    // Missing token -> 401 AUTH_INVALID
    const unauth = await request(app.getHttpServer()).get('/api/v1/attendance/current').expect(401);
    expect(unauth.body.error.code).toBe('AUTH_INVALID');

    // Assistant accessing admin summary -> 403 FORBIDDEN
    const forbidden = await request(app.getHttpServer())
      .get('/api/v1/admin/summary')
      .set('Authorization', `Bearer ${assistantToken}`)
      .expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');

    // Admin accessing summary & QR rotation -> 200
    const summary = await request(app.getHttpServer())
      .get('/api/v1/admin/summary')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(summary.body.data.stats.total_labs).toBe(3);

    const rot = await request(app.getHttpServer())
      .post('/api/v1/admin/laboratories/01938000-0000-7000-8000-000000001001/rotate-qr')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(rot.body.data.qr_version).toBe(2);
  });

  it('supports multipart M4A audio upload (202), manual fallback (LogbookDetail), and private audio stream', async () => {
    const upload = await request(app.getHttpServer())
      .post('/api/v1/logbooks/01938000-0000-7000-8000-000000009101/audio')
      .set('Authorization', `Bearer ${assistantToken}`)
      .set('Idempotency-Key', '01938a7c-3333-7000-8000-000000000003')
      .field('duration_seconds', '12')
      .attach('file', Buffer.from('00000018ftypM4A '), 'logbook_test.m4a')
      .expect(202);

    expect(upload.body.success).toBe(true);
    expect(upload.body.data.status).toBe('PROCESSING');
    expect(upload.body.data.stored_node).toBe('minio-1');

    const fallback = await request(app.getHttpServer())
      .post('/api/v1/logbooks/01938000-0000-7000-8000-000000009101/manual-fallback')
      .set('Authorization', `Bearer ${assistantToken}`)
      .set('Idempotency-Key', '01938a7c-4444-7000-8000-000000000004')
      .send({ final_text: 'Manual logbook text' })
      .expect(200);

    expect(fallback.body.data.attendance_id).toBeDefined();
    expect(fallback.body.data.source).toBe('MANUAL_FALLBACK');

    const retry = await request(app.getHttpServer())
      .post('/api/v1/logbooks/01938000-0000-7000-8000-000000009101/retry')
      .set('Authorization', `Bearer ${assistantToken}`)
      .set('Idempotency-Key', '01938a7c-5555-7000-8000-000000000005')
      .expect(202);

    expect(retry.body.success).toBe(true);
    expect(retry.body.data.status).toBe('PROCESSING');
    expect(retry.body.data.source).toBe('AI_REVIEWED');
    expect(retry.body.data.job.status).toBe('QUEUED');

    const stream = await request(app.getHttpServer())
      .get('/api/v1/admin/logbooks/01938000-0000-7000-8000-000000009101/audio')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(stream.headers['x-audio-sha256']).toBe('c'.repeat(64));
    expect(stream.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.from(stream.body).toString()).toBe('binary-m4a-data');
  });
});
