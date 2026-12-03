import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { ROOT_DIR } from './docker.mjs';

const execFileAsync = promisify(execFile);

/**
 * Reads infra/staging.env strictly in memory for test client auth/probes.
 * NEVER logs, prints, or serializes secret values.
 */
export async function loadStagingEnvMap() {
  const txt = await fs.readFile(path.join(ROOT_DIR, 'infra/staging.env'), 'utf8');
  const map = new Map();
  for (const rawLine of txt.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  return map;
}

/**
 * Parses SSH target port & destination from tailscale-server.txt strictly in memory.
 * NEVER echoes hostnames, usernames, or ports.
 */
export async function loadSshTargets() {
  const txt = await fs.readFile(path.join(ROOT_DIR, 'tailscale-server.txt'), 'utf8');
  const targets = {};
  let currentRole = null;

  for (const rawLine of txt.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const hdr = line.match(/^(VM_MASTER|VM1|VM2)\s*=/i);
    if (hdr) {
      const key = hdr[1].toUpperCase();
      currentRole = key === 'VM_MASTER' ? 'master' : key.toLowerCase();
      continue;
    }
    if (currentRole && line.startsWith('ssh ')) {
      const tokens = line.split(/\s+/);
      let port = '22';
      let dest = '';
      for (let i = 1; i < tokens.length; i += 1) {
        if (tokens[i] === '-p' && i + 1 < tokens.length) {
          port = tokens[i + 1];
          i += 1;
        } else if (tokens[i].includes('@')) {
          dest = tokens[i];
        }
      }
      if (dest) {
        targets[currentRole] = { port, dest };
      }
      currentRole = null;
    }
  }

  for (const role of ['master', 'vm1', 'vm2']) {
    if (!targets[role]) {
      throw new Error(`Missing SSH target for role '${role}' in tailscale-server.txt`);
    }
  }
  return targets;
}

function redactSecrets(text, targets, envMap) {
  let out = String(text || '');
  for (const role of Object.keys(targets || {})) {
    const t = targets[role];
    if (t?.dest) out = out.replaceAll(t.dest, `[REDACTED_${role.toUpperCase()}_SSH]`);
    if (t?.port && t.port !== '22') out = out.replaceAll(`-p ${t.port}`, '-p [PORT]');
  }
  const secretKeys = [
    'MYSQL_ROOT_PASSWORD',
    'MYSQL_CLUSTER_ADMIN_PASSWORD',
    'MYSQL_APP_PASSWORD',
    'MINIO_ROOT_USER',
    'MINIO_ROOT_PASSWORD',
    'MINIO_ACCESS_KEY',
    'MINIO_SECRET_KEY',
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'BOOTSTRAP_ADMIN_PASSWORD',
    'CLOUDFLARE_TUNNEL_TOKEN',
    'NINEROUTER_A_API_KEY',
    'NINEROUTER_B_API_KEY',
    'TELEGRAM_BOT_TOKEN',
  ];
  for (const k of secretKeys) {
    const v = envMap?.get(k);
    if (v && v.length >= 4) {
      out = out.replaceAll(v, `[REDACTED_${k}]`);
    }
  }
  return out;
}

export async function sshExec(targets, role, remoteCmd, { timeout = 90000, envMap = null } = {}) {
  const target = targets[role];
  if (!target) throw new Error(`Unknown SSH role: ${role}`);

  try {
    const { stdout, stderr } = await execFileAsync(
      'ssh',
      [
        '-p', target.port,
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        '-o', 'StrictHostKeyChecking=accept-new',
        target.dest,
        remoteCmd,
      ],
      { timeout, maxBuffer: 10 * 1024 * 1024 },
    );
    return {
      code: 0,
      stdout: redactSecrets(stdout, targets, envMap).trim(),
      stderr: redactSecrets(stderr, targets, envMap).trim(),
    };
  } catch (err) {
    const msg = redactSecrets(err.stderr || err.message || '', targets, envMap);
    throw new Error(`SSH on ${role} failed (code=${err.code ?? 1}): ${msg}`);
  }
}

export function composeFileForRole(role) {
  if (role === 'master') return 'infra/compose/vm-master.yml';
  if (role === 'vm1') return 'infra/compose/vm1.yml';
  if (role === 'vm2') return 'infra/compose/vm2.yml';
  throw new Error(`Unknown role ${role}`);
}

export async function remoteCompose(targets, role, args, opts = {}) {
  const cf = composeFileForRole(role);
  const cmd = `cd presensi-asisten && docker compose --env-file infra/staging.env -f ${cf} ${args}`;
  return sshExec(targets, role, cmd, opts);
}

export async function remoteMysqlQuery(targets, role, {
  container,
  port = 3307,
  user = 'root',
  passwordEnvKey = 'MYSQL_ROOT_PASSWORD',
  database = '',
  sql,
  envMap,
}) {
  const dbArg = database ? ` "${database}"` : '';
  const escapedSql = sql.replaceAll('"', '\\"');
  const cmd = [
    'cd presensi-asisten',
    '&& set -a && . ./infra/staging.env && set +a',
    `&& export MYSQL_PWD="$${passwordEnvKey}"`,
    `&& docker exec -e MYSQL_PWD ${container} mysql -h 127.0.0.1 -P ${port} -u ${user} --batch --raw -N${dbArg} -e "${escapedSql}"`,
  ].join(' ');
  const res = await sshExec(targets, role, cmd, { envMap });
  if (!res.stdout) return [];
  return res.stdout.split('\n').map((line) => line.split('\t'));
}

function waitLocalPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => {
        s.destroy();
        resolve();
      });
      s.once('error', () => {
        s.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for SSH tunnel on 127.0.0.1:${port}`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

export async function openSshTunnel(targets, role, localPort, remoteHost, remotePort) {
  const target = targets[role];
  if (!target) throw new Error(`Unknown SSH role: ${role}`);
  const child = spawn(
    'ssh',
    [
      '-p', target.port,
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'TCPKeepAlive=yes',
      '-L', `127.0.0.1:${localPort}:${remoteHost}:${remotePort}`,
      target.dest,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  await waitLocalPort(localPort, 15000);
  return {
    localPort,
    close: () =>
      new Promise((resolve) => {
        if (child.killed || child.exitCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve();
        }, 2000);
      }),
  };
}
