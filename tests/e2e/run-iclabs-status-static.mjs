import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT_DIR, runCmd } from './lib/docker.mjs';
import {
  STATUS_V1_COMPONENT_IDS,
  assertValidStatusV1Response,
  parseTelegramIncidentNotification,
} from './lib/status-v1.mjs';

const results = [];

async function check(name, fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    const elapsedMs = Date.now() - startedAt;
    results.push({ name, status: 'PASS', elapsedMs, detail: detail || '' });
    console.log(`[PASS] ${name} (${elapsedMs}ms)${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    results.push({ name, status: 'FAIL', elapsedMs, error: err.message });
    console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
  }
}

async function main() {
  // 1. Security hygiene: .gitignore & deploy.sh exclude account.md + secrets
  await check('security: .gitignore excludes account.md and secret files', async () => {
    const gitignore = await fs.readFile(path.join(ROOT_DIR, '.gitignore'), 'utf8');
    for (const pattern of ['account.md', 'infra/staging.env', 'tailscale-server']) {
      assert.ok(gitignore.includes(pattern), `.gitignore missing required secret pattern '${pattern}'`);
    }
    return 'Verified .gitignore covers account.md, infra/staging.env, tailscale-server*';
  });

  await check('security: deploy.sh dry-run excludes account.md, staging.env & tailscale-server.txt', async () => {
    const syntax = await runCmd('bash', ['-n', 'deploy.sh']);
    assert.equal(syntax.code, 0, syntax.stderr);
    const preview = await runCmd('bash', ['deploy.sh', 'sync', 'all', '--dry-run', '--local-preview']);
    assert.equal(preview.code, 0, `${preview.stdout}\n${preview.stderr}`);
    const out = `${preview.stdout}\n${preview.stderr}`;
    for (const forbidden of ['account.md', 'infra/staging.env', 'tailscale-server.txt']) {
      const matched = out
        .split('\n')
        .some((line) => {
          if (line.includes('--exclude')) return false;
          const fileToken = line.trim().split(/\s+/).slice(-1)[0] || '';
          return fileToken === forbidden || fileToken.endsWith(`/${forbidden}`);
        });
      assert.equal(matched, false, `deploy.sh dry-run output unexpectedly included '${forbidden}'`);
    }
    return 'bash -n & --dry-run --local-preview exclude account.md, infra/staging.env & tailscale-server.txt';
  });

  // 2. Self-test strict /status/v1 schema allowlist & Telegram parser
  await check('contract: strict /status/v1 allowlist & Telegram parser self-tests', async () => {
    const now = new Date().toISOString();
    const validBody = {
      updatedAt: now,
      components: STATUS_V1_COMPONENT_IDS.map((id) => ({
        id,
        status: id === 'vm-router-a' || id === 'vm-router-b' ? 'UNMONITORED' : 'UP',
        checkedAt: id === 'vm-router-a' || id === 'vm-router-b' ? null : now,
      })),
    };
    const byId = assertValidStatusV1Response({
      status: 200,
      headers: { 'cache-control': 'no-store' },
      body: validBody,
    });
    assert.equal(byId.size, 26);

    // Must reject extra fields
    assert.throws(() =>
      assertValidStatusV1Response({
        status: 200,
        headers: { 'cache-control': 'no-store' },
        body: { ...validBody, debugUrl: 'http://internal' },
      }),
    );

    // Must reject extra component fields / raw errors
    assert.throws(() =>
      assertValidStatusV1Response({
        status: 200,
        headers: { 'cache-control': 'no-store' },
        body: {
          updatedAt: now,
          components: validBody.components.map((c) => (c.id === 'api-1' ? { ...c, error: 'ECONNREFUSED' } : c)),
        },
      }),
    );

    // Must reject missing Cache-Control: no-store
    assert.throws(() =>
      assertValidStatusV1Response({
        status: 200,
        headers: { 'cache-control': 'public, max-age=60' },
        body: validBody,
      }),
    );

    const parsedAlert = parseTelegramIncidentNotification(
      '🔴 GANGGUAN — worker-2\nWaktu: 2026-12-03 09:00:00 WITA\nID Insiden: INC-20261203-001\nDampak: Transkripsi melambat\nStatus: https://staging.farming403.my.id/#arsitektur',
    );
    assert.equal(parsedAlert.kind, 'ALERT');
    assert.equal(parsedAlert.incidentId, 'INC-20261203-001');
    assert.equal(parsedAlert.hasWita, true);
    assert.equal(parsedAlert.hasArchLink, true);
    assert.equal(parsedAlert.hasImpact, true);

    const parsedRec = parseTelegramIncidentNotification(
      '🟢 PULIH — worker-2\nWaktu: 2026-12-03 09:02:00 WITA\nID Insiden: INC-20261203-001\nDurasi: 120 detik\nDampak: Layanan normal kembali\nStatus: https://staging.farming403.my.id/#arsitektur',
    );
    assert.equal(parsedRec.kind, 'RECOVERY');
    assert.equal(parsedRec.incidentId, 'INC-20261203-001');
    assert.equal(parsedRec.hasDuration, true);
    return '26-ID allowlist, no-store, URL/error leak rejection, and Telegram parser verified';
  });

  // 3. Docker Compose configs
  for (const composeFile of [
    'docker-compose.local.yml',
    'infra/compose/vm-master.yml',
    'infra/compose/vm1.yml',
    'infra/compose/vm2.yml',
    'infra/compose/test-innodb-cluster.yml',
  ]) {
    await check(`compose config: ${composeFile}`, async () => {
      const envArgs = composeFile.includes('vm') ? ['--env-file', 'infra/staging.env.example'] : [];
      const res = await runCmd('docker', ['compose', ...envArgs, '-f', composeFile, 'config', '-q']);
      assert.equal(res.code, 0, res.stderr || res.stdout);
      return 'valid';
    });
  }

  // 4. Frontend (apps/admin_web): typecheck, test, build
  await check('apps/admin_web: npm run typecheck', async () => {
    const res = await runCmd('npm', ['run', 'typecheck'], { cwd: path.join(ROOT_DIR, 'apps/admin_web') });
    assert.equal(res.code, 0, `${res.stdout}\n${res.stderr}`);
    return 'typecheck passed';
  });

  await check('apps/admin_web: npm test', async () => {
    const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'apps/admin_web') });
    assert.equal(res.code, 0, `${res.stdout}\n${res.stderr}`);
    const summary = res.stdout.split('\n').filter((l) => /pass|fail|Tests|Test Files/i.test(l)).slice(-4).join(' | ');
    return summary || 'tests passed';
  });

  await check('apps/admin_web: npm run build', async () => {
    const res = await runCmd('npm', ['run', 'build'], { cwd: path.join(ROOT_DIR, 'apps/admin_web') });
    assert.equal(res.code, 0, `${res.stdout}\n${res.stderr}`);
    const stat = await fs.stat(path.join(ROOT_DIR, 'apps/admin_web/dist/index.html'));
    assert.ok(stat.size > 0);
    return 'dist/index.html built';
  });

  // 5. Monitor (infra/monitor): npm test
  await check('infra/monitor: npm test', async () => {
    const res = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'infra/monitor') });
    assert.equal(res.code, 0, `${res.stdout}\n${res.stderr}`);
    const summary = res.stdout.split('\n').filter((l) => /tests|pass|fail/i.test(l)).slice(-4).join(' | ');
    return summary || 'monitor tests passed';
  });

  // 6. Worker (apps/worker): typecheck, build, test
  await check('apps/worker: npm run typecheck && npm run build && npm test', async () => {
    for (const script of ['typecheck', 'build', 'test']) {
      const res = await runCmd('npm', ['run', script], { cwd: path.join(ROOT_DIR, 'apps/worker') });
      assert.equal(res.code, 0, `worker ${script} failed: ${res.stdout}\n${res.stderr}`);
    }
    return 'worker typecheck + build + test passed';
  });

  // 7. Optional screenshot existence & PNG header verification (--screenshots=p1,p2,...)
  const ssArg = process.argv.find((a) => a.startsWith('--screenshots='))?.slice('--screenshots='.length)
    || process.env.ICLABS_SCREENSHOTS
    || '';
  if (ssArg) {
    await check('frontend screenshots: 6 desktop+mobile PNGs exist and valid', async () => {
      const paths = ssArg.split(',').map((p) => p.trim()).filter(Boolean);
      assert.equal(paths.length, 6, `Expected 6 screenshot paths, got ${paths.length}`);
      const sizes = [];
      for (const p of paths) {
        const buf = await fs.readFile(p);
        assert.ok(buf.length > 5000, `Screenshot too small (${buf.length}B): ${p}`);
        assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47', `Not a valid PNG: ${p}`);
        sizes.push(`${path.basename(p)}=${Math.round(buf.length / 1024)}KB`);
      }
      return sizes.join(', ');
    });
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nICLABS status static checks summary: ${passed}/${results.length} passed, ${failed} failed.`);
  await fs.writeFile(
    path.join(ROOT_DIR, 'tests/e2e/iclabs-status-static-result.json'),
    JSON.stringify({ finishedAt: new Date().toISOString(), passed, failed, results }, null, 2),
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
