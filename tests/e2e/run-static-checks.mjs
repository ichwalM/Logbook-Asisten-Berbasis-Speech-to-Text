import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT_DIR, runCmd } from './lib/docker.mjs';

const results = [];

async function check(name, fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    const elapsedMs = Date.now() - startedAt;
    results.push({ name, status: 'PASS', elapsedMs, detail });
    console.log(`[PASS] ${name} (${elapsedMs}ms)${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    results.push({ name, status: 'FAIL', elapsedMs, error: err.message });
    console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
  }
}

async function exists(relPath) {
  try {
    await fs.access(path.join(ROOT_DIR, relPath));
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // 1. Security & secret exclusion checks (NEVER read or echo infra/staging.env or tailscale-server.txt!)
  await check('security: .gitignore excludes secret files', async () => {
    const content = await fs.readFile(path.join(ROOT_DIR, '.gitignore'), 'utf8');
    const lines = content.split('\n').map((l) => l.trim());
    const requiredChecks = [
      { label: 'infra/staging.env', match: (l) => l === 'infra/staging.env' },
      { label: 'infra/staging.env.*', match: (l) => l === 'infra/staging.env.*' },
      { label: 'tailscale-server*.txt', match: (l) => l === 'tailscale-server.txt' || l === 'tailscale-server*.txt' },
      { label: '.env', match: (l) => l === '.env' },
    ];
    const missing = requiredChecks.filter((r) => !lines.some(r.match)).map((r) => r.label);
    if (missing.length > 0) {
      throw new Error(`Missing in .gitignore: ${missing.join(', ')}`);
    }
    return `Verified .gitignore covers ${requiredChecks.map((r) => r.label).join(', ')}`;
  });

  await check('security: .env.example and infra/staging.env.example exist with placeholders only', async () => {
    const files = ['.env.example', 'infra/staging.env.example'];
    for (const f of files) {
      if (!(await exists(f))) {
        throw new Error(`Missing template file: ${f}`);
      }
      const txt = await fs.readFile(path.join(ROOT_DIR, f), 'utf8');
      // Basic heuristic checks for accidentally committed real tokens
      const suspiciousPatterns = [
        /eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}/, // real JWT / cloudflared token
        /sk-[A-Za-z0-9]{20,}/, // live API key
        /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/, // real Telegram bot token
      ];
      for (const re of suspiciousPatterns) {
        if (re.test(txt)) {
          throw new Error(`Potential real secret pattern detected in ${f}`);
        }
      }
    }
    return 'Both example templates present and clean of secret token patterns';
  });

  await check('security: deploy.sh syntax and rsync secret exclusion (--local-preview)', async () => {
    if (!(await exists('deploy.sh'))) {
      throw new Error('Missing deploy.sh');
    }
    const syntax = await runCmd('bash', ['-n', 'deploy.sh']);
    if (syntax.code !== 0) {
      throw new Error(`bash -n deploy.sh failed: ${syntax.stderr}`);
    }
    const scriptText = await fs.readFile(path.join(ROOT_DIR, 'deploy.sh'), 'utf8');
    for (const excluded of ['infra/staging.env', 'infra/staging.env.*']) {
      if (!scriptText.includes(excluded)) {
        throw new Error(`deploy.sh does not explicitly exclude ${excluded}`);
      }
    }
    if (!scriptText.includes('tailscale-server.txt') && !scriptText.includes('tailscale-server*.txt')) {
      throw new Error('deploy.sh does not explicitly exclude tailscale-server*.txt');
    }
    // Execute actual local-preview dry-run sync (safe, no network transfer) to confirm exclusions
    const dryRun = await runCmd('bash', ['./deploy.sh', 'sync', 'all', '--dry-run', '--local-preview']);
    if (dryRun.code !== 0) {
      throw new Error(`deploy.sh sync all --dry-run --local-preview failed: ${dryRun.stderr || dryRun.stdout}`);
    }
    const dryLines = `${dryRun.stdout}\n${dryRun.stderr}`.split('\n');
    // Ensure no secret file appears as a transferred item in rsync itemized output
    const transferredPaths = dryLines
      .filter((l) => /^[<>ch.*][fdLDs]/.test(l))
      .map((l) => l.replace(/^\S+\s+/, '').trim());
    for (const secretFile of ['infra/staging.env', 'infra/staging.env copy.example', 'tailscale-server.txt', '.env']) {
      if (transferredPaths.includes(secretFile)) {
        throw new Error(`Dry-run rsync transfer list unexpectedly includes ${secretFile}`);
      }
    }
    return `bash -n passed; deploy.sh sync all --dry-run --local-preview excludes infra/staging.env, per-VM env copies & tailscale-server.txt`;
  });

  // 2. Docker Compose config validation
  const composeFiles = [
    'docker-compose.local.yml',
    'infra/compose/vm-master.yml',
    'infra/compose/vm1.yml',
    'infra/compose/vm2.yml',
    'infra/compose/test-innodb-cluster.yml',
  ];
  for (const cf of composeFiles) {
    await check(`compose config: ${cf}`, async () => {
      if (!(await exists(cf))) {
        throw new Error(`File not found: ${cf}`);
      }
      const envArgs = cf.startsWith('infra/compose/') && (await exists('infra/staging.env.example'))
        ? ['--env-file', 'infra/staging.env.example']
        : [];
      const res = await runCmd('docker', ['compose', ...envArgs, '-f', cf, 'config', '--quiet']);
      if (res.code !== 0) {
        throw new Error(res.stderr || res.stdout || `exit ${res.code}`);
      }
      return 'valid';
    });
  }

  // 3. Backend build + tests
  await check('apps/api: npm run build', async () => {
    const res = await runCmd('npm', ['run', 'build'], { cwd: path.join(ROOT_DIR, 'apps/api') });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    return 'build succeeded';
  });

  await check('apps/api: npm test', async () => {
    const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'apps/api') });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    const summaryLine = (res.stdout + '\n' + res.stderr)
      .split('\n')
      .filter((l) => /pass|tests|suites/i.test(l))
      .slice(-3)
      .join(' | ');
    return summaryLine || 'tests passed';
  });

  // 4. Worker build + tests
  await check('apps/worker: npm run build', async () => {
    const res = await runCmd('npm', ['run', 'build'], { cwd: path.join(ROOT_DIR, 'apps/worker') });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    return 'build succeeded';
  });

  await check('apps/worker: npm test', async () => {
    const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'apps/worker') });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    const summaryLine = (res.stdout + '\n' + res.stderr)
      .split('\n')
      .filter((l) => /pass|tests|suites/i.test(l))
      .slice(-3)
      .join(' | ');
    return summaryLine || 'tests passed';
  });

  // 5. Admin Web build + tests
  await check('apps/admin_web: npm run build', async () => {
    const res = await runCmd('npm', ['run', 'build'], { cwd: path.join(ROOT_DIR, 'apps/admin_web') });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    const distOk = await exists('apps/admin_web/dist/index.html');
    if (!distOk) throw new Error('apps/admin_web/dist/index.html missing after build');
    return 'dist/index.html generated';
  });

  await check('apps/admin_web: npm test', async () => {
    const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'apps/admin_web') });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    return 'admin_web tests passed';
  });

  // 6. Infra helper service tests (monitor & mock-9router)
  if (await exists('infra/monitor/package.json')) {
    await check('infra/monitor: npm test', async () => {
      const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'infra/monitor') });
      if (res.code !== 0) throw new Error(res.stderr || res.stdout);
      return 'monitor tests passed';
    });
  }

  if (await exists('infra/mock-9router/package.json')) {
    await check('infra/mock-9router: npm test', async () => {
      const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'infra/mock-9router') });
      if (res.code !== 0) throw new Error(res.stderr || res.stdout);
      return 'mock-9router tests passed';
    });
  }

  // 7. Flutter analyze & test
  await check('apps/mobile_flutter: flutter analyze', async () => {
    const res = await runCmd('flutter', ['analyze', '--no-fatal-infos', '--no-fatal-warnings'], {
      cwd: path.join(ROOT_DIR, 'apps/mobile_flutter'),
    });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    const lastLine = res.stdout.split('\n').filter(Boolean).slice(-1)[0] || 'analyzed';
    return lastLine;
  });

  await check('apps/mobile_flutter: flutter test', async () => {
    const res = await runCmd('flutter', ['test'], {
      cwd: path.join(ROOT_DIR, 'apps/mobile_flutter'),
    });
    if (res.code !== 0) throw new Error(res.stderr || res.stdout);
    const lastLine = res.stdout.split('\n').filter(Boolean).slice(-1)[0] || 'passed';
    return lastLine;
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  console.log(`\nStatic checks summary: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed.`);
  await fs.writeFile(
    path.join(ROOT_DIR, 'tests/e2e/static-checks-result.json'),
    JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2),
  );
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
