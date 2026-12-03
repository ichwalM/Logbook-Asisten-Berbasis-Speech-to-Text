import { Injectable, HttpStatus } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { AppConfig } from '../common/config';
import { AppError } from '../common/envelope';

export interface AccessTokenPayload {
  sub: string;
  nim: string;
  email: string;
  role: string;
  full_name: string;
  type: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  type: 'refresh';
}

@Injectable()
export class TokenService {
  constructor(private readonly config: AppConfig) {}

  async hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, 10);
  }

  async verifyPassword(plain: string, hash: string): Promise<boolean> {
    return bcrypt.compare(plain, hash);
  }

  signAccessToken(payload: Omit<AccessTokenPayload, 'type'>): string {
    return jwt.sign({ ...payload, type: 'access' }, this.config.jwt.accessSecret, {
      expiresIn: this.config.jwt.accessTtlSeconds,
    });
  }

  signRefreshToken(userId: string, jti: string): string {
    return jwt.sign({ sub: userId, jti, type: 'refresh' }, this.config.jwt.refreshSecret, {
      expiresIn: this.config.jwt.refreshTtlSeconds,
    });
  }

  verifyAccessToken(token: string): AccessTokenPayload {
    try {
      const decoded = jwt.verify(token, this.config.jwt.accessSecret) as AccessTokenPayload;
      if (!decoded || decoded.type !== 'access' || !decoded.sub) {
        throw new Error('Invalid token type');
      }
      return decoded;
    } catch {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Token akses tidak valid atau telah kedaluwarsa.',
        retryable: false,
      });
    }
  }

  verifyRefreshToken(token: string): RefreshTokenPayload {
    try {
      const decoded = jwt.verify(token, this.config.jwt.refreshSecret) as RefreshTokenPayload;
      if (!decoded || decoded.type !== 'refresh' || !decoded.sub || !decoded.jti) {
        throw new Error('Invalid refresh token');
      }
      return decoded;
    } catch {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Refresh token tidak valid atau telah kedaluwarsa.',
        retryable: false,
      });
    }
  }
}
