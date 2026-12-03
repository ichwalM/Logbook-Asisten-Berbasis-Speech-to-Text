import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const ROOT_DIR = process.env.E2E_ROOT_DIR || '/home/ichwal/Desktop/Sistem-Terdistribusi';
export const COMPOSE_FILE = process.env.E2E_COMPOSE_FILE || 'docker-compose.local.yml';

export async function runCmd(cmd, args = [], opts = {}) {
  const { cwd = ROOT_DIR, env = process.env, timeout = 120000 } = opts;
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      env,
      timeout,
      maxBuffer: 20 * 1024 * 1024,
    });
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: (err.stdout || '').trim(),
      stderr: (err.stderr || err.message || '').trim(),
    };
  }
}

export async function compose(args, opts = {}) {
  return runCmd('docker', ['compose', '-f', COMPOSE_FILE, ...args], opts);
}

export async function composeMust(args, opts = {}) {
  const res = await compose(args, opts);
  if (res.code !== 0) {
    throw new Error(`docker compose ${args.join(' ')} failed (code=${res.code}): ${res.stderr || res.stdout}`);
  }
  return res;
}

export async function mysqlQuery(sql, {
  service = process.env.E2E_MYSQL_SERVICE || 'mysql',
  user = process.env.E2E_MYSQL_USER || 'root',
  password = process.env.E2E_MYSQL_PASSWORD || 'local_root_pass',
  database = process.env.E2E_MYSQL_DATABASE || 'presensi_asisten',
} = {}) {
  const res = await composeMust([
    'exec', '-T',
    '-e', `MYSQL_PWD=${password}`,
    service,
    'mysql', '-u', user, '-D', database, '--batch', '--raw', '-N', '-e', sql,
  ]);
  if (!res.stdout) return [];
  return res.stdout.split('\n').map((line) => line.split('\t'));
}

export async function mysqlExec(sql, opts = {}) {
  const {
    service = process.env.E2E_MYSQL_SERVICE || 'mysql',
    user = process.env.E2E_MYSQL_USER || 'root',
    password = process.env.E2E_MYSQL_PASSWORD || 'local_root_pass',
    database = process.env.E2E_MYSQL_DATABASE || 'presensi_asisten',
  } = opts;
  return composeMust([
    'exec', '-T',
    '-e', `MYSQL_PWD=${password}`,
    service,
    'mysql', '-u', user, '-D', database, '-e', sql,
  ]);
}

export async function minioObjectSha256(service, bucket, objectKey, {
  dataDir = '/data',
} = {}) {
  // Check object file inside MinIO container or via mc/stat if available.
  // MinIO stores objects under /data/<bucket>/<objectKey>/xl.meta or direct depending on mode;
  // prefer using curl/s3 API or mc from host/container so it works regardless of MinIO xl.meta layout.
  const res = await compose([
    'exec', '-T', service,
    'sh', '-c',
    `if command -v mc >/dev/null 2>&1; then mc cat local/${bucket}/${objectKey} | sha256sum | awk '{print $1}'; else echo "__NO_MC__"; fi`,
  ]);
  return res;
}
