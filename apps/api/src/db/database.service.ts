import { Injectable, OnModuleDestroy } from '@nestjs/common';
import mysql, { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { AppConfig } from '../common/config';

export type QueryExecutor = Pick<PoolConnection, 'query' | 'execute'>;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(private readonly config: AppConfig) {
    this.pool = mysql.createPool({
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
      database: config.db.database,
      waitForConnections: true,
      connectionLimit: config.db.connectionLimit,
      queueLimit: 0,
      timezone: 'Z',
      dateStrings: true,
      charset: 'utf8mb4',
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
    });
  }

  getPool(): Pool {
    return this.pool;
  }

  async query<T extends RowDataPacket[]>(
    sql: string,
    params: unknown[] = [],
    conn?: QueryExecutor,
  ): Promise<T> {
    const executor = conn ?? this.pool;
    const [rows] = await executor.query<T>(sql, params);
    return rows;
  }

  async execute(
    sql: string,
    params: unknown[] = [],
    conn?: QueryExecutor,
  ): Promise<ResultSetHeader> {
    const executor = conn ?? this.pool;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [result] = await executor.execute<ResultSetHeader>(sql, params as any[]);
    return result;
  }

  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>, maxRetries = 3): Promise<T> {
    let attempt = 0;
    while (true) {
      attempt += 1;
      const conn = await this.pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
      } catch (err) {
        try {
          await conn.rollback();
        } catch {
          // Ignore rollback failure on broken connection
        }
        const code = (err as { code?: string })?.code;
        if (code === 'ER_LOCK_DEADLOCK' && attempt < maxRetries) {
          const delayMs = 25 * attempt + Math.floor(Math.random() * 25);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        throw err;
      } finally {
        conn.release();
      }
    }
  }

  async healthCheck(): Promise<{ ok: boolean; latency_ms: number; error?: string }> {
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1 AS ok');
      return { ok: true, latency_ms: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latency_ms: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
