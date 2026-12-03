import { HttpStatus, Injectable } from '@nestjs/common';
import { RowDataPacket } from 'mysql2/promise';
import { AuditService } from '../common/audit.service';
import { AppConfig } from '../common/config';
import { AppError } from '../common/envelope';
import { IdempotencyService } from '../common/idempotency.service';
import {
  AttendanceRecordDto,
  AttendanceRow,
  buildPagination,
  LogbookDetailDto,
  LogbookRow,
  mapAttendanceRecord,
  mapLogbookDetail,
  PaginationMetaDto,
  SttJobRow,
} from '../common/mappers';
import { generateUuidV7, getWitaBusinessDate, toMysqlDatetime } from '../common/uuid';
import { DatabaseService } from '../db/database.service';

interface QrLookupRow extends RowDataPacket {
  qr_id: string;
  lab_id: string;
  lab_code: string;
  lab_name: string;
  lab_status: 'ACTIVE' | 'DISABLED';
  qr_version: number;
  is_active: number;
}

interface CountRow extends RowDataPacket {
  total: number;
}

export interface CurrentAttendanceResponseDto {
  state: 'NO_ACTIVE_ATTENDANCE' | 'CHECKED_IN' | 'PENDING_LOGBOOK';
  attendance: AttendanceRecordDto | null;
  logbook: LogbookDetailDto | null;
  last_completed_attendance: AttendanceRecordDto | null;
}

export interface CheckOutResultDto {
  attendance_id: string;
  logbook_id: string;
  status: 'PENDING_LOGBOOK';
  checkout_scanned_at: string;
  logbook_status: 'DRAFT';
}

@Injectable()
export class AttendanceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  async getCurrentAttendance(userId: string): Promise<CurrentAttendanceResponseDto> {
    const activeRows = await this.db.query<AttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version
       FROM attendance_sessions a
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE a.user_id = ? AND a.status IN ('CHECKED_IN', 'PENDING_LOGBOOK')
       ORDER BY a.checked_in_at DESC
       LIMIT 1`,
      [userId],
    );

    const lastCompletedRows = await this.db.query<AttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version
       FROM attendance_sessions a
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE a.user_id = ? AND a.status = 'COMPLETED'
       ORDER BY a.completed_at DESC
       LIMIT 1`,
      [userId],
    );

    const lastCompleted =
      lastCompletedRows.length > 0 ? mapAttendanceRecord(lastCompletedRows[0]) : null;

    if (activeRows.length === 0) {
      return {
        state: 'NO_ACTIVE_ATTENDANCE',
        attendance: null,
        logbook: null,
        last_completed_attendance: lastCompleted,
      };
    }

    const active = activeRows[0];
    let logbookDto: LogbookDetailDto | null = null;

    if (active.status === 'PENDING_LOGBOOK') {
      const lbRows = await this.db.query<LogbookRow[]>(
        `SELECT * FROM logbooks WHERE attendance_id = ? LIMIT 1`,
        [active.attendance_id],
      );
      if (lbRows.length > 0) {
        const jobRows = await this.db.query<SttJobRow[]>(
          `SELECT job_id, logbook_id, attendance_id, status, attempts, max_attempts,
                  provider_used, formatter_provider_used, error_code, error_message
           FROM stt_jobs
           WHERE logbook_id = ?
           ORDER BY created_at DESC
           LIMIT 1`,
          [lbRows[0].logbook_id],
        );
        logbookDto = mapLogbookDetail(lbRows[0], jobRows[0] ?? null);
      }
    }

    return {
      state: active.status === 'CHECKED_IN' ? 'CHECKED_IN' : 'PENDING_LOGBOOK',
      attendance: mapAttendanceRecord(active),
      logbook: logbookDto,
      last_completed_attendance: lastCompleted,
    };
  }

  async getHistory(
    userId: string,
    query: { page?: number; limit?: number; status?: string },
  ): Promise<{ items: AttendanceRecordDto[]; pagination: PaginationMetaDto }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions = ['a.user_id = ?'];
    const params: unknown[] = [userId];

    if (query.status && query.status.trim()) {
      const st = query.status.trim().toUpperCase();
      if (!['CHECKED_IN', 'PENDING_LOGBOOK', 'COMPLETED', 'VOIDED'].includes(st)) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: `Status presensi tidak valid: ${query.status}`,
          retryable: false,
        });
      }
      conditions.push('a.status = ?');
      params.push(st);
    }

    const where = conditions.join(' AND ');
    const countRows = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM attendance_sessions a WHERE ${where}`,
      params,
    );
    const total = Number(countRows[0]?.total ?? 0);

    const rows = await this.db.query<AttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version
       FROM attendance_sessions a
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE ${where}
       ORDER BY a.checked_in_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return {
      items: rows.map(mapAttendanceRecord),
      pagination: buildPagination(page, limit, total),
    };
  }

  async checkIn(options: {
    userId: string;
    userRole: string;
    idempotencyKey: string | undefined;
    requestId: string;
    body: {
      qr_payload?: string;
      latitude?: number | null;
      longitude?: number | null;
      accuracy_meters?: number | null;
    };
  }): Promise<{ statusCode: number; data: AttendanceRecordDto }> {
    const qrPayload = (options.body?.qr_payload || '').trim();
    if (!qrPayload) {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'QR_INVALID',
        message: 'Payload QR laboratorium wajib diisi.',
        retryable: false,
      });
    }

    const result = await this.idempotency.execute<AttendanceRecordDto>({
      actorId: options.userId,
      operation: 'ATTENDANCE_CHECK_IN',
      idempotencyKey: options.idempotencyKey,
      payloadForFingerprint: {
        qr_payload: qrPayload,
        latitude: options.body?.latitude ?? null,
        longitude: options.body?.longitude ?? null,
        accuracy_meters: options.body?.accuracy_meters ?? null,
      },
      defaultStatus: HttpStatus.CREATED,
      targetEntityType: 'attendance_session',
      requireKey: true,
      run: async (conn) => {
        // 1. Validate active QR code
        const qrRows = await this.db.query<QrLookupRow[]>(
          `SELECT q.qr_id, q.lab_id, l.lab_code, l.name AS lab_name, l.status AS lab_status,
                  q.qr_version, q.is_active
           FROM lab_qr_codes q
           JOIN labs l ON l.lab_id = q.lab_id
           WHERE q.qr_payload = ?
           LIMIT 1`,
          [qrPayload],
          conn,
        );

        if (qrRows.length === 0 || !qrRows[0].is_active) {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'QR_INVALID',
            message: 'QR laboratorium tidak valid atau sudah dirotasi.',
            retryable: false,
          });
        }

        const lab = qrRows[0];
        if (lab.lab_status !== 'ACTIVE') {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'LAB_DISABLED',
            message: `Laboratorium ${lab.lab_name} sedang dinonaktifkan.`,
            retryable: false,
          });
        }

        // 2. Serialize check-in per user by locking the existing users PK row (no gap lock!)
        //    then verify no active session exists; uq_attendance_one_active_per_user also enforces this.
        await this.db.query<RowDataPacket[]>(
          `SELECT user_id FROM users WHERE user_id = ? FOR UPDATE`,
          [options.userId],
          conn,
        );

        const existingActive = await this.db.query<RowDataPacket[]>(
          `SELECT attendance_id, status
           FROM attendance_sessions
           WHERE user_id = ? AND status IN ('CHECKED_IN', 'PENDING_LOGBOOK')
           LIMIT 1`,
          [options.userId],
          conn,
        );

        if (existingActive.length > 0) {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'ACTIVE_ATTENDANCE_EXISTS',
            message: 'Anda masih memiliki sesi presensi aktif atau logbook yang belum diselesaikan.',
            retryable: false,
            details: {
              active_attendance_id: existingActive[0].attendance_id,
              active_status: existingActive[0].status,
            },
          });
        }

        const now = new Date();
        const nowSql = toMysqlDatetime(now);
        const businessDate = getWitaBusinessDate(now);
        const attendanceId = generateUuidV7();

        try {
          await this.db.execute(
            `INSERT INTO attendance_sessions (
               attendance_id, user_id, lab_id, business_date, checked_in_at,
               status, checkin_latitude, checkin_longitude, version, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'CHECKED_IN', ?, ?, 1, ?, ?)`,
            [
              attendanceId,
              options.userId,
              lab.lab_id,
              businessDate,
              nowSql,
              options.body?.latitude ?? null,
              options.body?.longitude ?? null,
              nowSql,
              nowSql,
            ],
            conn,
          );
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code;
          if (code === 'ER_DUP_ENTRY') {
            throw new AppError({
              status: HttpStatus.CONFLICT,
              code: 'ACTIVE_ATTENDANCE_EXISTS',
              message: 'Anda sudah memiliki sesi presensi aktif.',
              retryable: false,
            });
          }
          throw err;
        }

        await this.audit.log(
          {
            actorUserId: options.userId,
            actorRole: options.userRole,
            eventType: 'ATTENDANCE_CHECK_IN',
            entityType: 'attendance_session',
            entityId: attendanceId,
            requestId: options.requestId,
            instanceId: this.config.instanceId,
            metadata: {
              lab_id: lab.lab_id,
              lab_code: lab.lab_code,
              qr_version: lab.qr_version,
            },
          },
          conn,
        );

        const dto: AttendanceRecordDto = {
          attendance_id: attendanceId,
          user_id: options.userId,
          lab_id: lab.lab_id,
          lab_code: lab.lab_code,
          lab_name: lab.lab_name,
          business_date: businessDate,
          checked_in_at: now.toISOString(),
          checkout_scanned_at: null,
          checked_out_at: null,
          completed_at: null,
          status: 'CHECKED_IN',
          version: 1,
        };

        return {
          statusCode: HttpStatus.CREATED,
          data: dto,
          targetId: attendanceId,
        };
      },
    });

    return { statusCode: result.statusCode, data: result.data };
  }

  async checkOut(options: {
    userId: string;
    userRole: string;
    attendanceId: string;
    idempotencyKey: string | undefined;
    requestId: string;
    body: {
      qr_payload?: string;
      latitude?: number | null;
      longitude?: number | null;
      accuracy_meters?: number | null;
    };
  }): Promise<{ statusCode: number; data: CheckOutResultDto }> {
    const qrPayload = (options.body?.qr_payload || '').trim();
    if (!qrPayload) {
      throw new AppError({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: 'QR_INVALID',
        message: 'Payload QR laboratorium wajib diisi untuk check-out.',
        retryable: false,
      });
    }

    const result = await this.idempotency.execute<CheckOutResultDto>({
      actorId: options.userId,
      operation: `ATTENDANCE_CHECK_OUT:${options.attendanceId}`,
      idempotencyKey: options.idempotencyKey,
      payloadForFingerprint: {
        attendance_id: options.attendanceId,
        qr_payload: qrPayload,
        latitude: options.body?.latitude ?? null,
        longitude: options.body?.longitude ?? null,
        accuracy_meters: options.body?.accuracy_meters ?? null,
      },
      defaultStatus: HttpStatus.OK,
      targetEntityType: 'attendance_session',
      requireKey: true,
      run: async (conn) => {
        // 1. Lock target attendance row
        const attRows = await this.db.query<AttendanceRow[]>(
          `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
                  a.business_date, a.checked_in_at, a.checkout_scanned_at,
                  a.checked_out_at, a.completed_at, a.status, a.version
           FROM attendance_sessions a
           JOIN labs l ON l.lab_id = a.lab_id
           WHERE a.attendance_id = ?
           FOR UPDATE`,
          [options.attendanceId],
          conn,
        );

        if (attRows.length === 0) {
          throw new AppError({
            status: HttpStatus.NOT_FOUND,
            code: 'ACTIVE_ATTENDANCE_NOT_FOUND',
            message: 'Sesi presensi tidak ditemukan.',
            retryable: false,
          });
        }

        const attendance = attRows[0];
        if (attendance.user_id !== options.userId && options.userRole !== 'ADMIN') {
          throw new AppError({
            status: HttpStatus.FORBIDDEN,
            code: 'FORBIDDEN',
            message: 'Anda tidak dapat melakukan check-out pada sesi milik pengguna lain.',
            retryable: false,
          });
        }

        if (attendance.status !== 'CHECKED_IN') {
          throw new AppError({
            status: HttpStatus.CONFLICT,
            code: 'ATTENDANCE_NOT_PENDING',
            message: `Sesi presensi tidak dalam status CHECKED_IN (status saat ini: ${attendance.status}).`,
            retryable: false,
          });
        }

        // 2. Validate active QR code and enforce SAME lab as check-in
        const qrRows = await this.db.query<QrLookupRow[]>(
          `SELECT q.qr_id, q.lab_id, l.lab_code, l.name AS lab_name, l.status AS lab_status,
                  q.qr_version, q.is_active
           FROM lab_qr_codes q
           JOIN labs l ON l.lab_id = q.lab_id
           WHERE q.qr_payload = ?
           LIMIT 1`,
          [qrPayload],
          conn,
        );

        if (qrRows.length === 0 || !qrRows[0].is_active) {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'QR_INVALID',
            message: 'QR laboratorium tidak valid atau sudah dirotasi.',
            retryable: false,
          });
        }

        const scannedLab = qrRows[0];
        if (scannedLab.lab_status !== 'ACTIVE') {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'LAB_DISABLED',
            message: `Laboratorium ${scannedLab.lab_name} sedang dinonaktifkan.`,
            retryable: false,
          });
        }

        if (scannedLab.lab_id !== attendance.lab_id) {
          throw new AppError({
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            code: 'LAB_MISMATCH',
            message: `Scan pulang wajib menggunakan QR laboratorium yang sama dengan check-in (${attendance.lab_name ?? attendance.lab_code}).`,
            retryable: false,
            details: {
              expected_lab_id: attendance.lab_id,
              scanned_lab_id: scannedLab.lab_id,
            },
          });
        }

        const now = new Date();
        const nowSql = toMysqlDatetime(now);
        const logbookId = generateUuidV7();

        // 3. Update attendance to PENDING_LOGBOOK and create DRAFT logbook atomically
        await this.db.execute(
          `UPDATE attendance_sessions
           SET status = 'PENDING_LOGBOOK',
               checkout_scanned_at = ?,
               checkout_latitude = ?,
               checkout_longitude = ?,
               version = version + 1,
               updated_at = ?
           WHERE attendance_id = ?`,
          [
            nowSql,
            options.body?.latitude ?? null,
            options.body?.longitude ?? null,
            nowSql,
            attendance.attendance_id,
          ],
          conn,
        );

        await this.db.execute(
          `INSERT INTO logbooks (
             logbook_id, attendance_id, status, version, created_at, updated_at
           ) VALUES (?, ?, 'DRAFT', 1, ?, ?)`,
          [logbookId, attendance.attendance_id, nowSql, nowSql],
          conn,
        );

        await this.audit.log(
          {
            actorUserId: options.userId,
            actorRole: options.userRole,
            eventType: 'ATTENDANCE_CHECK_OUT',
            entityType: 'attendance_session',
            entityId: attendance.attendance_id,
            requestId: options.requestId,
            instanceId: this.config.instanceId,
            metadata: {
              logbook_id: logbookId,
              lab_id: attendance.lab_id,
            },
          },
          conn,
        );

        const dto: CheckOutResultDto = {
          attendance_id: attendance.attendance_id,
          logbook_id: logbookId,
          status: 'PENDING_LOGBOOK',
          checkout_scanned_at: now.toISOString(),
          logbook_status: 'DRAFT',
        };

        return {
          statusCode: HttpStatus.OK,
          data: dto,
          targetId: attendance.attendance_id,
        };
      },
    });

    return { statusCode: result.statusCode, data: result.data };
  }
}
