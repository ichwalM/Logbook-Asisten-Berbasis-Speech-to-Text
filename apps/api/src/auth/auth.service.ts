import { HttpStatus, Injectable } from '@nestjs/common';
import { RowDataPacket } from 'mysql2/promise';
import { AuditService } from '../common/audit.service';
import { AppConfig } from '../common/config';
import { AppError } from '../common/envelope';
import { generateUuidV7, sha256Hex, toIsoUtc, toMysqlDatetime } from '../common/uuid';
import { DatabaseService } from '../db/database.service';
import { TokenService } from './token.service';

export interface UserRow extends RowDataPacket {
  user_id: string;
  nim: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: 'ASSISTANT' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  created_at: string;
}

interface SessionRow extends RowDataPacket {
  session_id: string;
  user_id: string;
  refresh_token_hash: string;
  device_label: string | null;
  expires_at: string;
  revoked_at: string | null;
}

export interface UserProfileDto {
  user_id: string;
  nim: string;
  email: string;
  full_name: string;
  role: 'ASSISTANT' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  created_at: string;
}

export interface AuthTokenResponseDto {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: UserProfileDto;
}

export function mapUserProfile(row: UserRow): UserProfileDto {
  return {
    user_id: row.user_id,
    nim: row.nim,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    status: row.status,
    created_at: toIsoUtc(row.created_at) ?? new Date().toISOString(),
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tokenService: TokenService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  async login(
    input: { login: string; password: string; device_label?: string },
    requestId: string,
  ): Promise<AuthTokenResponseDto> {
    const loginVal = (input.login || '').trim();
    const password = input.password || '';

    if (!loginVal || !password) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Email/NIM dan password wajib diisi.',
        retryable: false,
      });
    }

    const users = await this.db.query<UserRow[]>(
      `SELECT user_id, nim, email, full_name, password_hash, role, status, created_at
       FROM users
       WHERE LOWER(email) = LOWER(?) OR nim = ?
       LIMIT 1`,
      [loginVal, loginVal],
    );

    if (users.length === 0) {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Email/NIM atau password salah.',
        retryable: false,
      });
    }

    const user = users[0];
    const valid = await this.tokenService.verifyPassword(password, user.password_hash);
    if (!valid) {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Email/NIM atau password salah.',
        retryable: false,
      });
    }

    if (user.status !== 'ACTIVE') {
      throw new AppError({
        status: HttpStatus.FORBIDDEN,
        code: 'ACCOUNT_DISABLED',
        message: 'Akun Anda dinonaktifkan. Hubungi admin laboratorium.',
        retryable: false,
      });
    }

    const sessionId = generateUuidV7();
    const accessToken = this.tokenService.signAccessToken({
      sub: user.user_id,
      nim: user.nim,
      email: user.email,
      role: user.role,
      full_name: user.full_name,
    });
    const refreshToken = this.tokenService.signRefreshToken(user.user_id, sessionId);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.jwt.refreshTtlSeconds * 1000);

    await this.db.withTransaction(async (conn) => {
      await this.db.execute(
        `INSERT INTO auth_sessions (
           session_id, user_id, refresh_token_hash, device_label, expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          sessionId,
          user.user_id,
          sha256Hex(refreshToken),
          input.device_label ? input.device_label.trim().slice(0, 120) : null,
          toMysqlDatetime(expiresAt),
          toMysqlDatetime(now),
          toMysqlDatetime(now),
        ],
        conn,
      );

      await this.audit.log(
        {
          actorUserId: user.user_id,
          actorRole: user.role,
          eventType: 'AUTH_LOGIN',
          entityType: 'auth_session',
          entityId: sessionId,
          requestId,
          instanceId: this.config.instanceId,
          metadata: { device_label: input.device_label ?? null },
        },
        conn,
      );
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: this.config.jwt.accessTtlSeconds,
      user: mapUserProfile(user),
    };
  }

  async refresh(refreshToken: string, requestId: string): Promise<AuthTokenResponseDto> {
    if (!refreshToken || !refreshToken.trim()) {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Refresh token wajib disertakan.',
        retryable: false,
      });
    }

    const payload = this.tokenService.verifyRefreshToken(refreshToken.trim());
    const tokenHash = sha256Hex(refreshToken.trim());

    return this.db.withTransaction(async (conn) => {
      const sessions = await this.db.query<SessionRow[]>(
        `SELECT session_id, user_id, refresh_token_hash, device_label, expires_at, revoked_at
         FROM auth_sessions
         WHERE session_id = ? AND refresh_token_hash = ?
         FOR UPDATE`,
        [payload.jti, tokenHash],
        conn,
      );

      if (sessions.length === 0) {
        throw new AppError({
          status: HttpStatus.UNAUTHORIZED,
          code: 'AUTH_INVALID',
          message: 'Sesi refresh token tidak ditemukan.',
          retryable: false,
        });
      }

      const session = sessions[0];
      const now = new Date();
      const expiresDate = new Date(session.expires_at.replace(' ', 'T') + 'Z');

      if (session.revoked_at !== null || expiresDate.getTime() <= now.getTime()) {
        throw new AppError({
          status: HttpStatus.UNAUTHORIZED,
          code: 'AUTH_INVALID',
          message: 'Sesi refresh token sudah tidak berlaku atau dicabut.',
          retryable: false,
        });
      }

      const users = await this.db.query<UserRow[]>(
        `SELECT user_id, nim, email, full_name, password_hash, role, status, created_at
         FROM users
         WHERE user_id = ?
         LIMIT 1`,
        [session.user_id],
        conn,
      );

      if (users.length === 0 || users[0].status !== 'ACTIVE') {
        throw new AppError({
          status: HttpStatus.FORBIDDEN,
          code: 'ACCOUNT_DISABLED',
          message: 'Akun tidak aktif.',
          retryable: false,
        });
      }

      const user = users[0];
      const nowSql = toMysqlDatetime(now);

      // Revoke old refresh session
      await this.db.execute(
        `UPDATE auth_sessions SET revoked_at = ?, updated_at = ? WHERE session_id = ?`,
        [nowSql, nowSql, session.session_id],
        conn,
      );

      // Issue rotated token pair
      const newSessionId = generateUuidV7();
      const accessToken = this.tokenService.signAccessToken({
        sub: user.user_id,
        nim: user.nim,
        email: user.email,
        role: user.role,
        full_name: user.full_name,
      });
      const newRefreshToken = this.tokenService.signRefreshToken(user.user_id, newSessionId);
      const newExpiresAt = new Date(now.getTime() + this.config.jwt.refreshTtlSeconds * 1000);

      await this.db.execute(
        `INSERT INTO auth_sessions (
           session_id, user_id, refresh_token_hash, device_label, expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          newSessionId,
          user.user_id,
          sha256Hex(newRefreshToken),
          session.device_label,
          toMysqlDatetime(newExpiresAt),
          nowSql,
          nowSql,
        ],
        conn,
      );

      await this.audit.log(
        {
          actorUserId: user.user_id,
          actorRole: user.role,
          eventType: 'AUTH_REFRESH',
          entityType: 'auth_session',
          entityId: newSessionId,
          requestId,
          instanceId: this.config.instanceId,
          metadata: { replaced_session_id: session.session_id },
        },
        conn,
      );

      return {
        access_token: accessToken,
        refresh_token: newRefreshToken,
        token_type: 'Bearer',
        expires_in: this.config.jwt.accessTtlSeconds,
        user: mapUserProfile(user),
      };
    });
  }

  async logout(
    userId: string,
    userRole: string,
    refreshToken: string | undefined,
    requestId: string,
  ): Promise<{ revoked: boolean }> {
    const nowSql = toMysqlDatetime();
    if (refreshToken && refreshToken.trim()) {
      const tokenHash = sha256Hex(refreshToken.trim());
      await this.db.execute(
        `UPDATE auth_sessions
         SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
         WHERE user_id = ? AND refresh_token_hash = ?`,
        [nowSql, nowSql, userId, tokenHash],
      );
    } else {
      await this.db.execute(
        `UPDATE auth_sessions
         SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
         WHERE user_id = ? AND revoked_at IS NULL`,
        [nowSql, nowSql, userId],
      );
    }

    await this.audit.log({
      actorUserId: userId,
      actorRole: userRole,
      eventType: 'AUTH_LOGOUT',
      entityType: 'user',
      entityId: userId,
      requestId,
      instanceId: this.config.instanceId,
    });

    return { revoked: true };
  }

  async getMe(userId: string): Promise<UserProfileDto> {
    const users = await this.db.query<UserRow[]>(
      `SELECT user_id, nim, email, full_name, password_hash, role, status, created_at
       FROM users
       WHERE user_id = ?
       LIMIT 1`,
      [userId],
    );
    if (users.length === 0) {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Pengguna tidak ditemukan.',
        retryable: false,
      });
    }
    if (users[0].status !== 'ACTIVE') {
      throw new AppError({
        status: HttpStatus.FORBIDDEN,
        code: 'ACCOUNT_DISABLED',
        message: 'Akun dinonaktifkan.',
        retryable: false,
      });
    }
    return mapUserProfile(users[0]);
  }
}
