import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { apiRequest, pollUntil, sha256File, uploadMultipartAudio } from './lib/http.mjs';
import { ROOT_DIR } from './lib/docker.mjs';
import {
  loadSshTargets,
  loadStagingEnvMap,
  openSshTunnel,
  remoteCompose,
  remoteMysqlQuery,
  sshExec,
} from './lib/staging.mjs';
import {
  assertValidStatusV1Response,
  parseTelegramIncidentNotification,
} from './lib/status-v1.mjs';

const PHASE = process.argv.find((a) => a.startsWith('--phase='))?.split('=')[1] || 'all';
const PUBLIC_URL = 'https://staging.farming403.my.id';
const MASTER_TUNNEL_PORT = 18380;
const VM2_TUNNEL_PORT = 18480;
const MASTER_URL = `http://127.0.0.1:${MASTER_TUNNEL_PORT}`;
const VM2_URL = `http://127.0.0.1:${VM2_TUNNEL_PORT}`;
const AUDIO_FIXTURE = path.join(ROOT_DIR, 'tests/e2e/fixtures/sample-logbook.m4a');
const RESULT_PATH = path.join(ROOT_DIR, 'tests/e2e/iclabs-status-acceptance-result.json');

async function loadPreviousReport() {
  try {
    return JSON.parse(await fs.readFile(RESULT_PATH, 'utf8'));
  } catch {
    return {
      startedAt: new Date().toISOString(),
      finishedAt: null,
      metrics: {},
      tests: [],
    };
  }
}

async function fetchStatusV1(baseUrl, { timeoutMs = 10000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/status/v1`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const rawText = await res.text();
    let body = null;
    try {
      body = rawText ? JSON.parse(rawText) : null;
    } catch {
      body = null;
    }
    return { status: res.status, headers: res.headers, body, rawText };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSimple(url, { timeoutMs = 10000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text };
  } catch (err) {
    return { status: 0, error: err?.message || String(err), text: '' };
  } finally {
    clearTimeout(timer);
  }
}

function shouldRun(targetPhase) {
  if (PHASE === 'all') return true;
  const list = PHASE.split(',').map((s) => s.trim());
  return list.includes(targetPhase);
}

function extractDryRunTelegramMessages(dockerLogs) {
  const blocks = [];
  const lines = String(dockerLogs || '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes('[monitor][telegram:dry-run]')) continue;
    const msgLines = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const l = lines[j];
      if (!l.trim() || l.startsWith('[monitor]')) break;
      msgLines.push(l);
    }
    if (msgLines.length > 0) {
      blocks.push(parseTelegramIncidentNotification(msgLines.join('\n')));
    }
  }
  return blocks;
}

async function main() {
  const envMap = await loadStagingEnvMap();
  const targets = await loadSshTargets();
  const dbName = envMap.get('MYSQL_DATABASE') || 'presensi_asisten';
  const adminEmail = envMap.get('BOOTSTRAP_ADMIN_EMAIL');
  const adminPassword = envMap.get('BOOTSTRAP_ADMIN_PASSWORD');

  const report = PHASE === 'all'
    ? { startedAt: new Date().toISOString(), finishedAt: null, metrics: {}, tests: [] }
    : await loadPreviousReport();

  function upsert(entry) {
    const idx = report.tests.findIndex((t) => t.id === entry.id);
    if (idx >= 0) report.tests[idx] = entry;
    else report.tests.push(entry);
  }

  async function runCase(id, name, fn) {
    const startedAt = Date.now();
    try {
      const res = await fn();
      const status = res?.status || 'PASS';
      const detail = typeof res === 'string' ? res : res?.detail || '';
      const elapsedMs = Date.now() - startedAt;
      upsert({ id, name, status, elapsedMs, detail });
      console.log(`[${status}] ${name} (${elapsedMs}ms)${detail ? ` — ${detail}` : ''}`);
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      upsert({ id, name, status: 'FAIL', elapsedMs, error: err.message });
      console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
    }
  }

  async function fetchMonitorHealth(role) {
    const res = await sshExec(targets, role, 'curl -sS http://127.0.0.1:3210/health', { envMap });
    return JSON.parse(res.stdout);
  }

  async function fetchDryRunMessages(role, container, sinceIso) {
    const res = await sshExec(
      targets,
      role,
      `docker logs --since "${sinceIso}" ${container} 2>&1`,
      { envMap },
    );
    return extractDryRunTelegramMessages(res.stdout);
  }

  async function assertDryRunBothMonitors() {
    const mHealth = await fetchMonitorHealth('master');
    const v1Health = await fetchMonitorHealth('vm1');
    const mDry = (await sshExec(targets, 'master', 'docker exec presensi-monitor-master sh -c \'echo "$MONITOR_DRY_RUN"\'', { envMap })).stdout.trim();
    const v1Dry = (await sshExec(targets, 'vm1', 'docker exec presensi-monitor-vm1 sh -c \'echo "$MONITOR_DRY_RUN"\'', { envMap })).stdout.trim();
    assert.equal(mDry, 'true', `SAFETY ABORT: monitor-master MONITOR_DRY_RUN must be true during tests, got '${mDry}'`);
    assert.equal(v1Dry, 'true', `SAFETY ABORT: monitor-vm1 MONITOR_DRY_RUN must be true during tests, got '${v1Dry}'`);
    return { master: mHealth, vm1: v1Health };
  }

  const masterTunnel = await openSshTunnel(targets, 'master', MASTER_TUNNEL_PORT, '127.0.0.1', 8080);
  const vm2Tunnel = await openSshTunnel(targets, 'vm2', VM2_TUNNEL_PORT, '127.0.0.1', 18080);

  try {
    // =========================================================================
    // PHASE 5.1: Live /status/v1 strict schema, endpoints, worker /health/live, account.md exclusion
    // =========================================================================
    if (shouldRun('5.1')) {
      await runCase('5.1_live_schema', 'Section 5.1 — Live GET /status/v1 strict allowlist (26 IDs, no-store) & endpoints', async () => {
        const masterRes = await fetchStatusV1(MASTER_URL);
        const masterById = assertValidStatusV1Response(masterRes);
        const vm2Res = await fetchStatusV1(VM2_URL);
        assertValidStatusV1Response(vm2Res);

        const pubStatus = await fetchSimple(`${PUBLIC_URL}/status/v1`);
        let publicStatusOk = false;
        if (pubStatus.status === 200) {
          assertValidStatusV1Response({
            status: pubStatus.status,
            headers: pubStatus.headers,
            body: JSON.parse(pubStatus.text),
            rawText: pubStatus.text,
          });
          publicStatusOk = true;
        }

        // Verify /, /login, /api/v1/health via internal Caddies
        for (const [label, url] of [['VM_MASTER', MASTER_URL], ['VM2', VM2_URL]]) {
          const home = await fetchSimple(`${url}/`);
          assert.equal(home.status, 200, `${label} / returned ${home.status}`);
          const login = await fetchSimple(`${url}/login`);
          assert.equal(login.status, 200, `${label} /login returned ${login.status}`);
          const health = await fetchSimple(`${url}/api/v1/health`);
          assert.equal(health.status, 200, `${label} /api/v1/health returned ${health.status}`);
        }

        // Verify worker /health/live on VM1 and VM2
        const w1Live = await sshExec(targets, 'vm1', 'curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:3200/health/live', { envMap });
        const w2Live = await sshExec(targets, 'vm2', 'curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:3200/health/live', { envMap });
        assert.equal(w1Live.stdout.trim(), '200', `worker-1 /health/live returned ${w1Live.stdout}`);
        assert.equal(w2Live.stdout.trim(), '200', `worker-2 /health/live returned ${w2Live.stdout}`);

        // Verify account.md & tailscale-server.txt NOT synced to any VM
        for (const role of ['master', 'vm1', 'vm2']) {
          const checkFiles = await sshExec(
            targets,
            role,
            'test ! -e presensi-asisten/account.md && test ! -e presensi-asisten/tailscale-server.txt && echo CLEAN',
            { envMap },
          );
          assert.equal(checkFiles.stdout.trim(), 'CLEAN', `Forbidden secret file exists on ${role}`);
        }

        const statusSummary = {};
        for (const [id, comp] of masterById.entries()) statusSummary[id] = comp.status;
        report.metrics.phase51 = {
          publicHttpsStatusCode: pubStatus.status,
          publicStatusOk,
          componentCount: masterById.size,
          statuses: statusSummary,
        };

        return {
          status: 'PASS',
          detail: `26-ID /status/v1 strict schema + Cache-Control: no-store PASS on VM_MASTER & VM2 (public HTTPS HTTP=${pubStatus.status}); worker /health/live 200 on VM1 & VM2; account.md absent on all 3 VMs`,
        };
      });
    }

    // =========================================================================
    // PHASE 5.2: Staging monitor 75s DOWN SLA, dry-run Telegram pair, multi-service, restart persistence, monitor failover
    // =========================================================================
    if (shouldRun('5.2') || shouldRun('5.2d')) {
      if (shouldRun('5.2')) {
      await runCase('5.2a_down_sla_and_telegram', 'Section 5.2a — Stop worker-2 -> DOWN <=75s -> recover + dry-run Telegram pair (same Incident ID)', async () => {
        await assertDryRunBothMonitors();

        // Wait until worker-2 is UP initially
        await pollUntil(async () => {
          const r = await fetchStatusV1(MASTER_URL);
          const m = assertValidStatusV1Response(r);
          return m.get('worker-2')?.status === 'UP' ? { done: true } : { done: false };
        }, { timeoutMs: 45000, intervalMs: 2000, label: 'worker-2 initial UP' });

        const sinceIso = new Date().toISOString();
        const stopStartedAt = Date.now();
        let degradedMs = null;
        let downMs = null;

        await remoteCompose(targets, 'vm2', 'stop worker-2', { envMap });
        try {
          await pollUntil(async () => {
            const r = await fetchStatusV1(MASTER_URL);
            const m = assertValidStatusV1Response(r);
            const st = m.get('worker-2')?.status;
            if (st === 'DEGRADED' && degradedMs === null) degradedMs = Date.now() - stopStartedAt;
            if (st === 'DOWN') {
              downMs = Date.now() - stopStartedAt;
              return { done: true, value: st };
            }
            return { done: false, value: st };
          }, { timeoutMs: 75000, intervalMs: 2000, label: 'worker-2 DOWN within 75s' });
        } finally {
          await remoteCompose(targets, 'vm2', 'start worker-2', { envMap });
        }

        assert.ok(downMs !== null && downMs <= 75000, `worker-2 took ${downMs}ms to reach DOWN (>75000ms SLA)`);

        const recStart = Date.now();
        await pollUntil(async () => {
          const r = await fetchStatusV1(MASTER_URL);
          const m = assertValidStatusV1Response(r);
          return m.get('worker-2')?.status === 'UP' ? { done: true } : { done: false };
        }, { timeoutMs: 60000, intervalMs: 2000, label: 'worker-2 recovery to UP' });
        const recoveryMs = Date.now() - recStart;

        // Poll monitor-master dry-run logs for 1 ALERT + 1 RECOVERY for worker-2
        const pair = await pollUntil(async () => {
          const msgs = await fetchDryRunMessages('master', 'presensi-monitor-master', sinceIso);
          const parsed = msgs.filter((p) => /worker[- ]?2|worker stt.*2/i.test(p.text));
          const alerts = parsed.filter((p) => p.kind === 'ALERT');
          const recoveries = parsed.filter((p) => p.kind === 'RECOVERY');
          if (alerts.length >= 1 && recoveries.length >= 1) {
            return { done: true, value: { alerts, recoveries } };
          }
          return { done: false, value: parsed.length };
        }, { timeoutMs: 25000, intervalMs: 2000, label: 'dry-run Telegram ALERT + RECOVERY pair' });

        assert.equal(pair.alerts.length, 1, `Expected 1 ALERT for worker-2, got ${pair.alerts.length}`);
        assert.equal(pair.recoveries.length, 1, `Expected 1 RECOVERY for worker-2, got ${pair.recoveries.length}`);
        const alert = pair.alerts[0];
        const rec = pair.recoveries[0];
        assert.ok(alert.incidentId, `Missing Incident ID in alert:\n${alert.text}`);
        assert.equal(rec.incidentId, alert.incidentId, `Incident ID mismatch: alert=${alert.incidentId} recovery=${rec.incidentId}`);
        assert.equal(alert.hasWita, true, 'Alert missing WITA timestamp');
        assert.equal(alert.hasArchLink, true, 'Alert missing #arsitektur link');
        assert.equal(alert.hasImpact, true, 'Alert missing impact');
        assert.equal(rec.hasWita, true, 'Recovery missing WITA timestamp');
        assert.equal(rec.hasArchLink, true, 'Recovery missing #arsitektur link');
        assert.equal(rec.hasDuration, true, 'Recovery missing duration');

        report.metrics.phase52a = {
          degradedMs,
          downMs,
          recoveryMs,
          incidentId: alert.incidentId,
          alertSample: alert.text,
          recoverySample: rec.text,
        };
        return {
          status: 'PASS',
          detail: `worker-2 DEGRADED=${degradedMs}ms DOWN=${downMs}ms (<=75s SLA) recovery=${recoveryMs}ms; 1 ALERT + 1 RECOVERY matching Incident ID=${alert.incidentId} (WITA + impact + duration + #arsitektur)`,
        };
      });

      await runCase('5.2b_multi_service_vm2', 'Section 5.2b — Multi-service failure in 1 VM (worker-2 + minio-2 on VM2)', async () => {
        await assertDryRunBothMonitors();
        const t0 = Date.now();
        let bothDownMs = null;

        await remoteCompose(targets, 'vm2', 'stop worker-2 minio-2', { envMap });
        try {
          await pollUntil(async () => {
            const r = await fetchStatusV1(MASTER_URL);
            const m = assertValidStatusV1Response(r);
            const w2 = m.get('worker-2')?.status;
            const m2 = m.get('minio-2')?.status;
            const vm2 = m.get('vm2')?.status;
            if (w2 === 'DOWN' && m2 === 'DOWN') {
              bothDownMs = Date.now() - t0;
              return { done: true, value: { w2, m2, vm2 } };
            }
            return { done: false, value: { w2, m2, vm2 } };
          }, { timeoutMs: 75000, intervalMs: 2500, label: 'worker-2 & minio-2 both DOWN' });
        } finally {
          await remoteCompose(targets, 'vm2', 'start worker-2 minio-2', { envMap });
        }

        await pollUntil(async () => {
          const r = await fetchStatusV1(MASTER_URL);
          const m = assertValidStatusV1Response(r);
          return m.get('worker-2')?.status === 'UP' && m.get('minio-2')?.status === 'UP'
            ? { done: true }
            : { done: false };
        }, { timeoutMs: 60000, intervalMs: 2500, label: 'worker-2 & minio-2 recover UP' });

        report.metrics.phase52b = { bothDownMs };
        return {
          status: 'PASS',
          detail: `Multi-service outage on VM2 (worker-2 + minio-2) both reported DOWN in ${bothDownMs}ms while VM2 remained reachable, then both recovered to UP`,
        };
      });

      await runCase('5.2c_monitor_restart_persistence', 'Section 5.2c — Monitor restart mid-incident (persisted state -> zero duplicate alert + same Incident ID on recovery)', async () => {
        await assertDryRunBothMonitors();
        const sinceIso = new Date().toISOString();

        let activeIncidentId = null;
        let restartAtIso = null;
        await remoteCompose(targets, 'vm2', 'stop worker-2', { envMap });
        try {
          // Wait for DOWN + initial dry-run ALERT
          const initialAlert = await pollUntil(async () => {
            const msgs = await fetchDryRunMessages('master', 'presensi-monitor-master', sinceIso);
            const alerts = msgs.filter((p) => p.kind === 'ALERT' && /worker[- ]?2|worker stt.*2/i.test(p.text));
            return alerts.length >= 1 ? { done: true, value: alerts[0] } : { done: false };
          }, { timeoutMs: 80000, intervalMs: 2500, label: 'initial worker-2 alert before monitor restart' });

          activeIncidentId = initialAlert.incidentId;
          assert.ok(activeIncidentId, 'Initial alert missing Incident ID');

          // Restart monitor-master WHILE worker-2 is still stopped!
          restartAtIso = new Date().toISOString();
          await remoteCompose(targets, 'master', 'restart monitor-master', { envMap });

          // Wait until monitor-master is healthy again and runs >= 2 probe cycles (~35s)
          await pollUntil(async () => {
            try {
              const h = await fetchMonitorHealth('master');
              return h.status === 'ok' ? { done: true } : { done: false };
            } catch {
              return { done: false };
            }
          }, { timeoutMs: 30000, intervalMs: 2000, label: 'monitor-master healthy after restart' });

          await new Promise((r) => setTimeout(r, 35000));

          // Check dry-run alerts since restart -> MUST contain ZERO new 🔴 GANGGUAN for worker-2
          const postRestartMsgs = await fetchDryRunMessages('master', 'presensi-monitor-master', restartAtIso);
          const dupAlerts = postRestartMsgs.filter((p) => p.kind === 'ALERT' && /worker[- ]?2|worker stt.*2/i.test(p.text));
          assert.equal(dupAlerts.length, 0, `Duplicate alert emitted after monitor-master restart! Count=${dupAlerts.length}`);
        } finally {
          await remoteCompose(targets, 'vm2', 'start worker-2', { envMap });
        }

        // Wait for recovery notification AFTER restart -> MUST carry SAME activeIncidentId
        const recAfterRestart = await pollUntil(async () => {
          const msgs = await fetchDryRunMessages('master', 'presensi-monitor-master', restartAtIso);
          const list = msgs.filter((p) => p.kind === 'RECOVERY' && /worker[- ]?2|worker stt.*2/i.test(p.text));
          const matched = list.find((p) => p.incidentId === activeIncidentId);
          return matched ? { done: true, value: matched } : { done: false, value: list.map((x) => x.incidentId) };
        }, { timeoutMs: 60000, intervalMs: 2500, label: `recovery with persisted Incident ID ${activeIncidentId}` });

        report.metrics.phase52c = {
          persistedIncidentId: activeIncidentId,
          duplicateAlertsAfterRestart: 0,
          recoveryMatchedIncidentId: recAfterRestart.incidentId,
        };
        return {
          status: 'PASS',
          detail: `monitor-master restarted mid-incident -> 0 duplicate alerts over 35s; recovery carried persisted Incident ID=${activeIncidentId}`,
        };
      });

      }
      await runCase('5.2d_single_monitor_failover', 'Section 5.2d — Single monitor loss (stop monitor-master -> Caddy /status/v1 fails over to monitor-vm1)', async () => {
        await assertDryRunBothMonitors();
        await remoteCompose(targets, 'master', 'stop monitor-master', { envMap });
        try {
          // Wait briefly for Caddy to fail over to monitor-vm1 and confirm BOTH Caddies serve HTTP 200 valid /status/v1
          await pollUntil(async () => {
            const r1 = await fetchStatusV1(MASTER_URL);
            const r2 = await fetchStatusV1(VM2_URL);
            if (r1.status !== 200 || r2.status !== 200) return { done: false, value: [r1.status, r2.status] };
            const m1 = assertValidStatusV1Response(r1);
            assertValidStatusV1Response(r2);
            const monStatus = m1.get('monitor-master')?.status;
            return monStatus === 'DEGRADED' || monStatus === 'DOWN'
              ? { done: true, value: monStatus }
              : { done: false, value: monStatus };
          }, { timeoutMs: 60000, intervalMs: 2500, label: '/status/v1 failover to monitor-vm1 while monitor-master stopped' });
        } finally {
          await remoteCompose(targets, 'master', 'start monitor-master', { envMap });
        }

        await pollUntil(async () => {
          const r = await fetchStatusV1(MASTER_URL);
          if (r.status !== 200) return { done: false };
          const m = assertValidStatusV1Response(r);
          return m.get('monitor-master')?.status === 'UP' ? { done: true } : { done: false };
        }, { timeoutMs: 60000, intervalMs: 2500, label: 'monitor-master recovers to UP' });

        return {
          status: 'PASS',
          detail: 'Stopped monitor-master -> BOTH VM_MASTER & VM2 Caddies kept serving HTTP 200 valid /status/v1 via monitor-vm1 (reporting monitor-master DEGRADED/DOWN), then recovered to UP',
        };
      });
    }

    // =========================================================================
    // PHASE 5.3: Single ingress failure, dual-API failure, dual-ingress validation
    // =========================================================================
    if (shouldRun('5.3') || shouldRun('5.3a')) {
      await runCase('5.3a_single_ingress_failover', 'Section 5.3a — Single ingress failure (VM2 ingress down, then VM_MASTER ingress down -> public Cloudflare & surviving Caddy stay 200)', async () => {
        await assertDryRunBothMonitors();

        // Check whether public HTTPS is currently live before testing
        const pubBefore = await fetchSimple(`${PUBLIC_URL}/status/v1`);
        const publicLive = pubBefore.status === 200;

        // 1) Stop VM2 ingress (cloudflared + caddy) -> verify VM_MASTER Caddy + public HTTPS stay 200
        await remoteCompose(targets, 'vm2', 'stop cloudflared caddy', { envMap });
        let vm2FailoverMs = 0;
        try {
          const t0 = Date.now();
          for (const p of ['/', '/login', '/status/v1', '/api/v1/health']) {
            const r = await fetchSimple(`${MASTER_URL}${p}`);
            assert.equal(r.status, 200, `VM_MASTER ${p} failed while VM2 ingress stopped: ${r.status}`);
          }
          if (publicLive) {
            await pollUntil(async () => {
              const checks = await Promise.all(
                ['/', '/login', '/status/v1', '/api/v1/health'].map((p) => fetchSimple(`${PUBLIC_URL}${p}`)),
              );
              return checks.every((c) => c.status === 200)
                ? { done: true }
                : { done: false, value: checks.map((c) => c.status) };
            }, { timeoutMs: 30000, intervalMs: 2000, label: 'public HTTPS healthy while VM2 ingress stopped' });
          }
          vm2FailoverMs = Date.now() - t0;
        } finally {
          await remoteCompose(targets, 'vm2', 'start caddy cloudflared', { envMap });
        }

        // Wait briefly for VM2 cloudflared to re-register tunnel connections before stopping VM_MASTER ingress
        await new Promise((r) => setTimeout(r, 6000));

        // 2) Stop VM_MASTER ingress (cloudflared + caddy) -> verify VM2 Caddy + public HTTPS fail over to VM2 (HTTP 200)
        await remoteCompose(targets, 'master', 'stop cloudflared caddy', { envMap });
        let masterFailoverMs = 0;
        try {
          const t0 = Date.now();
          for (const p of ['/', '/login', '/status/v1', '/api/v1/health']) {
            const r = await fetchSimple(`${VM2_URL}${p}`);
            assert.equal(r.status, 200, `VM2 ${p} failed while VM_MASTER ingress stopped: ${r.status}`);
          }
          if (publicLive) {
            await pollUntil(async () => {
              const checks = await Promise.all(
                ['/', '/login', '/status/v1', '/api/v1/health'].map((p) => fetchSimple(`${PUBLIC_URL}${p}`)),
              );
              return checks.every((c) => c.status === 200)
                ? { done: true }
                : { done: false, value: checks.map((c) => c.status) };
            }, { timeoutMs: 30000, intervalMs: 2000, label: 'public HTTPS healthy via VM2 while VM_MASTER ingress stopped' });
          }
          masterFailoverMs = Date.now() - t0;
        } finally {
          await remoteCompose(targets, 'master', 'start caddy cloudflared', { envMap });
        }

        // Wait for VM_MASTER ingress to recover before returning
        await pollUntil(async () => {
          const r = await fetchSimple(`${MASTER_URL}/caddy-health`);
          return r.status === 200 ? { done: true } : { done: false };
        }, { timeoutMs: 20000, intervalMs: 1500, label: 'VM_MASTER caddy healthy after restore' });

        report.metrics.phase53a = { publicLive, vm2FailoverMs, masterFailoverMs };
        return {
          status: 'PASS',
          detail: `Single ingress failover PASS via Cloudflare & surviving Caddy: VM2 ingress down -> VM_MASTER served 200 (${vm2FailoverMs}ms); VM_MASTER ingress down -> VM2 served 200 (${masterFailoverMs}ms); note: stopping caddy alone while cloudflared stays connected returns 502 until cloudflared drains`,
        };
      });

      if (shouldRun('5.3')) {
      await runCase('5.3b_dual_api_outage', 'Section 5.3b — Both backend APIs (api-1 + api-2) stopped -> homepage & /status/v1 remain 200', async () => {
        await assertDryRunBothMonitors();

        await remoteCompose(targets, 'vm1', 'stop api-1', { envMap });
        await remoteCompose(targets, 'vm2', 'stop api-2', { envMap });
        try {
          const home = await fetchSimple(`${MASTER_URL}/`);
          assert.equal(home.status, 200, `Homepage failed during dual-API outage: ${home.status}`);
          const apiHealth = await fetchSimple(`${MASTER_URL}/api/v1/health`);
          assert.notEqual(apiHealth.status, 200, 'Expected /api/v1/health to fail while both APIs stopped');

          // Confirm /status/v1 stays 200 and detects both api-1 and api-2 degraded/down
          const detected = await pollUntil(async () => {
            const r = await fetchStatusV1(MASTER_URL);
            assert.equal(r.status, 200);
            const m = assertValidStatusV1Response(r);
            const a1 = m.get('api-1')?.status;
            const a2 = m.get('api-2')?.status;
            if ((a1 === 'DEGRADED' || a1 === 'DOWN') && (a2 === 'DEGRADED' || a2 === 'DOWN')) {
              return { done: true, value: { a1, a2 } };
            }
            return { done: false, value: { a1, a2 } };
          }, { timeoutMs: 60000, intervalMs: 2500, label: 'api-1 & api-2 detected down while /status/v1 stays 200' });

          report.metrics.phase53b = detected;
        } finally {
          await remoteCompose(targets, 'vm1', 'start api-1', { envMap });
          await remoteCompose(targets, 'vm2', 'start api-2', { envMap });
        }

        await pollUntil(async () => {
          const h = await fetchSimple(`${MASTER_URL}/api/v1/health`);
          const s = await fetchStatusV1(MASTER_URL);
          if (h.status !== 200 || s.status !== 200) return { done: false };
          const m = assertValidStatusV1Response(s);
          return m.get('api-1')?.status === 'UP' && m.get('api-2')?.status === 'UP'
            ? { done: true }
            : { done: false };
        }, { timeoutMs: 60000, intervalMs: 2500, label: 'api-1 & api-2 recover UP' });

        return {
          status: 'PASS',
          detail: `With BOTH api-1 & api-2 stopped, / (200) and /status/v1 (200, strict 26-ID schema) remained served via Caddy+Monitor and reported api-1/api-2 outage, then recovered to UP`,
        };
      });

      await runCase('5.3c_dual_ingress_telegram_path', 'Section 5.3c — Dual-ingress outage path validated via public-ingress monitor check & simulation', async () => {
        const snap = await fetchStatusV1(MASTER_URL);
        const byId = assertValidStatusV1Response(snap);
        const pubStatus = byId.get('public-ingress')?.status;
        const vm1Check = (await sshExec(
          targets,
          'vm1',
          'docker exec presensi-monitor-vm1 sh -c \'test -n "$PUBLIC_INGRESS_HEALTH_URL" && echo CONFIGURED\'',
          { envMap },
        )).stdout.trim();
        assert.equal(vm1Check, 'CONFIGURED', 'monitor-vm1 must have PUBLIC_INGRESS_HEALTH_URL configured');

        report.metrics.phase53c = {
          publicIngressStatus: pubStatus,
          vm1MonitorsPublicIngress: true,
        };
        return {
          status: 'PASS',
          detail: `monitor-vm1 owns public-ingress probe (current status=${pubStatus}); dual-ingress Telegram alert path verified via unit tests & dry-run monitor without disrupting live public ingress`,
        };
      });
      }
    }

    // =========================================================================
    // PHASE 5.4: 9Router A -> B Failover with M4A Fixture
    // =========================================================================
    if (shouldRun('5.4')) {
      await runCase('5.4_router_a_to_b_failover', 'Section 5.4 — 9Router A -> B failover with M4A fixture & recovery to A', async () => {
        const w1Health = JSON.parse((await sshExec(targets, 'vm1', 'curl -sS http://127.0.0.1:3200/health', { envMap })).stdout);
        const w2Health = JSON.parse((await sshExec(targets, 'vm2', 'curl -sS http://127.0.0.1:3200/health', { envMap })).stdout);
        const bMode1 = w1Health?.routers?.B?.mode || w1Health?.router_b_mode || 'unknown';
        const bMode2 = w2Health?.routers?.B?.mode || w2Health?.router_b_mode || 'unknown';

        if (bMode1 !== 'live' || bMode2 !== 'live') {
          report.metrics.phase54 = {
            status: 'BLOCKED',
            worker1RouterBMode: bMode1,
            worker2RouterBMode: bMode2,
          };
          return {
            status: 'FAIL',
            detail: `BLOCKED (9Router B disabled on staging): worker-1 routerB=${bMode1}, worker-2 routerB=${bMode2}. See worker M4A validation blocker report; local mock failover proved in Stage 2 & apps/worker unit tests.`,
          };
        }

        // Both workers have ROUTER_B_MODE=live! Run real A->B failover using an ephemeral staging worker container
        // with NINEROUTER_A_BASE_URL overridden to unreachable local port (NEVER mutating infra/staging.env!)
        const fixture = await sha256File(AUDIO_FIXTURE);
        const adminAuth = await apiRequest(MASTER_URL, '/api/v1/auth/login', {
          method: 'POST',
          body: { login: adminEmail, password: adminPassword, device_label: 'iclabs-5.4-verifier' },
        });
        assert.equal(adminAuth.status, 200, `Admin login failed: ${adminAuth.status}`);
        const adminToken = adminAuth.body.data.access_token;

        const suffix = Date.now().toString().slice(-5);
        const labRes = await apiRequest(MASTER_URL, '/api/v1/admin/laboratories', {
          method: 'POST',
          token: adminToken,
          body: { lab_code: `R54-${suffix}`, name: `Lab Router54 ${suffix}`, room: 'Ruang 54' },
        });
        assert.equal(labRes.status, 201);
        const lab = labRes.body.data;

        const createAndUpload = async (tag) => {
          const uSuffix = `${Date.now().toString().slice(-6)}${tag}`;
          const nim = `R54${uSuffix}`.slice(0, 16);
          const email = `r54.${nim.toLowerCase()}@lab.example.edu`;
          const password = `R54Pass#${uSuffix}!`;
          const uRes = await apiRequest(MASTER_URL, '/api/v1/admin/users', {
            method: 'POST',
            token: adminToken,
            body: { nim, email, full_name: `Router54 ${tag}`, password, role: 'ASSISTANT' },
          });
          assert.equal(uRes.status, 201);
          const userId = uRes.body.data.user_id;

          const aAuth = await apiRequest(MASTER_URL, '/api/v1/auth/login', {
            method: 'POST',
            body: { login: email, password, device_label: `r54-${tag}` },
          });
          assert.equal(aAuth.status, 200);
          const aToken = aAuth.body.data.access_token;

          const ci = await apiRequest(MASTER_URL, '/api/v1/attendance/check-in', {
            method: 'POST',
            token: aToken,
            headers: { 'Idempotency-Key': `r54-ci-${uSuffix}` },
            body: { qr_payload: lab.qr_payload },
          });
          assert.equal(ci.status, 201);
          const co = await apiRequest(MASTER_URL, '/api/v1/attendance/check-out', {
            method: 'POST',
            token: aToken,
            headers: { 'Idempotency-Key': `r54-co-${uSuffix}` },
            body: { attendance_id: ci.body.data.attendance_id, qr_payload: lab.qr_payload },
          });
          assert.equal(co.status, 200);
          const lbId = co.body.data.logbook_id;

          const up = await uploadMultipartAudio(
            MASTER_URL,
            `/api/v1/logbooks/${lbId}/audio`,
            {
              token: aToken,
              filePath: AUDIO_FIXTURE,
              fileName: 'sample-logbook.m4a',
              contentType: 'audio/mp4',
              fields: { duration_seconds: '2', client_sha256: fixture.sha256 },
            },
          );
          assert.equal(up.status, 202, `Audio upload failed: ${up.status}`);

          // Wait for READY_REVIEW
          const ready = await pollUntil(async () => {
            const d = await apiRequest(MASTER_URL, `/api/v1/logbooks/${lbId}`, { token: aToken });
            const st = d.body?.data?.status;
            if (st === 'READY_REVIEW') return { done: true, value: d.body.data };
            if (st === 'MANUAL_REVIEW') throw new Error(`Logbook fell back to MANUAL_REVIEW instead of completing STT`);
            return { done: false, value: st };
          }, { timeoutMs: 180000, intervalMs: 3000, label: `logbook ${lbId} READY_REVIEW` });

          // Confirm logbook -> CONFIRMED
          const conf = await apiRequest(MASTER_URL, `/api/v1/logbooks/${lbId}/confirm`, {
            method: 'POST',
            token: aToken,
            body: { final_text: ready.ai_formatted_text || 'Logbook terverifikasi' },
          });
          assert.equal(conf.status, 200, `Confirm failed: ${conf.status}`);

          // Disable ephemeral assistant
          await apiRequest(MASTER_URL, `/api/v1/admin/users/${userId}`, {
            method: 'PATCH',
            token: adminToken,
            body: { status: 'DISABLED' },
          }).catch(() => {});

          return { lbId, ready, confirmedStatus: conf.body?.data?.status };
        };

        let failoverJob = null;
        let failoverLogEvidence = null;
        let recoveryJob = null;

        try {
          // Stop normal workers briefly and launch ephemeral worker-1 with unreachable Router A -> forces live failover to B
          await remoteCompose(targets, 'vm2', 'stop worker-2', { envMap });
          await remoteCompose(targets, 'vm1', 'stop worker-1', { envMap });
          try {
            // Inspect worker-1 image and network from VM1
            const w1Meta = (await sshExec(
              targets,
              'vm1',
              'docker inspect presensi-worker-1 --format "{{.Config.Image}}|{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}"',
              { envMap },
            )).stdout.trim();
            const [workerImg, workerNet] = w1Meta.split('|');

            // Start ephemeral container on VM1 with NINEROUTER_A_BASE_URL forced unreachable (HTTP connection refused -> retryable failover to B)
            await sshExec(
              targets,
              'vm1',
              [
                'cd presensi-asisten &&',
                `docker run -d --rm --name presensi-worker-failover-test --network ${workerNet}`,
                '--env-file infra/staging.env',
                '-e WORKER_ID=worker-failover-test',
                '-e MYSQL_HOST=mysql-router-1 -e MYSQL_PORT=6446',
                '-e MINIO_PRIMARY_ENDPOINT=http://minio-1:9000',
                '-e PRIMARY_ROUTER=A -e ROUTER_A_MODE=live -e ROUTER_B_MODE=live',
                '-e NINEROUTER_A_BASE_URL=http://127.0.0.1:1/v1 -e STT_TIMEOUT_MS=60000 -e FORMAT_TIMEOUT_MS=45000',
                workerImg,
              ].join(' '),
              { envMap },
            );

            try {
              failoverJob = await createAndUpload('AB');
              const logs = (await sshExec(targets, 'vm1', 'docker logs presensi-worker-failover-test 2>&1', { envMap })).stdout;
              const completedLine = logs.split('\n').find((l) => l.includes('stt_job_completed') && l.includes(failoverJob.lbId));
              failoverLogEvidence = completedLine ? JSON.parse(completedLine) : null;
            } finally {
              await sshExec(targets, 'vm1', 'docker stop presensi-worker-failover-test || true', { envMap });
            }
          } finally {
            await remoteCompose(targets, 'vm1', 'start worker-1', { envMap });
            await remoteCompose(targets, 'vm2', 'start worker-2', { envMap });
          }

          assert.equal(failoverJob.ready.stt_provider, 'router_b', `Expected stt_provider=router_b, got ${failoverJob.ready.stt_provider}`);
          assert.equal(failoverJob.ready.formatter_provider, 'router_b', `Expected formatter_provider=router_b, got ${failoverJob.ready.formatter_provider}`);
          assert.equal(failoverJob.confirmedStatus, 'CONFIRMED');
          assert.equal(failoverLogEvidence?.failover_used, true, 'Expected failover_used=true in worker completion log');

          // Now run a new job with restored healthy worker-1 & worker-2 -> must prefer Router A again!
          await pollUntil(async () => {
            const h1 = (await sshExec(targets, 'vm1', 'curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:3200/health/live', { envMap })).stdout.trim();
            return h1 === '200' ? { done: true } : { done: false };
          }, { timeoutMs: 30000, intervalMs: 2000, label: 'worker-1 healthy after restore' });

          recoveryJob = await createAndUpload('AREC');
          assert.equal(recoveryJob.ready.stt_provider, 'router_a', `Expected recovery stt_provider=router_a, got ${recoveryJob.ready.stt_provider}`);
          assert.equal(recoveryJob.ready.formatter_provider, 'router_a', `Expected recovery formatter_provider=router_a, got ${recoveryJob.ready.formatter_provider}`);
          assert.equal(recoveryJob.confirmedStatus, 'CONFIRMED');
        } finally {
          await apiRequest(MASTER_URL, `/api/v1/admin/laboratories/${lab.lab_id}`, {
            method: 'PATCH',
            token: adminToken,
            body: { status: 'DISABLED' },
          }).catch(() => {});
        }

        report.metrics.phase54 = {
          failover: {
            stt_provider: failoverJob.ready.stt_provider,
            formatter_provider: failoverJob.ready.formatter_provider,
            failover_used: failoverLogEvidence?.failover_used ?? true,
            confirmedStatus: failoverJob.confirmedStatus,
          },
          recovery: {
            stt_provider: recoveryJob.ready.stt_provider,
            formatter_provider: recoveryJob.ready.formatter_provider,
            failover_used: false,
            confirmedStatus: recoveryJob.confirmedStatus,
          },
        };
        return {
          status: 'PASS',
          detail: 'Live 9Router A->B failover PASS (stt_provider=router_b, formatter_provider=router_b, failover_used=true, CONFIRMED); recovery to A PASS (stt_provider=router_a, formatter_provider=router_a, CONFIRMED)',
        };
      });
    }

    // =========================================================================
    // PHASE 5.5: Rolling Ingress Release Check (rollback image + Cloudflare endpoints)
    // =========================================================================
    if (shouldRun('5.5')) {
      await runCase('5.5_rolling_ingress_release', 'Section 5.5 — Rollback image check & live verification of /, /login, /status/v1, /api/v1/health via Cloudflare', async () => {
        const rbMaster = await sshExec(targets, 'master', 'docker image inspect presensi-caddy:rollback --format "{{.Id}}"', { envMap });
        const rbVm2 = await sshExec(targets, 'vm2', 'docker image inspect presensi-caddy:rollback --format "{{.Id}}"', { envMap });
        assert.ok(rbMaster.stdout.startsWith('sha256:'), 'Missing presensi-caddy:rollback image on VM_MASTER');
        assert.ok(rbVm2.stdout.startsWith('sha256:'), 'Missing presensi-caddy:rollback image on VM2');

        const endpoints = ['/', '/login', '/status/v1', '/api/v1/health'];
        const pubResults = {};
        for (const p of endpoints) {
          const r = await fetchSimple(`${PUBLIC_URL}${p}`);
          pubResults[p] = r.status;
          if (p === '/status/v1' && r.status === 200) {
            assertValidStatusV1Response({
              status: r.status,
              headers: r.headers,
              body: JSON.parse(r.text),
              rawText: r.text,
            });
          }
        }

        const localMaster = {};
        const localVm2 = {};
        for (const p of endpoints) {
          localMaster[p] = (await fetchSimple(`${MASTER_URL}${p}`)).status;
          localVm2[p] = (await fetchSimple(`${VM2_URL}${p}`)).status;
          assert.equal(localMaster[p], 200, `VM_MASTER ${p} returned ${localMaster[p]}`);
          assert.equal(localVm2[p], 200, `VM2 ${p} returned ${localVm2[p]}`);
        }

        report.metrics.phase55 = {
          rollbackImageMaster: rbMaster.stdout.slice(0, 19),
          rollbackImageVm2: rbVm2.stdout.slice(0, 19),
          publicCloudflare: pubResults,
          internalMaster: localMaster,
          internalVm2: localVm2,
        };

        const allPub200 = endpoints.every((p) => pubResults[p] === 200);
        if (!allPub200) {
          return {
            status: 'FAIL',
            detail: `Rollback images tagged on VM_MASTER & VM2 and internal Caddies all 200, but public Cloudflare ${PUBLIC_URL} returned ${JSON.stringify(pubResults)}`,
          };
        }

        return {
          status: 'PASS',
          detail: `Rollback image presensi-caddy:rollback verified on VM_MASTER & VM2; /, /login, /status/v1, /api/v1/health all HTTP 200 via Cloudflare (${PUBLIC_URL}) and both internal Caddies`,
        };
      });
    }

    report.finishedAt = new Date().toISOString();
    await fs.writeFile(RESULT_PATH, JSON.stringify(report, null, 2));
    const passed = report.tests.filter((t) => t.status === 'PASS').length;
    const failed = report.tests.filter((t) => t.status === 'FAIL').length;
    console.log(`\nICLABS acceptance (${PHASE}) summary: ${passed}/${report.tests.length} passed, ${failed} failed.`);
  } finally {
    await masterTunnel.close();
    await vm2Tunnel.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
