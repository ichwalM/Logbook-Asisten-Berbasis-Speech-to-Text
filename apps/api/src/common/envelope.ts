import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { generateUuidV7 } from './uuid';

export interface ResponseMeta {
  request_id: string;
  server_time: string;
  instance_id: string;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta: ResponseMeta;
}

export interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
  meta: ResponseMeta;
}

export class AppError extends HttpException {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(options: {
    status: HttpStatus | number;
    code: string;
    message: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  }) {
    super(options.message, options.status);
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
  }
}

export function getRequestId(req: Request | undefined): string {
  const existing = (req as Request & { requestId?: string })?.requestId;
  if (existing) return existing;
  const headerId = req?.headers?.['x-request-id'];
  const id = typeof headerId === 'string' && headerId.trim() ? headerId.trim() : generateUuidV7();
  if (req) {
    (req as Request & { requestId?: string }).requestId = id;
  }
  return id;
}

export function buildMeta(req: Request | undefined, instanceId: string): ResponseMeta {
  return {
    request_id: getRequestId(req),
    server_time: new Date().toISOString(),
    instance_id: instanceId,
  };
}

export function okEnvelope<T>(
  data: T,
  req: Request | undefined,
  instanceId: string,
): SuccessEnvelope<T> {
  return {
    success: true,
    data,
    meta: buildMeta(req, instanceId),
  };
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly instanceId: string) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    const meta = buildMeta(req, this.instanceId);

    res.setHeader('X-Request-Id', meta.request_id);
    res.setHeader('X-Instance-Id', this.instanceId);

    if (exception instanceof AppError) {
      const body: ErrorEnvelope = {
        success: false,
        error: {
          code: exception.code,
          message: exception.message,
          retryable: exception.retryable,
          ...(exception.details ? { details: exception.details } : {}),
        },
        meta,
      };
      res.status(exception.getStatus()).json(body);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();
      let message = exception.message;
      let code =
        status === HttpStatus.PAYLOAD_TOO_LARGE
          ? 'AUDIO_TOO_LARGE'
          : status === HttpStatus.NOT_FOUND
            ? 'NOT_FOUND'
            : status === HttpStatus.BAD_REQUEST
              ? 'VALIDATION_ERROR'
              : `HTTP_${status}`;
      let details: Record<string, unknown> | undefined;
      if (typeof raw === 'object' && raw !== null) {
        const obj = raw as Record<string, unknown>;
        if (typeof obj.message === 'string') message = obj.message;
        else if (Array.isArray(obj.message)) message = obj.message.join('; ');
        if (typeof obj.code === 'string') code = obj.code;
        if (obj.details && typeof obj.details === 'object') {
          details = obj.details as Record<string, unknown>;
        }
      }
      const body: ErrorEnvelope = {
        success: false,
        error: {
          code,
          message,
          retryable: status >= 500 || status === 429,
          ...(details ? { details } : {}),
        },
        meta,
      };
      res.status(status).json(body);
      return;
    }

    // Handle Multer file size limit errors cleanly
    const multerErr = exception as { code?: string; name?: string; message?: string };
    if (multerErr?.code === 'LIMIT_FILE_SIZE') {
      const body: ErrorEnvelope = {
        success: false,
        error: {
          code: 'AUDIO_TOO_LARGE',
          message: 'Ukuran berkas audio melebihi batas maksimal 15 MB.',
          retryable: false,
        },
        meta,
      };
      res.status(HttpStatus.PAYLOAD_TOO_LARGE).json(body);
      return;
    }

    // Detect MySQL transient / cluster quorum loss / read-only errors
    const mysqlTransientCodes = new Set([
      'ECONNREFUSED',
      'PROTOCOL_CONNECTION_LOST',
      'ER_OPTION_PREVENTS_STATEMENT',
      'ER_LOCK_WAIT_TIMEOUT',
      'ER_LOCK_DEADLOCK',
      'ETIMEDOUT',
      'ECONNRESET',
      'ENOTFOUND',
    ]);

    if (multerErr?.code && mysqlTransientCodes.has(multerErr.code)) {
      const body: ErrorEnvelope = {
        success: false,
        error: {
          code: 'DB_UNAVAILABLE',
          message: 'Database sementara tidak tersedia atau sedang failover. Silakan coba lagi.',
          retryable: true,
          details: { db_code: multerErr.code },
        },
        meta,
      };
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json(body);
      return;
    }

    // eslint-disable-next-line no-console
    console.error('[GlobalExceptionFilter] Unhandled error:', exception);
    const body: ErrorEnvelope = {
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Terjadi kesalahan internal pada server.',
        retryable: true,
      },
      meta,
    };
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(body);
  }
}
