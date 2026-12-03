import mysql, { RowDataPacket } from 'mysql2/promise';
import { TokenService } from '../auth/token.service';
import { AppConfig, loadConfig } from '../common/config';
import { generateUuidV7, toMysqlDatetime } from '../common/uuid';

export interface BootstrapAdminInput {
  email: string;
  password: string;
  fullName?: string;
  nim?: string;
  resetPassword?: boolean;
}

export interface BootstrapAdminResult {
  action: 'created' | 'unchanged' | 'updated';
  userId: string;
  email: string;
  nim: string;
  role: 'ADMIN';
  status: 'ACTIVE';
}

export interface BootstrapDbConnection {
  query: <T extends RowDataPacket[]>(sql: string, params?: unknown[]) => Promise<[T, unknown]>;
  execute: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>;
}

interface ExistingAdminRow extends RowDataPacket {
  user_id: string;
  nim: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: 'ASSISTANT' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
}

/**
 * Idempotently ensures the initial ADMIN account exists in MySQL using the exact
 * same bcrypt password hasher as AuthService. Never prints or logs password values.
 */
export async function bootstrapAdmin(
  conn: BootstrapDbConnection,
  tokenService: TokenService,
  input: BootstrapAdminInput,
): Promise<BootstrapAdminResult> {
  const email = (input.email || '').trim().toLowerCase();
  const password = input.password || '';
  const fullName = (input.fullName || 'Administrator Lab').trim();
  const requestedNim = (input.nim || 'ADM0001').trim();

  if (!email || !email.includes('@') || email.length > 191) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL is required and must be a valid email address.');
  }
  if (password.length < 8) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD is required and must be at least 8 characters.');
  }
  if (fullName.length < 2 || fullName.length > 120) {
    throw new Error('BOOTSTRAP_ADMIN_NAME must be between 2 and 120 characters.');
  }
  if (requestedNim.length < 3 || requestedNim.length > 32) {
    throw new Error('BOOTSTRAP_ADMIN_NIM must be between 3 and 32 characters.');
  }

  const [existingRows] = await conn.query<ExistingAdminRow[]>(
    `SELECT user_id, nim, email, full_name, password_hash, role, status
     FROM users
     WHERE LOWER(email) = LOWER(?)
     LIMIT 1`,
    [email],
  );

  const nowSql = toMysqlDatetime();

  if (existingRows.length > 0) {
    const existing = existingRows[0];
    const needsRoleOrStatusUpdate = existing.role !== 'ADMIN' || existing.status !== 'ACTIVE';
    const needsPasswordReset = Boolean(input.resetPassword);

    if (!needsRoleOrStatusUpdate && !needsPasswordReset) {
      return {
        action: 'unchanged',
        userId: existing.user_id,
        email: existing.email,
        nim: existing.nim,
        role: 'ADMIN',
        status: 'ACTIVE',
      };
    }

    const updates: string[] = ["role = 'ADMIN'", "status = 'ACTIVE'", 'updated_at = ?'];
    const params: unknown[] = [nowSql];

    if (needsPasswordReset) {
      const newHash = await tokenService.hashPassword(password);
      updates.unshift('password_hash = ?');
      params.unshift(newHash);
    }

    params.push(existing.user_id);
    await conn.execute(`UPDATE users SET ${updates.join(', ')} WHERE user_id = ?`, params);

    await conn.execute(
      `INSERT INTO audit_logs (
         audit_id, actor_user_id, actor_role, event_type, entity_type, entity_id,
         instance_id, metadata_json, created_at
       ) VALUES (?, NULL, 'SYSTEM', 'BOOTSTRAP_ADMIN_UPDATED', 'user', ?, 'bootstrap-cli', ?, ?)`,
      [
        generateUuidV7(),
        existing.user_id,
        JSON.stringify({
          email: existing.email,
          role_or_status_repaired: needsRoleOrStatusUpdate,
          password_reset: needsPasswordReset,
        }),
        nowSql,
      ],
    );

    return {
      action: 'updated',
      userId: existing.user_id,
      email: existing.email,
      nim: existing.nim,
      role: 'ADMIN',
      status: 'ACTIVE',
    };
  }

  // Ensure NIM does not collide with another pre-existing account
  let finalNim = requestedNim;
  const [nimRows] = await conn.query<RowDataPacket[]>(
    `SELECT user_id FROM users WHERE nim = ? LIMIT 1`,
    [finalNim],
  );
  if (nimRows.length > 0) {
    finalNim = `${requestedNim.slice(0, 23)}-${generateUuidV7().slice(-8)}`;
  }

  const userId = generateUuidV7();
  const passwordHash = await tokenService.hashPassword(password);

  await conn.execute(
    `INSERT INTO users (
       user_id, nim, email, full_name, password_hash, role, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'ADMIN', 'ACTIVE', ?, ?)`,
    [userId, finalNim, email, fullName, passwordHash, nowSql, nowSql],
  );

  await conn.execute(
    `INSERT INTO audit_logs (
       audit_id, actor_user_id, actor_role, event_type, entity_type, entity_id,
       instance_id, metadata_json, created_at
     ) VALUES (?, NULL, 'SYSTEM', 'BOOTSTRAP_ADMIN_CREATED', 'user', ?, 'bootstrap-cli', ?, ?)`,
    [
      generateUuidV7(),
      userId,
      JSON.stringify({ email, nim: finalNim, role: 'ADMIN' }),
      nowSql,
    ],
  );

  return {
    action: 'created',
    userId,
    email,
    nim: finalNim,
    role: 'ADMIN',
    status: 'ACTIVE',
  };
}

async function runCli(cfg: AppConfig = loadConfig()): Promise<void> {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL || '';
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
  const fullName = process.env.BOOTSTRAP_ADMIN_NAME || 'Administrator Lab';
  const nim = process.env.BOOTSTRAP_ADMIN_NIM || 'ADM0001';
  const resetPassword = process.env.BOOTSTRAP_ADMIN_RESET_PASSWORD === 'true';

  if (!email.trim() || !password) {
    throw new Error(
      'Missing required environment variables: BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD.',
    );
  }

  const connection = await mysql.createConnection({
    host: cfg.db.host,
    port: cfg.db.port,
    user: cfg.db.user,
    password: cfg.db.password,
    database: cfg.db.database,
    timezone: 'Z',
    charset: 'utf8mb4',
  });

  try {
    const tokenService = new TokenService(cfg);
    const result = await bootstrapAdmin(connection as unknown as BootstrapDbConnection, tokenService, {
      email,
      password,
      fullName,
      nim,
      resetPassword,
    });

    // Deliberately log ONLY non-sensitive metadata (NEVER password or hash)
    // eslint-disable-next-line no-console
    console.log(
      `[bootstrap-admin] ${result.action.toUpperCase()} admin user_id=${result.userId} email=${result.email} nim=${result.nim} role=${result.role} status=${result.status}`,
    );
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[bootstrap-admin] Failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
