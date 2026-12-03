import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AppError } from '../common/envelope';
import { AccessTokenPayload, TokenService } from './token.service';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

export interface AuthenticatedRequest extends Request {
  user?: AccessTokenPayload;
  requestId?: string;
}

export function normalizeRole(role: string): 'ASSISTANT' | 'ADMIN' {
  const upper = (role || '').trim().toUpperCase();
  if (upper === 'ADMIN') return 'ADMIN';
  if (upper === 'ASSISTANT' || upper === 'ASISTEN') return 'ASSISTANT';
  throw new AppError({
    status: HttpStatus.BAD_REQUEST,
    code: 'VALIDATION_ERROR',
    message: `Role tidak valid: ${role}. Gunakan ASSISTANT atau ADMIN.`,
    retryable: false,
  });
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly tokenService: TokenService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Header Authorization Bearer wajib disertakan.',
        retryable: false,
      });
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      throw new AppError({
        status: HttpStatus.UNAUTHORIZED,
        code: 'AUTH_INVALID',
        message: 'Token akses kosong.',
        retryable: false,
      });
    }
    req.user = this.tokenService.verifyAccessToken(token);
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) {
      return true;
    }
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userRole = (req.user?.role || '').toUpperCase();
    const normalizedUserRole = userRole === 'ASISTEN' ? 'ASSISTANT' : userRole;
    const allowed = required.map((r) => (r.toUpperCase() === 'ASISTEN' ? 'ASSISTANT' : r.toUpperCase()));
    if (!allowed.includes(normalizedUserRole)) {
      throw new AppError({
        status: HttpStatus.FORBIDDEN,
        code: 'FORBIDDEN',
        message: 'Anda tidak memiliki izin untuk mengakses resource ini.',
        retryable: false,
      });
    }
    return true;
  }
}
