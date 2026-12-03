import { HttpStatus, Injectable } from '@nestjs/common';
import crypto from 'crypto';
import { RowDataPacket } from 'mysql2/promise';
import { normalizeRole } from '../auth/auth.guards';
import { mapUserProfile, UserProfileDto, UserRow } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import { AuditService } from '../common/audit.service';
import { AppConfig } from '../common/config';
import { AppError } from '../common/envelope';
import {
  AttendanceRecordDto,
  AttendanceRow,
  buildPagination,
  formatBusinessDateStr,
  LogbookDetailDto,
  LogbookRow,
  mapAttendanceRecord,
  mapLogbookDetail,
  PaginationMetaDto,
  SttJobRow,
} from '../common/mappers';
import { generateUuidV7, getWitaBusinessDate, toIsoUtc, toMysqlDatetime } from '../common/uuid';
import { DatabaseService } from '../db/database.service';
import { MinioStorageService } from '../storage/minio.service';

interface CountRow extends RowDataPacket {
  total: number;
}

interface AdminAttendanceRow extends AttendanceRow {
  assistant_nim: string;
  assistant_email: string;
  assistant_full_name: string;
  lab_room: string | null;
}

interface AdminLogbookJoinedRow extends LogbookRow {
  owner_user_id: string;
  owner_nim: string;
  owner_full_name: string;
  lab_id: string;
  lab_code: string;
  lab_name: string;
  lab_room: string | null;
  business_date: string | Date;
  checked_in_at: string;
  checkout_scanned_at: string | null;
  checked_out_at: string | null;
  completed_at: string | null;
  attendance_status: 'CHECKED_IN' | 'PENDING_LOGBOOK' | 'COMPLETED' | 'VOIDED';
}

interface LabRow extends RowDataPacket {
  lab_id: string;
  lab_code: string;
  name: string;
  room: string | null;
  status: 'ACTIVE' | 'DISABLED';
  qr_version: number | null;
  qr_payload: string | null;
  qr_rotated_at: string | null;
}

interface AuditLogRow extends RowDataPacket {
  audit_id: string;
  event_type: string;
  actor_user_id: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string;
}

export interface LaboratoryDetailDto {
  lab_id: string;
  lab_code: string;
  name: string;
  room: string | null;
  status: 'ACTIVE' | 'DISABLED';
  qr_version: number;
  qr_payload: string;
  qr_rotated_at: string;
}

export interface AdminAttendanceItemDto extends AttendanceRecordDto {
  assistant: {
    user_id: string;
    nim: string;
    email: string;
    full_name: string;
  };
  room: string | null;
  logbook: LogbookDetailDto | null;
}

export interface AdminAttendanceDetailDto extends AdminAttendanceItemDto {
  audit_logs: Array<{
    audit_id: string;
    event_type: string;
    actor_user_id: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
  }>;
}

export interface AdminLogbookItemDto extends LogbookDetailDto {
  assistant: {
    user_id: string;
    nim: string;
    full_name: string;
  };
  lab: {
    lab_id: string;
    lab_code: string;
    lab_name: string;
    room: string | null;
  };
  attendance: {
    business_date: string;
    checked_in_at: string;
    checkout_scanned_at: string | null;
    checked_out_at: string | null;
    completed_at: string | null;
    status: 'CHECKED_IN' | 'PENDING_LOGBOOK' | 'COMPLETED' | 'VOIDED';
  };
}

@Injectable()
export class AdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tokenService: TokenService,
    private readonly audit: AuditService,
    private readonly minio: MinioStorageService,
    private readonly config: AppConfig,
  ) {}

  private mapLab(row: LabRow): LaboratoryDetailDto {
    return {
      lab_id: row.lab_id,
      lab_code: row.lab_code,
      name: row.name,
      room: row.room ?? null,
      status: row.status,
      qr_version: Number(row.qr_version ?? 1),
      qr_payload: row.qr_payload ?? '',
      qr_rotated_at: toIsoUtc(row.qr_rotated_at) ?? new Date().toISOString(),
    };
  }

  private async hydrateAdminAttendanceRows(
    rows: AdminAttendanceRow[],
  ): Promise<AdminAttendanceItemDto[]> {
    if (rows.length === 0) return [];
    const attendanceIds = rows.map((r) => r.attendance_id);
    const placeholders = attendanceIds.map(() => '?').join(',');

    const logbooks = await this.db.query<LogbookRow[]>(
      `SELECT * FROM logbooks WHERE attendance_id IN (${placeholders})`,
      attendanceIds,
    );
    const lbByAttendance = new Map<string, LogbookRow>();
    const logbookIds: string[] = [];
    for (const lb of logbooks) {
      lbByAttendance.set(lb.attendance_id, lb);
      logbookIds.push(lb.logbook_id);
    }

    const latestJobByLogbook = new Map<string, SttJobRow>();
    if (logbookIds.length > 0) {
      const lbPlaceholders = logbookIds.map(() => '?').join(',');
      const jobs = await this.db.query<SttJobRow[]>(
        `SELECT job_id, logbook_id, attendance_id, status, attempts, max_attempts,
                provider_used, formatter_provider_used, error_code, error_message
         FROM stt_jobs
         WHERE logbook_id IN (${lbPlaceholders})
         ORDER BY created_at DESC`,
        logbookIds,
      );
      for (const job of jobs) {
        if (!latestJobByLogbook.has(job.logbook_id)) {
          latestJobByLogbook.set(job.logbook_id, job);
        }
      }
    }

    return rows.map((row) => {
      const lb = lbByAttendance.get(row.attendance_id);
      return {
        ...mapAttendanceRecord(row),
        assistant: {
          user_id: row.user_id,
          nim: row.assistant_nim,
          email: row.assistant_email,
          full_name: row.assistant_full_name,
        },
        room: row.lab_room ?? null,
        logbook: lb ? mapLogbookDetail(lb, latestJobByLogbook.get(lb.logbook_id) ?? null) : null,
      };
    });
  }

  async getSummary(dateParam?: string) {
    const targetDate =
      dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam.trim())
        ? dateParam.trim()
        : getWitaBusinessDate();

    const [statsRow] = await this.db.query<RowDataPacket[]>(
      `SELECT
         COUNT(*) AS total_sessions,
         SUM(CASE WHEN status = 'CHECKED_IN' THEN 1 ELSE 0 END) AS active_count,
         SUM(CASE WHEN status = 'PENDING_LOGBOOK' THEN 1 ELSE 0 END) AS pending_logbook_count,
         SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_count
       FROM attendance_sessions
       WHERE business_date = ?`,
      [targetDate],
    );

    const [labCountRow] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM labs WHERE status = 'ACTIVE'`,
    );

    const [asstCountRow] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM users WHERE role = 'ASSISTANT' AND status = 'ACTIVE'`,
    );

    const labActivityRows = await this.db.query<RowDataPacket[]>(
      `SELECT l.lab_id, l.lab_code, l.name AS lab_name, l.room,
              COUNT(a.attendance_id) AS session_count
       FROM labs l
       LEFT JOIN attendance_sessions a
         ON a.lab_id = l.lab_id AND a.business_date = ?
       WHERE l.status = 'ACTIVE'
       GROUP BY l.lab_id, l.lab_code, l.name, l.room
       ORDER BY session_count DESC, l.lab_code ASC`,
      [targetDate],
    );

    const pendingRows = await this.db.query<AdminAttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              l.room AS lab_room, a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version,
              u.nim AS assistant_nim, u.email AS assistant_email, u.full_name AS assistant_full_name
       FROM attendance_sessions a
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE a.status = 'PENDING_LOGBOOK'
       ORDER BY a.checkout_scanned_at DESC
       LIMIT 20`,
    );

    const recentRows = await this.db.query<AdminAttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              l.room AS lab_room, a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version,
              u.nim AS assistant_nim, u.email AS assistant_email, u.full_name AS assistant_full_name
       FROM attendance_sessions a
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       ORDER BY a.checked_in_at DESC
       LIMIT 20`,
    );

    const [queuedStt] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM stt_jobs WHERE status IN ('QUEUED','LEASED','RETRY_WAIT')`,
    );
    const [queuedRepl] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM audio_replication_jobs WHERE status IN ('QUEUED','LEASED','RETRY_WAIT')`,
    );

    const minioHealth = await this.minio.checkHealthSummary();

    return {
      date: targetDate,
      stats: {
        total_sessions: Number(statsRow?.total_sessions ?? 0),
        active_count: Number(statsRow?.active_count ?? 0),
        pending_logbook_count: Number(statsRow?.pending_logbook_count ?? 0),
        completed_count: Number(statsRow?.completed_count ?? 0),
        total_labs: Number(labCountRow?.total ?? 0),
        active_assistants: Number(asstCountRow?.total ?? 0),
      },
      lab_activity: labActivityRows.map((r) => ({
        lab_id: String(r.lab_id),
        lab_code: String(r.lab_code),
        lab_name: String(r.lab_name),
        room: r.room ? String(r.room) : null,
        session_count: Number(r.session_count ?? 0),
      })),
      pending_queue: await this.hydrateAdminAttendanceRows(pendingRows),
      recent_sessions: await this.hydrateAdminAttendanceRows(recentRows),
      system_status: {
        instance_id: this.config.instanceId,
        db_status: 'ok',
        minio_primary: minioHealth.primary,
        minio_secondary: minioHealth.secondary,
        queued_stt_jobs: Number(queuedStt?.total ?? 0),
        queued_replication_jobs: Number(queuedRepl?.total ?? 0),
      },
    };
  }

  async listAttendance(query: {
    page?: number;
    limit?: number;
    search?: string;
    lab_id?: string;
    lab_code?: string;
    status?: string;
    date?: string;
  }): Promise<{ items: AdminAttendanceItemDto[]; pagination: PaginationMetaDto }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = ['1=1'];
    const params: unknown[] = [];

    if (query.search?.trim()) {
      const like = `%${query.search.trim()}%`;
      conditions.push('(u.full_name LIKE ? OR u.nim LIKE ? OR u.email LIKE ?)');
      params.push(like, like, like);
    }
    if (query.lab_id?.trim()) {
      conditions.push('a.lab_id = ?');
      params.push(query.lab_id.trim());
    }
    if (query.lab_code?.trim()) {
      conditions.push('l.lab_code = ?');
      params.push(query.lab_code.trim());
    }
    if (query.status?.trim()) {
      conditions.push('a.status = ?');
      params.push(query.status.trim().toUpperCase());
    }
    if (query.date?.trim()) {
      conditions.push('a.business_date = ?');
      params.push(query.date.trim());
    }

    const where = conditions.join(' AND ');
    const [countRow] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total
       FROM attendance_sessions a
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE ${where}`,
      params,
    );
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db.query<AdminAttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              l.room AS lab_room, a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version,
              u.nim AS assistant_nim, u.email AS assistant_email, u.full_name AS assistant_full_name
       FROM attendance_sessions a
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE ${where}
       ORDER BY a.checked_in_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return {
      items: await this.hydrateAdminAttendanceRows(rows),
      pagination: buildPagination(page, limit, total),
    };
  }

  async getAttendanceDetail(attendanceId: string): Promise<AdminAttendanceDetailDto> {
    const rows = await this.db.query<AdminAttendanceRow[]>(
      `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
              l.room AS lab_room, a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status, a.version,
              u.nim AS assistant_nim, u.email AS assistant_email, u.full_name AS assistant_full_name
       FROM attendance_sessions a
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE a.attendance_id = ?
       LIMIT 1`,
      [attendanceId],
    );

    if (rows.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Sesi presensi tidak ditemukan.',
        retryable: false,
      });
    }

    const [item] = await this.hydrateAdminAttendanceRows(rows);
    const entityIds = [attendanceId];
    if (item.logbook) entityIds.push(item.logbook.logbook_id);

    const placeholders = entityIds.map(() => '?').join(',');
    const auditRows = await this.db.query<AuditLogRow[]>(
      `SELECT audit_id, event_type, actor_user_id, metadata_json, created_at
       FROM audit_logs
       WHERE entity_id IN (${placeholders})
       ORDER BY created_at ASC`,
      entityIds,
    );

    return {
      ...item,
      audit_logs: auditRows.map((a) => ({
        audit_id: a.audit_id,
        event_type: a.event_type,
        actor_user_id: a.actor_user_id,
        metadata:
          typeof a.metadata_json === 'string'
            ? (JSON.parse(a.metadata_json) as Record<string, unknown>)
            : (a.metadata_json ?? {}),
        created_at: toIsoUtc(a.created_at) ?? new Date().toISOString(),
      })),
    };
  }

  async voidAttendance(
    attendanceId: string,
    reason: string,
    adminUserId: string,
    requestId: string,
  ): Promise<AttendanceRecordDto> {
    const cleanReason = (reason || '').trim();
    if (cleanReason.length < 3) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Alasan pembatalan (reason) minimal 3 karakter.',
        retryable: false,
      });
    }

    return this.db.withTransaction(async (conn) => {
      const rows = await this.db.query<AttendanceRow[]>(
        `SELECT a.attendance_id, a.user_id, a.lab_id, l.lab_code, l.name AS lab_name,
                a.business_date, a.checked_in_at, a.checkout_scanned_at,
                a.checked_out_at, a.completed_at, a.status, a.version
         FROM attendance_sessions a
         JOIN labs l ON l.lab_id = a.lab_id
         WHERE a.attendance_id = ?
         FOR UPDATE`,
        [attendanceId],
        conn,
      );

      if (rows.length === 0) {
        throw new AppError({
          status: HttpStatus.NOT_FOUND,
          code: 'NOT_FOUND',
          message: 'Sesi presensi tidak ditemukan.',
          retryable: false,
        });
      }

      const row = rows[0];
      if (row.status !== 'CHECKED_IN' && row.status !== 'PENDING_LOGBOOK') {
        throw new AppError({
          status: HttpStatus.CONFLICT,
          code: 'ATTENDANCE_NOT_PENDING',
          message: `Sesi dengan status ${row.status} tidak dapat dibatalkan (void).`,
          retryable: false,
        });
      }

      const nowSql = toMysqlDatetime();
      await this.db.execute(
        `UPDATE attendance_sessions
         SET status = 'VOIDED', void_reason = ?, version = version + 1, updated_at = ?
         WHERE attendance_id = ?`,
        [cleanReason.slice(0, 255), nowSql, attendanceId],
        conn,
      );

      await this.audit.log(
        {
          actorUserId: adminUserId,
          actorRole: 'ADMIN',
          eventType: 'ATTENDANCE_VOIDED',
          entityType: 'attendance_session',
          entityId: attendanceId,
          requestId,
          instanceId: this.config.instanceId,
          metadata: { reason: cleanReason, previous_status: row.status },
        },
        conn,
      );

      return mapAttendanceRecord({
        ...row,
        status: 'VOIDED',
        version: Number(row.version) + 1,
      });
    });
  }

  private async mapAdminLogbooks(rows: AdminLogbookJoinedRow[]): Promise<AdminLogbookItemDto[]> {
    if (rows.length === 0) return [];
    const logbookIds = rows.map((r) => r.logbook_id);
    const placeholders = logbookIds.map(() => '?').join(',');
    const jobs = await this.db.query<SttJobRow[]>(
      `SELECT job_id, logbook_id, attendance_id, status, attempts, max_attempts,
              provider_used, formatter_provider_used, error_code, error_message
       FROM stt_jobs
       WHERE logbook_id IN (${placeholders})
       ORDER BY created_at DESC`,
      logbookIds,
    );
    const latestJob = new Map<string, SttJobRow>();
    for (const job of jobs) {
      if (!latestJob.has(job.logbook_id)) latestJob.set(job.logbook_id, job);
    }

    return rows.map((r) => ({
      ...mapLogbookDetail(r, latestJob.get(r.logbook_id) ?? null),
      assistant: {
        user_id: r.owner_user_id,
        nim: r.owner_nim,
        full_name: r.owner_full_name,
      },
      lab: {
        lab_id: r.lab_id,
        lab_code: r.lab_code,
        lab_name: r.lab_name,
        room: r.lab_room ?? null,
      },
      attendance: {
        business_date: formatBusinessDateStr(r.business_date),
        checked_in_at: toIsoUtc(r.checked_in_at) ?? new Date().toISOString(),
        checkout_scanned_at: toIsoUtc(r.checkout_scanned_at),
        checked_out_at: toIsoUtc(r.checked_out_at),
        completed_at: toIsoUtc(r.completed_at),
        status: r.attendance_status,
      },
    }));
  }

  async listLogbooks(query: {
    page?: number;
    limit?: number;
    search?: string;
    lab_id?: string;
    lab_code?: string;
    status?: string;
    source?: string;
  }): Promise<{ items: AdminLogbookItemDto[]; pagination: PaginationMetaDto }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = ['1=1'];
    const params: unknown[] = [];

    if (query.search?.trim()) {
      const like = `%${query.search.trim()}%`;
      conditions.push('(u.full_name LIKE ? OR u.nim LIKE ? OR lb.final_text LIKE ? OR lb.raw_transcript LIKE ?)');
      params.push(like, like, like, like);
    }
    if (query.lab_id?.trim()) {
      conditions.push('a.lab_id = ?');
      params.push(query.lab_id.trim());
    }
    if (query.lab_code?.trim()) {
      conditions.push('l.lab_code = ?');
      params.push(query.lab_code.trim());
    }
    if (query.status?.trim()) {
      conditions.push('lb.status = ?');
      params.push(query.status.trim().toUpperCase());
    }
    if (query.source?.trim()) {
      conditions.push('lb.source = ?');
      params.push(query.source.trim().toUpperCase());
    }

    const where = conditions.join(' AND ');
    const [countRow] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total
       FROM logbooks lb
       JOIN attendance_sessions a ON a.attendance_id = lb.attendance_id
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE ${where}`,
      params,
    );
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db.query<AdminLogbookJoinedRow[]>(
      `SELECT lb.*,
              u.user_id AS owner_user_id, u.nim AS owner_nim, u.full_name AS owner_full_name,
              l.lab_id, l.lab_code, l.name AS lab_name, l.room AS lab_room,
              a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status AS attendance_status
       FROM logbooks lb
       JOIN attendance_sessions a ON a.attendance_id = lb.attendance_id
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE ${where}
       ORDER BY lb.updated_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return {
      items: await this.mapAdminLogbooks(rows),
      pagination: buildPagination(page, limit, total),
    };
  }

  async getAdminLogbook(logbookId: string): Promise<AdminLogbookItemDto> {
    const rows = await this.db.query<AdminLogbookJoinedRow[]>(
      `SELECT lb.*,
              u.user_id AS owner_user_id, u.nim AS owner_nim, u.full_name AS owner_full_name,
              l.lab_id, l.lab_code, l.name AS lab_name, l.room AS lab_room,
              a.business_date, a.checked_in_at, a.checkout_scanned_at,
              a.checked_out_at, a.completed_at, a.status AS attendance_status
       FROM logbooks lb
       JOIN attendance_sessions a ON a.attendance_id = lb.attendance_id
       JOIN users u ON u.user_id = a.user_id
       JOIN labs l ON l.lab_id = a.lab_id
       WHERE lb.logbook_id = ?
       LIMIT 1`,
      [logbookId],
    );

    if (rows.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Logbook tidak ditemukan.',
        retryable: false,
      });
    }

    const [item] = await this.mapAdminLogbooks(rows);
    return item;
  }

  async listUsers(query: {
    page?: number;
    limit?: number;
    search?: string;
    role?: string;
    status?: string;
  }): Promise<{ items: UserProfileDto[]; pagination: PaginationMetaDto }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 50));
    const offset = (page - 1) * limit;

    const conditions: string[] = ['1=1'];
    const params: unknown[] = [];

    if (query.search?.trim()) {
      const like = `%${query.search.trim()}%`;
      conditions.push('(full_name LIKE ? OR nim LIKE ? OR email LIKE ?)');
      params.push(like, like, like);
    }
    if (query.role?.trim()) {
      conditions.push('role = ?');
      params.push(normalizeRole(query.role));
    }
    if (query.status?.trim()) {
      conditions.push('status = ?');
      params.push(query.status.trim().toUpperCase());
    }

    const where = conditions.join(' AND ');
    const [countRow] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM users WHERE ${where}`,
      params,
    );
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db.query<UserRow[]>(
      `SELECT user_id, nim, email, full_name, password_hash, role, status, created_at
       FROM users
       WHERE ${where}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return {
      items: rows.map(mapUserProfile),
      pagination: buildPagination(page, limit, total),
    };
  }

  async createUser(
    body: {
      nim?: string;
      email?: string;
      full_name?: string;
      password?: string;
      role?: string;
    },
    adminUserId: string,
    requestId: string,
  ): Promise<UserProfileDto> {
    const nim = (body?.nim || '').trim();
    const email = (body?.email || '').trim().toLowerCase();
    const fullName = (body?.full_name || '').trim();
    const password = body?.password || '';
    const role = body?.role ? normalizeRole(body.role) : 'ASSISTANT';

    if (nim.length < 3 || nim.length > 32) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'NIM harus terdiri dari 3 hingga 32 karakter.',
        retryable: false,
      });
    }
    if (!email || !email.includes('@')) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Format email tidak valid.',
        retryable: false,
      });
    }
    if (fullName.length < 2) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Nama lengkap minimal 2 karakter.',
        retryable: false,
      });
    }
    if (password.length < 8) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Password minimal 8 karakter.',
        retryable: false,
      });
    }

    const passwordHash = await this.tokenService.hashPassword(password);
    const userId = generateUuidV7();
    const now = new Date();
    const nowSql = toMysqlDatetime(now);

    try {
      await this.db.withTransaction(async (conn) => {
        await this.db.execute(
          `INSERT INTO users (
             user_id, nim, email, full_name, password_hash, role, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [userId, nim, email, fullName, passwordHash, role, nowSql, nowSql],
          conn,
        );

        await this.audit.log(
          {
            actorUserId: adminUserId,
            actorRole: 'ADMIN',
            eventType: 'ADMIN_USER_CREATED',
            entityType: 'user',
            entityId: userId,
            requestId,
            instanceId: this.config.instanceId,
            metadata: { nim, email, role },
          },
          conn,
        );
      });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'ER_DUP_ENTRY') {
        throw new AppError({
          status: HttpStatus.CONFLICT,
          code: 'DUPLICATE_USER',
          message: 'Email atau NIM sudah terdaftar.',
          retryable: false,
        });
      }
      throw err;
    }

    return {
      user_id: userId,
      nim,
      email,
      full_name: fullName,
      role,
      status: 'ACTIVE',
      created_at: now.toISOString(),
    };
  }

  async updateUser(
    userId: string,
    body: {
      nim?: string;
      email?: string;
      full_name?: string;
      role?: string;
      status?: string;
      password?: string;
    },
    adminUserId: string,
    requestId: string,
  ): Promise<UserProfileDto> {
    const existing = await this.db.query<UserRow[]>(
      `SELECT user_id, nim, email, full_name, password_hash, role, status, created_at
       FROM users WHERE user_id = ? LIMIT 1`,
      [userId],
    );
    if (existing.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Pengguna tidak ditemukan.',
        retryable: false,
      });
    }

    const current = existing[0];
    const updates: string[] = [];
    const params: unknown[] = [];

    if (body.nim !== undefined) {
      const nim = body.nim.trim();
      if (nim.length < 3 || nim.length > 32) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'NIM tidak valid.',
          retryable: false,
        });
      }
      updates.push('nim = ?');
      params.push(nim);
    }
    if (body.email !== undefined) {
      const email = body.email.trim().toLowerCase();
      if (!email.includes('@')) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'Email tidak valid.',
          retryable: false,
        });
      }
      updates.push('email = ?');
      params.push(email);
    }
    if (body.full_name !== undefined) {
      const fullName = body.full_name.trim();
      if (fullName.length < 2) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'Nama lengkap minimal 2 karakter.',
          retryable: false,
        });
      }
      updates.push('full_name = ?');
      params.push(fullName);
    }
    if (body.role !== undefined) {
      updates.push('role = ?');
      params.push(normalizeRole(body.role));
    }
    if (body.status !== undefined) {
      const st = body.status.trim().toUpperCase();
      if (st !== 'ACTIVE' && st !== 'DISABLED') {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'Status akun harus ACTIVE atau DISABLED.',
          retryable: false,
        });
      }
      updates.push('status = ?');
      params.push(st);
    }
    if (body.password !== undefined && body.password !== '') {
      if (body.password.length < 8) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'Password minimal 8 karakter.',
          retryable: false,
        });
      }
      updates.push('password_hash = ?');
      params.push(await this.tokenService.hashPassword(body.password));
    }

    if (updates.length === 0) {
      return mapUserProfile(current);
    }

    const nowSql = toMysqlDatetime();
    updates.push('updated_at = ?');
    params.push(nowSql, userId);

    try {
      await this.db.withTransaction(async (conn) => {
        await this.db.execute(`UPDATE users SET ${updates.join(', ')} WHERE user_id = ?`, params, conn);

        await this.audit.log(
          {
            actorUserId: adminUserId,
            actorRole: 'ADMIN',
            eventType: 'ADMIN_USER_UPDATED',
            entityType: 'user',
            entityId: userId,
            requestId,
            instanceId: this.config.instanceId,
            metadata: {
              updated_fields: Object.keys(body).filter((k) => k !== 'password'),
              password_changed: Boolean(body.password),
            },
          },
          conn,
        );
      });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'ER_DUP_ENTRY') {
        throw new AppError({
          status: HttpStatus.CONFLICT,
          code: 'DUPLICATE_USER',
          message: 'Email atau NIM sudah digunakan pengguna lain.',
          retryable: false,
        });
      }
      throw err;
    }

    const refreshed = await this.db.query<UserRow[]>(
      `SELECT user_id, nim, email, full_name, password_hash, role, status, created_at
       FROM users WHERE user_id = ? LIMIT 1`,
      [userId],
    );
    return mapUserProfile(refreshed[0]);
  }

  async listLaboratories(query: {
    page?: number;
    limit?: number;
    status?: string;
  }): Promise<{ items: LaboratoryDetailDto[]; pagination: PaginationMetaDto }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 50));
    const offset = (page - 1) * limit;

    const conditions = ['1=1'];
    const params: unknown[] = [];

    if (query.status?.trim()) {
      conditions.push('l.status = ?');
      params.push(query.status.trim().toUpperCase());
    }

    const where = conditions.join(' AND ');
    const [countRow] = await this.db.query<CountRow[]>(
      `SELECT COUNT(*) AS total FROM labs l WHERE ${where}`,
      params,
    );
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db.query<LabRow[]>(
      `SELECT l.lab_id, l.lab_code, l.name, l.room, l.status,
              q.qr_version, q.qr_payload, q.rotated_at AS qr_rotated_at
       FROM labs l
       LEFT JOIN lab_qr_codes q ON q.lab_id = l.lab_id AND q.is_active = 1
       WHERE ${where}
       ORDER BY l.lab_code ASC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return {
      items: rows.map((r) => this.mapLab(r)),
      pagination: buildPagination(page, limit, total),
    };
  }

  async createLaboratory(
    body: { lab_code?: string; name?: string; room?: string },
    adminUserId: string,
    requestId: string,
  ): Promise<LaboratoryDetailDto> {
    const labCode = (body?.lab_code || '').trim().toUpperCase();
    const name = (body?.name || '').trim();
    const room = body?.room ? body.room.trim() : null;

    if (labCode.length < 2 || labCode.length > 32) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Kode laboratorium (lab_code) harus 2-32 karakter.',
        retryable: false,
      });
    }
    if (name.length < 2 || name.length > 120) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Nama laboratorium harus 2-120 karakter.',
        retryable: false,
      });
    }

    const labId = generateUuidV7();
    const qrId = generateUuidV7();
    const qrToken = crypto.randomBytes(16).toString('hex');
    const qrPayload = `LABQR:v1:${qrToken}`;
    const now = new Date();
    const nowSql = toMysqlDatetime(now);

    try {
      await this.db.withTransaction(async (conn) => {
        await this.db.execute(
          `INSERT INTO labs (lab_id, lab_code, name, room, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [labId, labCode, name, room, nowSql, nowSql],
          conn,
        );

        await this.db.execute(
          `INSERT INTO lab_qr_codes (
             qr_id, lab_id, qr_version, qr_token, qr_payload, is_active, rotated_at, created_at
           ) VALUES (?, ?, 1, ?, ?, 1, ?, ?)`,
          [qrId, labId, qrToken, qrPayload, nowSql, nowSql],
          conn,
        );

        await this.audit.log(
          {
            actorUserId: adminUserId,
            actorRole: 'ADMIN',
            eventType: 'LAB_CREATED',
            entityType: 'lab',
            entityId: labId,
            requestId,
            instanceId: this.config.instanceId,
            metadata: { lab_code: labCode, name, room, qr_version: 1 },
          },
          conn,
        );
      });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'ER_DUP_ENTRY') {
        throw new AppError({
          status: HttpStatus.CONFLICT,
          code: 'DUPLICATE_LAB',
          message: `Kode laboratorium ${labCode} sudah digunakan.`,
          retryable: false,
        });
      }
      throw err;
    }

    return {
      lab_id: labId,
      lab_code: labCode,
      name,
      room,
      status: 'ACTIVE',
      qr_version: 1,
      qr_payload: qrPayload,
      qr_rotated_at: now.toISOString(),
    };
  }

  async updateLaboratory(
    labId: string,
    body: { name?: string; room?: string; status?: string },
    adminUserId: string,
    requestId: string,
  ): Promise<LaboratoryDetailDto> {
    const existing = await this.db.query<LabRow[]>(
      `SELECT l.lab_id, l.lab_code, l.name, l.room, l.status,
              q.qr_version, q.qr_payload, q.rotated_at AS qr_rotated_at
       FROM labs l
       LEFT JOIN lab_qr_codes q ON q.lab_id = l.lab_id AND q.is_active = 1
       WHERE l.lab_id = ?
       LIMIT 1`,
      [labId],
    );
    if (existing.length === 0) {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Laboratorium tidak ditemukan.',
        retryable: false,
      });
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (body.name !== undefined) {
      const name = body.name.trim();
      if (name.length < 2) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'Nama laboratorium minimal 2 karakter.',
          retryable: false,
        });
      }
      updates.push('name = ?');
      params.push(name);
    }
    if (body.room !== undefined) {
      updates.push('room = ?');
      params.push(body.room.trim() || null);
    }
    if (body.status !== undefined) {
      const st = body.status.trim().toUpperCase();
      if (st !== 'ACTIVE' && st !== 'DISABLED') {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'VALIDATION_ERROR',
          message: 'Status laboratorium harus ACTIVE atau DISABLED.',
          retryable: false,
        });
      }
      updates.push('status = ?');
      params.push(st);
    }

    if (updates.length > 0) {
      updates.push('updated_at = ?');
      params.push(toMysqlDatetime(), labId);

      await this.db.withTransaction(async (conn) => {
        await this.db.execute(`UPDATE labs SET ${updates.join(', ')} WHERE lab_id = ?`, params, conn);
        await this.audit.log(
          {
            actorUserId: adminUserId,
            actorRole: 'ADMIN',
            eventType: 'LAB_UPDATED',
            entityType: 'lab',
            entityId: labId,
            requestId,
            instanceId: this.config.instanceId,
            metadata: { ...body },
          },
          conn,
        );
      });
    }

    const refreshed = await this.db.query<LabRow[]>(
      `SELECT l.lab_id, l.lab_code, l.name, l.room, l.status,
              q.qr_version, q.qr_payload, q.rotated_at AS qr_rotated_at
       FROM labs l
       LEFT JOIN lab_qr_codes q ON q.lab_id = l.lab_id AND q.is_active = 1
       WHERE l.lab_id = ?
       LIMIT 1`,
      [labId],
    );
    return this.mapLab(refreshed[0]);
  }

  async rotateLabQr(
    labId: string,
    adminUserId: string,
    requestId: string,
  ): Promise<LaboratoryDetailDto> {
    return this.db.withTransaction(async (conn) => {
      const labs = await this.db.query<LabRow[]>(
        `SELECT lab_id, lab_code, name, room, status FROM labs WHERE lab_id = ? FOR UPDATE`,
        [labId],
        conn,
      );
      if (labs.length === 0) {
        throw new AppError({
          status: HttpStatus.NOT_FOUND,
          code: 'NOT_FOUND',
          message: 'Laboratorium tidak ditemukan.',
          retryable: false,
        });
      }

      const [maxRow] = await this.db.query<RowDataPacket[]>(
        `SELECT COALESCE(MAX(qr_version), 0) AS max_ver FROM lab_qr_codes WHERE lab_id = ? FOR UPDATE`,
        [labId],
        conn,
      );
      const nextVersion = Number(maxRow?.max_ver ?? 0) + 1;
      const now = new Date();
      const nowSql = toMysqlDatetime(now);
      const qrId = generateUuidV7();
      const qrToken = crypto.randomBytes(16).toString('hex');
      const qrPayload = `LABQR:v1:${qrToken}`;

      // Invalidate all previous active QRs for this lab immediately
      await this.db.execute(
        `UPDATE lab_qr_codes
         SET is_active = 0, revoked_at = COALESCE(revoked_at, ?)
         WHERE lab_id = ? AND is_active = 1`,
        [nowSql, labId],
        conn,
      );

      await this.db.execute(
        `INSERT INTO lab_qr_codes (
           qr_id, lab_id, qr_version, qr_token, qr_payload, is_active, rotated_at, created_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        [qrId, labId, nextVersion, qrToken, qrPayload, nowSql, nowSql],
        conn,
      );

      await this.audit.log(
        {
          actorUserId: adminUserId,
          actorRole: 'ADMIN',
          eventType: 'LAB_QR_ROTATED',
          entityType: 'lab',
          entityId: labId,
          requestId,
          instanceId: this.config.instanceId,
          metadata: {
            lab_code: labs[0].lab_code,
            new_qr_version: nextVersion,
          },
        },
        conn,
      );

      return {
        lab_id: labs[0].lab_id,
        lab_code: labs[0].lab_code,
        name: labs[0].name,
        room: labs[0].room ?? null,
        status: labs[0].status,
        qr_version: nextVersion,
        qr_payload: qrPayload,
        qr_rotated_at: now.toISOString(),
      };
    });
  }
}
