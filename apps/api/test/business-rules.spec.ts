import { HttpStatus } from '@nestjs/common';
import { AttendanceService } from '../src/attendance/attendance.service';
import { AuditService } from '../src/common/audit.service';
import { loadConfig } from '../src/common/config';
import { IdempotencyService } from '../src/common/idempotency.service';
import { DatabaseService } from '../src/db/database.service';
import { LogbooksService } from '../src/logbooks/logbooks.service';
import { MinioStorageService } from '../src/storage/minio.service';

describe('AttendanceService & LogbooksService business rule invariants', () => {
  const config = { ...loadConfig(), instanceId: 'api-rule-test' };

  it('blocks check-in when assistant already has an active session (409 ACTIVE_ATTENDANCE_EXISTS)', async () => {
    const fakeConn = {} as never;
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM idempotency_keys')) return [];
        if (sql.includes('FROM lab_qr_codes')) {
          return [
            {
              qr_id: 'qr-1',
              lab_id: 'lab-1',
              lab_code: 'LAB-JAR',
              lab_name: 'Lab Jaringan',
              lab_status: 'ACTIVE',
              qr_version: 1,
              is_active: 1,
            },
          ];
        }
        if (sql.includes('FROM attendance_sessions')) {
          return [{ attendance_id: 'att-existing', status: 'CHECKED_IN' }];
        }
        return [];
      }),
      execute: jest.fn(async () => ({ affectedRows: 1 })),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const svc = new AttendanceService(
      db,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    await expect(
      svc.checkIn({
        userId: 'user-1',
        userRole: 'ASSISTANT',
        idempotencyKey: '01938a7c-aaaa-7000-8000-000000000001',
        requestId: 'req-1',
        body: { qr_payload: 'LABQR:v1:jar' },
      }),
    ).rejects.toMatchObject({
      code: 'ACTIVE_ATTENDANCE_EXISTS',
    });
  });

  it('rejects check-out with a different laboratory QR (422 LAB_MISMATCH)', async () => {
    const fakeConn = {} as never;
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM idempotency_keys')) return [];
        if (sql.includes('FROM attendance_sessions')) {
          return [
            {
              attendance_id: 'att-1',
              user_id: 'user-1',
              lab_id: 'lab-1',
              lab_code: 'LAB-JAR',
              lab_name: 'Lab Jaringan',
              business_date: '2026-12-02',
              checked_in_at: '2026-12-02 01:00:00.000',
              checkout_scanned_at: null,
              checked_out_at: null,
              completed_at: null,
              status: 'CHECKED_IN',
              version: 1,
            },
          ];
        }
        if (sql.includes('FROM lab_qr_codes')) {
          return [
            {
              qr_id: 'qr-2',
              lab_id: 'lab-2',
              lab_code: 'LAB-PRO',
              lab_name: 'Lab Pemrograman',
              lab_status: 'ACTIVE',
              qr_version: 1,
              is_active: 1,
            },
          ];
        }
        return [];
      }),
      execute: jest.fn(async () => ({ affectedRows: 1 })),
      withTransaction: jest.fn(async <T>(fn: (c: never) => Promise<T>) => fn(fakeConn)),
    } as unknown as DatabaseService;

    const svc = new AttendanceService(
      db,
      new IdempotencyService(db),
      new AuditService(db),
      config,
    );

    await expect(
      svc.checkOut({
        userId: 'user-1',
        userRole: 'ASSISTANT',
        attendanceId: 'att-1',
        idempotencyKey: '01938a7c-bbbb-7000-8000-000000000002',
        requestId: 'req-2',
        body: { qr_payload: 'LABQR:v1:pro' },
      }),
    ).rejects.toMatchObject({
      code: 'LAB_MISMATCH',
    });
  });

  it('confirms logbook keeping checked_out_at separate from completed_at without overwriting raw/AI text', async () => {
    const fakeConn = {} as never;
    const executedSql: string[] = [];
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM idempotency_keys')) return [];
        if (sql.includes('FROM logbooks')) {
          return [
            {
              logbook_id: 'lb-1',
              attendance_id: 'att-1',
              owner_user_id: 'user-1',
              business_date: '2026-12-02',
              attendance_status: 'PENDING_LOGBOOK',
              checkout_scanned_at: '2026-12-02 03:00:00.000',
              status: 'READY_REVIEW',
              raw_transcript: 'transkrip asli tidak boleh ditimpa',
              ai_formatted_text: '- Draf AI asli',
              final_text: null,
              source: 'AI_REVIEWED',
              version: 2,
            },
          ];
        }
        return [];
      }),
      execute: jest.fn(async (sql: string) => {
        executedSql.push(sql);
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

    const res = await svc.confirmLogbook({
      logbookId: 'lb-1',
      actorId: 'user-1',
      actorRole: 'ASSISTANT',
      idempotencyKey: '01938a7c-cccc-7000-8000-000000000003',
      requestId: 'req-3',
      body: {
        final_text: '- Logbook hasil suntingan asisten',
        acknowledged: true,
      },
    });

    expect(res.statusCode).toBe(HttpStatus.OK);
    expect(res.data.attendance_status).toBe('COMPLETED');
    expect(res.data.logbook_status).toBe('CONFIRMED');
    expect(res.data.checked_out_at).toBe('2026-12-02T03:00:00.000Z');
    expect(res.data.completed_at).not.toBe(res.data.checked_out_at);

    const logbookUpdate = executedSql.find((s) => s.includes('UPDATE logbooks')) || '';
    expect(logbookUpdate).not.toContain('raw_transcript');
    expect(logbookUpdate).not.toContain('ai_formatted_text');
  });
});
