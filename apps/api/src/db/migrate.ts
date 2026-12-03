import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import { loadConfig } from '../common/config';

async function runMigrations(): Promise<void> {
  const cfg = loadConfig();
  const migrationsPath = path.resolve(__dirname, '..', '..', cfg.migrationsDir);

  if (!fs.existsSync(migrationsPath)) {
    throw new Error(`Migrations directory not found: ${migrationsPath}`);
  }

  const connection = await mysql.createConnection({
    host: cfg.db.host,
    port: cfg.db.port,
    user: cfg.db.user,
    password: cfg.db.password,
    database: cfg.db.database,
    multipleStatements: true,
    timezone: 'Z',
    charset: 'utf8mb4',
  });

  try {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(128) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const [appliedRows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT version FROM schema_migrations',
    );
    const applied = new Set(appliedRows.map((r) => String(r.version)));

    const files = fs
      .readdirSync(migrationsPath)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        // eslint-disable-next-line no-console
        console.log(`[migrate] Skipping already applied migration: ${file}`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsPath, file), 'utf8');
      // eslint-disable-next-line no-console
      console.log(`[migrate] Applying migration: ${file}`);
      await connection.query(sql);
      await connection.execute('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
      // eslint-disable-next-line no-console
      console.log(`[migrate] Applied: ${file}`);
    }
    // eslint-disable-next-line no-console
    console.log('[migrate] All migrations up to date.');
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  runMigrations().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[migrate] Failed:', err);
    process.exit(1);
  });
}

export { runMigrations };
