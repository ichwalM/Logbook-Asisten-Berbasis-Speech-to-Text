import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { DatabaseService } from '../db/database.service';
import { AppError } from './envelope';
import { computePayloadFingerprint, toMysqlDatetime } from './uuid';

interface IdempotencyRow extends RowDataPacket {
  operation_key: string;
  request_fingerprint: string;
  http_status: number;
  response_body: string;
  target_entity_type: string | null;
  target_id: string | null;
}

export interface IdempotentResult<T> {
  statusCode: number;
  data: T;
  replayed: boolean;
}

@Injectable()
export class IdempotencyService {
  constructor(private readonly db: DatabaseService) {}

  async execute<T>(options: {
    actorId: string;
    operation: string;
    idempotencyKey: string | undefined;
    payloadForFingerprint: unknown;
    defaultStatus?: number;
    targetEntityType?: string;
    requireKey?: boolean;
    run: (conn: PoolConnection) => Promise<{
      statusCode?: number;
      data: T;
      targetId?: string | null;
    }>;
  }): Promise<IdempotentResult<T>> {
    const key = options.idempotencyKey?.trim();
    if (!key) {
      if (options.requireKey) {
        throw new AppError({
          status: HttpStatus.BAD_REQUEST,
          code: 'IDEMPOTENCY_KEY_REQUIRED',
          message: 'Header Idempotency-Key wajib disertakan untuk operasi ini.',
          retryable: false,
        });
      }
      const res = await this.db.withTransaction((conn) => options.run(conn));
      return {
        statusCode: res.statusCode ?? options.defaultStatus ?? HttpStatus.OK,
        data: res.data,
        replayed: false,
      };
    }

    if (key.length < 8 || key.length > 128) {
      throw new AppError({
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Header Idempotency-Key harus memiliki panjang 8 sampai 128 karakter.',
        retryable: false,
      });
    }

    const operationKey = `${options.actorId}:${options.operation}:${key}`;
    const fingerprint = computePayloadFingerprint(options.payloadForFingerprint);

    // Fast path lookup
    const existing = await this.findExisting(operationKey);
    if (existing) {
      return this.resolveExisting<T>(existing, fingerprint);
    }

    try {
      return await this.db.withTransaction(async (conn) => {
        // Plain read (no FOR UPDATE) avoids InnoDB supremum gap-lock deadlocks when two
        // concurrent requests insert distinct new keys; duplicate keys are handled safely
        // by PRIMARY KEY + ER_DUP_ENTRY replay below.
        const existingInTx = await this.db.query<IdempotencyRow[]>(
          `SELECT operation_key, request_fingerprint, http_status, response_body, target_entity_type, target_id
           FROM idempotency_keys
           WHERE operation_key = ?
           LIMIT 1`,
          [operationKey],
          conn,
        );
        if (existingInTx.length > 0) {
          return this.resolveExisting<T>(existingInTx[0], fingerprint);
        }

        const outcome = await options.run(conn);
        const statusCode = outcome.statusCode ?? options.defaultStatus ?? HttpStatus.OK;
        const now = toMysqlDatetime();

        await this.db.execute(
          `INSERT INTO idempotency_keys (
             operation_key, actor_id, operation, idempotency_key,
             request_fingerprint, target_entity_type, target_id,
             http_status, response_body, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            operationKey,
            options.actorId,
            options.operation,
            key,
            fingerprint,
            options.targetEntityType ?? null,
            outcome.targetId ?? null,
            statusCode,
            JSON.stringify(outcome.data),
            now,
            now,
          ],
          conn,
        );

        return {
          statusCode,
          data: outcome.data,
          replayed: false,
        };
      });
    } catch (err: unknown) {
      const mysqlCode = (err as { code?: string })?.code;
      if (mysqlCode === 'ER_DUP_ENTRY') {
        const raced = await this.findExisting(operationKey);
        if (raced) {
          return this.resolveExisting<T>(raced, fingerprint);
        }
      }
      throw err;
    }
  }

  /**
   * Look up an already-completed idempotent request without opening a write transaction.
   * Useful before performing external I/O (such as MinIO audio upload) so retries return
   * the cached response immediately without re-uploading.
   */
  async lookupExisting<T>(
    actorId: string,
    operation: string,
    idempotencyKey: string | undefined,
    payloadForFingerprint: unknown,
  ): Promise<IdempotentResult<T> | null> {
    const key = idempotencyKey?.trim();
    if (!key) return null;
    const operationKey = `${actorId}:${operation}:${key}`;
    const existing = await this.findExisting(operationKey);
    if (!existing) return null;
    const fingerprint = computePayloadFingerprint(payloadForFingerprint);
    return this.resolveExisting<T>(existing, fingerprint);
  }

  private async findExisting(operationKey: string): Promise<IdempotencyRow | null> {
    const rows = await this.db.query<IdempotencyRow[]>(
      `SELECT operation_key, request_fingerprint, http_status, response_body, target_entity_type, target_id
       FROM idempotency_keys
       WHERE operation_key = ?
       LIMIT 1`,
      [operationKey],
    );
    return rows.length > 0 ? rows[0] : null;
  }

  private resolveExisting<T>(row: IdempotencyRow, fingerprint: string): IdempotentResult<T> {
    if (row.request_fingerprint !== fingerprint) {
      throw new AppError({
        status: HttpStatus.CONFLICT,
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Idempotency-Key sudah digunakan untuk payload yang berbeda.',
        retryable: false,
      });
    }
    const parsed =
      typeof row.response_body === 'string'
        ? (JSON.parse(row.response_body) as T)
        : (row.response_body as unknown as T);
    return {
      statusCode: row.http_status,
      data: parsed,
      replayed: true,
    };
  }
}
