import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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

async function main() {
  // 1. Verify infra/staging.env chmod 600, required keys populated, and safe Stage 3 non-secret defaults
  await check('staging.env: mode 600, all required keys populated, MONITOR_DRY_RUN=true & non-secret Stage 3 defaults', async () => {
    const envPath = path.join(ROOT_DIR, 'infra/staging.env');
    const stat = await fs.stat(envPath);
    const mode = (stat.mode & 0o777).toString(8);
    assert.equal(mode, '600', `Expected infra/staging.env mode 600, got ${mode}`);

    const exampleText = await fs.readFile(path.join(ROOT_DIR, 'infra/staging.env.example'), 'utf8');
    const optionalWhileRouterBDisabled = new Set([
      'NINEROUTER_B_STT_MODEL',
      'NINEROUTER_B_FORMAT_MODEL',
      'ROUTER_B_STT_MODEL',
      'ROUTER_B_FORMATTER_MODEL',
    ]);

    const exampleKeys = [];
    for (const rawLine of exampleText.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const key = line.split('=', 1)[0].trim();
      if (key) exampleKeys.push(key);
    }

    const envText = await fs.readFile(envPath, 'utf8');
    const keyStatus = new Map();
    const safeNonSecretValues = new Map();
    const safeNonSecretKeys = new Set([
      'DEPLOY_REMOTE_DIR',
      'VM2_CADDY_HOST_PORT',
      'CADDY_HTTP_PORT',
      'MONITOR_DRY_RUN',
      'ROUTER_A_MODE',
      'ROUTER_B_MODE',
    ]);

    for (const rawLine of envText.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const idx = line.indexOf('=');
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      // NEVER store or print secret values! Only track non-empty status + explicit non-secret operational flags above.
      keyStatus.set(key, {
        nonEmpty: val.length > 0,
        placeholder: val.startsWith('CHANGE_ME_'),
      });
      if (safeNonSecretKeys.has(key)) {
        safeNonSecretValues.set(key, val);
      }
    }

    const missingOrEmpty = [];
    const placeholderKeys = [];
    const populatedKeys = [];

    for (const k of exampleKeys) {
      if (optionalWhileRouterBDisabled.has(k)) continue;
      const st = keyStatus.get(k);
      if (!st || !st.nonEmpty) {
        missingOrEmpty.push(k);
      } else if (st.placeholder) {
        placeholderKeys.push(k);
      } else {
        populatedKeys.push(k);
      }
    }

    assert.equal(missingOrEmpty.length, 0, `Missing/empty required keys: ${missingOrEmpty.join(', ')}`);
    assert.equal(placeholderKeys.length, 0, `Placeholder CHANGE_ME_ keys remain: ${placeholderKeys.join(', ')}`);
    assert.equal(safeNonSecretValues.get('DEPLOY_REMOTE_DIR'), 'presensi-asisten', 'DEPLOY_REMOTE_DIR must be presensi-asisten');
    assert.equal(safeNonSecretValues.get('VM2_CADDY_HOST_PORT'), '18080', 'VM2_CADDY_HOST_PORT must be 18080');
    assert.equal(safeNonSecretValues.get('CADDY_HTTP_PORT'), '8080', 'CADDY_HTTP_PORT must be 8080');
    assert.equal(safeNonSecretValues.get('MONITOR_DRY_RUN'), 'true', 'MONITOR_DRY_RUN must be true during bootstrap');
    assert.equal(safeNonSecretValues.get('ROUTER_A_MODE'), 'live');
    assert.equal(safeNonSecretValues.get('ROUTER_B_MODE'), 'disabled');

    return `mode=600; ${populatedKeys.length} required keys populated; DEPLOY_REMOTE_DIR=presensi-asisten, VM2_CADDY_HOST_PORT=18080, MONITOR_DRY_RUN=true, ROUTER_B_MODE=disabled`;
  });

  // 2. Silent docker compose config validation against infra/staging.env
  for (const cf of ['infra/compose/vm-master.yml', 'infra/compose/vm1.yml', 'infra/compose/vm2.yml']) {
    await check(`silent staging compose config: ${cf}`, async () => {
      const res = await runCmd(
        'bash',
        ['-c', `docker compose --env-file infra/staging.env -f ${cf} config >/dev/null`],
      );
      assert.equal(res.code, 0, res.stderr || `exit ${res.code}`);
      return 'validated with zero secret output';
    });
  }

  // 3. Verify VM2 Caddy host bind 127.0.0.1:18080:8080 and internal CADDY_HTTP_PORT=8080 (caddy:8080)
  await check('vm2.yml Caddy port rendering: 127.0.0.1:18080:8080 host bind & internal caddy:8080', async () => {
    const res = await runCmd(
      'docker',
      ['compose', '--env-file', 'infra/staging.env', '-f', 'infra/compose/vm2.yml', 'config', '--format', 'json'],
    );
    assert.equal(res.code, 0, res.stderr || `exit ${res.code}`);
    const parsed = JSON.parse(res.stdout);
    const caddySvc = parsed?.services?.caddy;
    assert.ok(caddySvc, 'caddy service missing in vm2.yml');
    assert.equal(String(caddySvc.environment?.CADDY_HTTP_PORT), '8080', 'Internal CADDY_HTTP_PORT must stay 8080');
    const portEntry = (caddySvc.ports || []).find(
      (p) => Number(p.published) === 18080 && Number(p.target) === 8080 && p.host_ip === '127.0.0.1',
    );
    assert.ok(portEntry, `Expected 127.0.0.1:18080:8080 port mapping in vm2.yml caddy, got ${JSON.stringify(caddySvc.ports)}`);
    return 'Rendered vm2.yml caddy -> host 127.0.0.1:18080 -> container :8080 (CADDY_HTTP_PORT=8080)';
  });

  // 4. Per-VM env distribution dry-run (default path presensi-asisten) & real SSH rsync dry-run per tailscale-server.txt
  await check('deploy.sh sync-env all --dry-run (default presensi-asisten path, VM2_CADDY_HOST_PORT, chmod 600)', async () => {
    const res = await runCmd('bash', ['./deploy.sh', 'sync-env', 'all', '--dry-run']);
    assert.equal(res.code, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /Prepared per-VM env for 'master'/);
    assert.match(res.stdout, /Prepared per-VM env for 'vm1'/);
    assert.match(res.stdout, /Prepared per-VM env for 'vm2'/);
    assert.match(res.stdout, /at presensi-asisten\/infra\/staging\.env/);

    const masterLine = res.stdout.split('\n').find((l) => l.includes("Prepared per-VM env for 'master'")) || '';
    const vm2Line = res.stdout.split('\n').find((l) => l.includes("Prepared per-VM env for 'vm2'")) || '';
    assert.equal(masterLine.includes('JWT_ACCESS_SECRET'), false, 'VM_MASTER should not receive JWT_ACCESS_SECRET');
    assert.equal(masterLine.includes('MINIO_ROOT_PASSWORD'), false, 'VM_MASTER should not receive MINIO_ROOT_PASSWORD');
    assert.equal(masterLine.includes('NINEROUTER_A_API_KEY'), false, 'VM_MASTER should not receive NINEROUTER_A_API_KEY');
    assert.equal(vm2Line.includes('VM2_CADDY_HOST_PORT'), true, 'VM2 env must include VM2_CADDY_HOST_PORT');
    return 'master/vm1/vm2 filtered envs -> presensi-asisten/infra/staging.env (mode 600, no values echoed)';
  });

  for (const role of ['master', 'vm1', 'vm2']) {
    await check(`deploy.sh sync ${role} --dry-run (real SSH rsync -> presensi-asisten, secrets excluded)`, async () => {
      const res = await runCmd('bash', ['./deploy.sh', 'sync', role, '--dry-run'], { timeout: 60000 });
      assert.equal(res.code, 0, `SSH dry-run for ${role} failed (code=${res.code}): ${res.stderr || res.stdout}`);
      assert.match(res.stdout, new RegExp(`\\[SSH DRY-RUN\\] PASS for role '${role}'`));
      const transferLines = `${res.stdout}\n${res.stderr}`
        .split('\n')
        .filter((l) => /^[<>ch.*][fdLDs]/.test(l))
        .map((l) => l.replace(/^\S+\s+/, '').trim());
      for (const secret of ['infra/staging.env', 'tailscale-server.txt', '.env']) {
        assert.equal(transferLines.includes(secret), false, `Secret file ${secret} appeared in SSH dry-run transfer list!`);
      }
      return `SSH rsync dry-run PASS (${transferLines.length} candidate lines -> presensi-asisten, secrets excluded)`;
    });
  }

  // 5. Monitor topology & VM-down correlation proof (1 VM alert + 1 recovery on full VM down; separate MySQL/Backend alerts when VM is UP)
  await check('monitor VM-down correlation: 1 alert + 1 recovery on VM down; separate MySQL/Backend alerts when VM reachable', async () => {
    const vmMasterText = await fs.readFile(path.join(ROOT_DIR, 'infra/compose/vm-master.yml'), 'utf8');
    const vm1Text = await fs.readFile(path.join(ROOT_DIR, 'infra/compose/vm1.yml'), 'utf8');
    const vm2Text = await fs.readFile(path.join(ROOT_DIR, 'infra/compose/vm2.yml'), 'utf8');

    assert.equal(/monitor-vm2|MONITOR_TARGETS_JSON/.test(vm2Text), false, 'vm2.yml must NOT run a duplicate monitor');

    function extractTargets(composeText) {
      const idx = composeText.indexOf('MONITOR_TARGETS_JSON:');
      assert.ok(idx !== -1, 'MONITOR_TARGETS_JSON not found');
      const slice = composeText.slice(idx);
      const start = slice.indexOf('[');
      const end = slice.indexOf(']') + 1;
      const sanitized = slice.slice(start, end).replace(/\$\{[^:}]+:-([^}]+)\}/g, '$1');
      return JSON.parse(sanitized);
    }

    const masterTargets = extractTargets(vmMasterText);
    const vm1Targets = extractTargets(vm1Text);

    const masterVms = new Set(masterTargets.map((t) => t.vmName));
    const vm1Vms = new Set(vm1Targets.map((t) => t.vmName));
    assert.deepEqual([...masterVms].sort(), ['VM1', 'VM2']);
    assert.deepEqual([...vm1Vms].sort(), ['VM_MASTER']);

    for (const vm of masterVms) {
      assert.equal(vm1Vms.has(vm), false, `Duplicate monitor ownership for ${vm}`);
    }

    const monitorMod = await import(pathToFileURL(path.join(ROOT_DIR, 'infra/monitor/src/monitor.mjs')).href);
    const { MonitorEngine, createTelegramNotifier } = monitorMod;

    const notifier = createTelegramNotifier({
      botToken: 'dry-run-placeholder',
      chatId: '-1000000000',
      dryRun: true,
      logger: { info() {}, error() {} },
    });

    const upMap = new Map();
    const setTargetUp = (id, isUp) => upMap.set(id, isUp);
    for (const t of [...masterTargets, ...vm1Targets]) setTargetUp(t.id, true);

    const makeProbes = (targets) => ({
      async tcp({ host, port }) {
        const match = targets.find((t) => t.kind === 'tcp' && t.host === host && Number(t.port) === Number(port));
        const ok = match ? upMap.get(match.id) !== false : true;
        return ok ? { ok: true, latencyMs: 2, error: null } : { ok: false, latencyMs: 5000, error: `TCP fail ${host}:${port}` };
      },
      async http({ url }) {
        const match = targets.find((t) => t.kind === 'http' && t.url === url);
        const ok = match ? upMap.get(match.id) !== false : true;
        return ok ? { ok: true, latencyMs: 4, error: null } : { ok: false, latencyMs: 10, error: `HTTP 503 ${url}` };
      },
    });

    let nowMs = Date.parse('2026-12-02T12:00:00Z');
    const engineMaster = new MonitorEngine({
      sourceName: 'VM_MASTER',
      failureThreshold: 3,
      notifier,
      probes: makeProbes(masterTargets),
      nowFn: () => new Date(nowMs),
      targets: masterTargets,
    });
    const engineVm1 = new MonitorEngine({
      sourceName: 'VM1',
      failureThreshold: 3,
      notifier,
      probes: makeProbes(vm1Targets),
      nowFn: () => new Date(nowMs),
      targets: vm1Targets,
    });

    const tick = async (n = 1) => {
      for (let i = 0; i < n; i += 1) {
        nowMs += 15_000;
        await engineMaster.runOnce();
        await engineVm1.runOnce();
      }
    };

    await tick(2);
    assert.equal(notifier.getHistory().length, 0);

    // Part A: Full VM outages (ALL probes on each VM fail; services also lag 1 tick behind SSH recovery)
    const vmOutages = [
      { vmName: 'VM1', ids: ['vm1-reachability', 'vm1-mysql-health', 'vm1-backend-health'], sshId: 'vm1-reachability' },
      { vmName: 'VM2', ids: ['vm2-reachability', 'vm2-mysql-health', 'vm2-backend-health'], sshId: 'vm2-reachability' },
      { vmName: 'VM_MASTER', ids: ['vm-master-reachability', 'vm-master-mysql-health'], sshId: 'vm-master-reachability' },
    ];

    for (const vm of vmOutages) {
      const before = notifier.getHistory().length;
      for (const id of vm.ids) setTargetUp(id, false);
      await tick(5); // exceeds threshold=3 -> MUST emit strictly 1 ALERT (VM Reachability only!)
      const afterDown = notifier.getHistory();
      assert.equal(afterDown.length, before + 1, `${vm.vmName} full VM outage emitted ${afterDown.length - before} alerts (expected strictly 1)`);
      assert.match(afterDown[before].text, new RegExp(`\\[ALERT\\].*${vm.vmName}`));
      assert.match(afterDown[before].text, /VM Reachability/);

      // Recover SSH 1 tick before services come up -> MUST emit strictly 1 RECOVERY, no false service alerts
      setTargetUp(vm.sshId, true);
      await tick(1);
      for (const id of vm.ids) setTargetUp(id, true);
      await tick(2);
      const afterUp = notifier.getHistory();
      assert.equal(afterUp.length, before + 2, `${vm.vmName} recovery emitted ${afterUp.length - before - 1} messages (expected strictly 1)`);
      assert.match(afterUp[before + 1].text, new RegExp(`\\[RECOVERY\\].*${vm.vmName}`));
      assert.match(afterUp[before + 1].text, /VM Reachability/);
    }

    // Part B: Isolated service failures while VM reachability remains UP -> separate MySQL & Backend alerts
    for (const svc of [
      { id: 'vm1-mysql-health', vmName: 'VM1', label: 'MySQL Health' },
      { id: 'vm2-backend-health', vmName: 'VM2', label: 'Backend Health' },
    ]) {
      const before = notifier.getHistory().length;
      setTargetUp(svc.id, false);
      await tick(4);
      const mid = notifier.getHistory();
      assert.equal(mid.length, before + 1);
      assert.match(mid[before].text, new RegExp(`\\[ALERT\\].*${svc.vmName}`));
      assert.match(mid[before].text, new RegExp(svc.label));

      setTargetUp(svc.id, true);
      await tick(2);
      const after = notifier.getHistory();
      assert.equal(after.length, before + 2);
      assert.match(after[before + 1].text, new RegExp(`\\[RECOVERY\\].*${svc.vmName}`));
      assert.match(after[before + 1].text, new RegExp(svc.label));
    }

    return `1 monitor/VM; full VM down -> strictly 1 ALERT + 1 RECOVERY for VM1/VM2/VM_MASTER; isolated MySQL & Backend outages -> separate alerts (${notifier.getHistory().length} total messages)`;
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  await fs.writeFile(
    path.join(ROOT_DIR, 'tests/e2e/stage2-infra-proof-result.json'),
    JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2),
  );
  console.log(`\nStage 2/3 Infra proofs: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
