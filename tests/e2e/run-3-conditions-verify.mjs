import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pollUntil } from './lib/http.mjs';
import { ROOT_DIR, runCmd } from './lib/docker.mjs';
import {
  loadSshTargets,
  loadStagingEnvMap,
  remoteCompose,
  sshExec,
} from './lib/staging.mjs';
import {
  assertValidStatusV1Response,
  parseTelegramIncidentNotification,
} from './lib/status-v1.mjs';

const ONLY = process.argv.find((a) => a.startsWith('--only='))?.split('=')[1] || '';
const PUBLIC_URL = 'https://staging.farming403.my.id';
const RESULT_PATH = path.join(ROOT_DIR, 'tests/e2e/iclabs-3-conditions-result.json');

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

async function fetchStatusV1(url) {
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(10000),
  });
  const rawText = await res.text();
  let body = null;
  try {
    body = rawText ? JSON.parse(rawText) : null;
  } catch {
    body = null;
  }
  return { status: res.status, headers: res.headers, body, rawText };
}

/**
 * Minimal Chrome DevTools Protocol (CDP) driver using built-in Node 24 WebSocket + /usr/bin/google-chrome.
 */
async function launchChromePage({ width = 1440, height = 900 } = {}) {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-cdp-'));
  const chrome = spawn(
    '/usr/bin/google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const port = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout. stderr=${stderr}`)), 15000);
    const onData = (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    chrome.stderr.on('data', onData);
    chrome.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page');
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'No Chrome page target available');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result);
    } else if (msg.method) {
      const fns = listeners.get(msg.method) || [];
      for (const fn of fns) fn(msg.params);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(msgMethod(method)).push(fn);
  }

  function msgMethod(m) {
    return m;
  }

  const consoleErrors = [];
  const pageExceptions = [];

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') {
      consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });
  on('Runtime.exceptionThrown', (p) => {
    pageExceptions.push(p.exceptionDetails?.text || 'Uncaught exception');
  });

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  async function navigate(url) {
    await send('Page.navigate', { url });
    await pollUntil(async () => {
      const ready = await evaluate('document.readyState');
      return ready === 'complete' ? { done: true } : { done: false };
    }, { timeoutMs: 25000, intervalMs: 300, label: `page ready ${url}` });
  }

  async function close() {
    try { ws.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }

  return { send, on, evaluate, navigate, consoleErrors, pageExceptions, close };
}

async function main() {
  const envMap = await loadStagingEnvMap();
  const targets = await loadSshTargets();
  let report = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    results: [],
    metrics: {},
  };
  if (ONLY) {
    try {
      report = JSON.parse(await fs.readFile(RESULT_PATH, 'utf8'));
    } catch {}
  }

  async function runCase(id, name, fn) {
    if (ONLY && ONLY !== id) return;
    const t0 = Date.now();
    const upsert = (entry) => {
      const idx = report.results.findIndex((r) => r.id === entry.id);
      if (idx >= 0) report.results[idx] = entry;
      else report.results.push(entry);
    };
    try {
      const detail = await fn();
      const elapsedMs = Date.now() - t0;
      upsert({ id, name, status: 'PASS', elapsedMs, detail });
      console.log(`[PASS] ${name} (${elapsedMs}ms) — ${detail}`);
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      upsert({ id, name, status: 'FAIL', elapsedMs, error: err.message });
      console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
    }
  }

  // Safety guard: confirm MONITOR_DRY_RUN=true on both monitors before touching any container
  const mDry = (await sshExec(targets, 'master', 'docker exec presensi-monitor-master sh -c \'echo "$MONITOR_DRY_RUN"\'', { envMap })).stdout.trim();
  const v1Dry = (await sshExec(targets, 'vm1', 'docker exec presensi-monitor-vm1 sh -c \'echo "$MONITOR_DRY_RUN"\'', { envMap })).stdout.trim();
  assert.equal(mDry, 'true', `SAFETY ABORT: monitor-master MONITOR_DRY_RUN=${mDry}`);
  assert.equal(v1Dry, 'true', `SAFETY ABORT: monitor-vm1 MONITOR_DRY_RUN=${v1Dry}`);

  // =========================================================================
  // KONDISI 1: Satu container berhenti (live staging + headless Chrome on https://staging.farming403.my.id)
  // =========================================================================
  await runCase('kondisi_1', 'Kondisi 1 — Satu container berhenti (worker-2 DOWN live + Chrome UI + non-zero Durasi Gangguan)', async () => {
    const sinceIso = new Date().toISOString();
    const stopAt = Date.now();
    let downMs = null;
    let uiCheck = null;

    await remoteCompose(targets, 'vm2', 'stop worker-2', { envMap });
    try {
      await pollUntil(async () => {
        const res = await fetchStatusV1(`${PUBLIC_URL}/status/v1`);
        if (res.status !== 200) return { done: false, value: res.status };
        const byId = assertValidStatusV1Response(res);
        const w2 = byId.get('worker-2')?.status;
        const vm2 = byId.get('vm2')?.status;
        if (w2 === 'DOWN') {
          assert.equal(vm2, 'UP', `Expected vm2=UP while only worker-2 stopped, got ${vm2}`);
          downMs = Date.now() - stopAt;
          return { done: true, value: { w2, vm2 } };
        }
        return { done: false, value: { w2, vm2 } };
      }, { timeoutMs: 75000, intervalMs: 2000, label: 'live /status/v1 reports worker-2 DOWN' });

      // Inspect live https://staging.farming403.my.id in headless Chrome while worker-2 is DOWN!
      const page = await launchChromePage({ width: 1440, height: 900 });
      try {
        await page.navigate(PUBLIC_URL);
        uiCheck = await pollUntil(async () => {
          const snap = await page.evaluate(`(() => {
            const w2Node = document.querySelector('[data-node-id="worker-2"]');
            const vm2Group = document.querySelector('[data-vm-group="vm2"]');
            const conns = Array.from(document.querySelectorAll('[data-connector]')).map((el) => ({
              key: el.getAttribute('data-connector'),
              flowing: el.getAttribute('data-flowing') === 'true',
            }));
            const w2Conns = conns.filter((c) => /worker2/i.test(c.key));
            return {
              w2Status: w2Node?.getAttribute('data-node-status') || null,
              w2Aria: w2Node?.getAttribute('aria-label') || '',
              vm2Down: vm2Group?.getAttribute('data-vm-down') || null,
              flowingCount: conns.filter((c) => c.flowing).length,
              pausedCount: conns.filter((c) => !c.flowing).length,
              w2Conns,
              overflow: document.documentElement.scrollWidth > window.innerWidth,
            };
          })()`);
          return snap?.w2Status === 'DOWN' ? { done: true, value: snap } : { done: false, value: snap };
        }, { timeoutMs: 25000, intervalMs: 1000, label: 'live Chrome DOM shows worker-2 DOWN' });

        assert.equal(uiCheck.w2Status, 'DOWN');
        assert.match(uiCheck.w2Aria, /Down/i);
        assert.equal(uiCheck.vm2Down, 'false', 'VM2 group must stay normal while only worker-2 stopped');
        assert.ok(uiCheck.flowingCount > 0, `Healthy paths must keep flowing, got ${uiCheck.flowingCount}`);
        assert.ok(uiCheck.pausedCount > 0, `Broken worker-2 paths must pause, got ${uiCheck.pausedCount}`);
        assert.ok(uiCheck.w2Conns.length > 0 && uiCheck.w2Conns.every((c) => !c.flowing), `All worker-2 connectors must be paused: ${JSON.stringify(uiCheck.w2Conns)}`);
        assert.equal(page.consoleErrors.length, 0, `Console errors: ${page.consoleErrors.join('; ')}`);
        assert.equal(page.pageExceptions.length, 0, `Page exceptions: ${page.pageExceptions.join('; ')}`);
      } finally {
        await page.close();
      }
    } finally {
      await remoteCompose(targets, 'vm2', 'start worker-2', { envMap });
    }

    const recStart = Date.now();
    await pollUntil(async () => {
      const res = await fetchStatusV1(`${PUBLIC_URL}/status/v1`);
      if (res.status !== 200) return { done: false };
      const byId = assertValidStatusV1Response(res);
      return byId.get('worker-2')?.status === 'UP' ? { done: true } : { done: false };
    }, { timeoutMs: 60000, intervalMs: 2000, label: 'worker-2 recovers to UP' });
    const recoveryMs = Date.now() - recStart;

    // Verify monitor-master dry-run Telegram pair: 1 ALERT + 1 RECOVERY, same Incident ID, non-zero Durasi Gangguan!
    const pair = await pollUntil(async () => {
      const logs = (await sshExec(targets, 'master', `docker logs --since "${sinceIso}" presensi-monitor-master 2>&1`, { envMap })).stdout;
      const msgs = extractDryRunTelegramMessages(logs).filter((m) => /worker[- ]?2|worker stt.*#?2/i.test(m.text));
      const alerts = msgs.filter((m) => m.kind === 'ALERT');
      const recs = msgs.filter((m) => m.kind === 'RECOVERY');
      if (alerts.length >= 1 && recs.length >= 1) return { done: true, value: { alerts, recs } };
      return { done: false, value: { alerts: alerts.length, recs: recs.length } };
    }, { timeoutMs: 25000, intervalMs: 2000, label: 'monitor-master dry-run ALERT + RECOVERY' });

    assert.equal(pair.alerts.length, 1, `Expected 1 ALERT, got ${pair.alerts.length}`);
    assert.equal(pair.recs.length, 1, `Expected 1 RECOVERY, got ${pair.recs.length}`);
    assert.ok(pair.alerts[0].incidentId, 'Missing Incident ID on ALERT');
    assert.equal(pair.recs[0].incidentId, pair.alerts[0].incidentId, 'Incident ID mismatch');
    const durMatch = pair.recs[0].text.match(/Durasi Gangguan:\s*([^\n]+)/i);
    assert.ok(durMatch, `Missing Durasi Gangguan in recovery:\n${pair.recs[0].text}`);
    assert.notEqual(durMatch[1].trim(), '0 detik', `Expected non-zero Durasi Gangguan after #102 fix, got '${durMatch[1].trim()}'`);

    report.metrics.kondisi1 = {
      downMs,
      recoveryMs,
      ui: uiCheck,
      incidentId: pair.alerts[0].incidentId,
      durasiGangguan: durMatch[1].trim(),
      alertText: pair.alerts[0].text,
      recoveryText: pair.recs[0].text,
    };
    return `worker-2 DOWN in ${downMs}ms (vm2=UP), Chrome live UI: w2=DOWN, vm2Down=false, flowing=${uiCheck.flowingCount}/paused=${uiCheck.pausedCount}, 0 console errors; recovery=${recoveryMs}ms; 1 ALERT + 1 RECOVERY matching ${pair.alerts[0].incidentId} with Durasi Gangguan=${durMatch[1].trim()}`;
  });

  // =========================================================================
  // KONDISI 2: Satu VM tidak terjangkau + Sinyal monitor hilang saat VM terjangkau
  // =========================================================================
  await runCase('kondisi_2', 'Kondisi 2 — VM tidak terjangkau (grouped incident) + sinyal monitor hilang (UNKNOWN) + UI 16/16 tests', async () => {
    const monTest = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'infra/monitor') });
    assert.equal(monTest.code, 0, `infra/monitor npm test failed:\n${monTest.stdout}\n${monTest.stderr}`);

    // Run targeted in-process verification of FullTopologyMonitor for VM2 unreachable & peer signal lost
    const { FullTopologyMonitor } = await import('../../infra/monitor/src/monitor.mjs');
    const { createTelegramNotifier } = await import('../../infra/monitor/src/telegram.mjs');
    const { VM_CHILDREN } = await import('../../infra/monitor/src/topology.mjs');

    const sent = [];
    const notifier = createTelegramNotifier({
      enabled: true,
      dryRun: false,
      botToken: 'dummy',
      chatId: '1',
      fetchImpl: async (_url, opts) => {
        sent.push(JSON.parse(opts.body).text);
        return { ok: true, status: 200, text: async () => '{"ok":true}' };
      },
      logger: { info() {}, warn() {}, error() {} },
    });

    let nowMs = Date.parse('2026-12-03T00:00:00.000Z');
    let vm2SshOk = true;
    let vm2PeerOk = true;
    const vm2Children = VM_CHILDREN.vm2;

    const engine = new FullTopologyMonitor({
      nodeId: 'monitor-master',
      sourceName: 'VM_MASTER',
      localHostId: 'vm-master',
      publicStatusEnabled: true,
      telegramEnabled: true,
      stateFilePath: '',
      failureThreshold: 3,
      intervalSec: 15,
      statusMaxAgeSec: 45,
      peerFreshMaxAgeSec: 45,
      localProbes: [{ id: 'caddy-master', kind: 'http', url: 'http://caddy:8080/caddy-health' }],
      hostSshProbes: { vm2: { host: '127.0.0.1', port: 22 } },
      peers: [{ hostId: 'vm2', monitorId: 'monitor-vm2', url: 'http://vm2.local:3210' }],
      notifier,
      nowFn: () => new Date(nowMs),
      probes: {
        tcp: async () => ({ ok: vm2SshOk, latencyMs: 5, error: vm2SshOk ? null : 'ETIMEDOUT' }),
        http: async () => ({ ok: true, statusCode: 200, latencyMs: 5, error: null }),
        fetchPeer: async () => {
          if (!vm2PeerOk) {
            return { ok: false, latencyMs: 5, snapshot: null, error: 'peer unreachable' };
          }
          const iso = new Date(nowMs).toISOString();
          const comps = {};
          for (const id of vm2Children) {
            if (id === 'monitor-vm2') continue;
            comps[id] = { ok: true, checkedAt: iso };
          }
          return {
            ok: true,
            latencyMs: 5,
            snapshot: { nodeId: 'monitor-vm2', hostId: 'vm2', generatedAt: iso, components: comps },
            error: null,
          };
        },
      },
    });

    // Baseline healthy cycle
    await engine.runOnce();
    let snap = engine.getPublicStatusSnapshot(new Date(nowMs));
    const mapOf = (s) => new Map(s.components.map((c) => [c.id, c.status]));
    assert.equal(mapOf(snap).get('vm2'), 'UP');
    assert.equal(mapOf(snap).get('worker-2'), 'UP');

    // Scenario 2B: Peer monitor signal lost while VM2 SSH stays UP -> vm2 stays UP, children become UNKNOWN
    vm2PeerOk = false;
    for (let i = 0; i < 4; i += 1) {
      nowMs += 15000;
      await engine.runOnce();
    }
    snap = engine.getPublicStatusSnapshot(new Date(nowMs));
    const mSignalLost = mapOf(snap);
    assert.equal(mSignalLost.get('vm2'), 'UP', 'VM2 must remain UP when SSH succeeds');
    for (const childId of vm2Children) {
      if (childId === 'monitor-vm2') continue;
      assert.equal(mSignalLost.get(childId), 'UNKNOWN', `Child ${childId} must be UNKNOWN when peer signal lost, got ${mSignalLost.get(childId)}`);
    }

    // Restore peer signal
    vm2PeerOk = true;
    nowMs += 15000;
    await engine.runOnce();
    await engine.flushNotifications();
    sent.length = 0;

    // Scenario 2A: BOTH SSH and peer fail 3 consecutive cycles -> vm2 DOWN, all children DOWN, strictly 1 grouped Telegram incident
    vm2SshOk = false;
    vm2PeerOk = false;
    for (let i = 0; i < 3; i += 1) {
      nowMs += 15000;
      await engine.runOnce();
    }
    await engine.flushNotifications();
    snap = engine.getPublicStatusSnapshot(new Date(nowMs));
    const mVmDown = mapOf(snap);
    assert.equal(mVmDown.get('vm2'), 'DOWN');
    for (const childId of vm2Children) {
      assert.equal(mVmDown.get(childId), 'DOWN', `Child ${childId} must be DOWN when vm2 DOWN, got ${mVmDown.get(childId)}`);
    }
    const alerts = sent.filter((t) => t.includes('🔴 GANGGUAN'));
    assert.equal(alerts.length, 1, `Must emit strictly 1 grouped VM alert, got ${alerts.length}`);
    assert.match(alerts[0], /VM2/i);
    assert.match(alerts[0], /tidak (?:dapat )?(?:ter|di)jangkau/i);

    // Recover VM2 after 45s -> 1 RECOVERY with matching Incident ID & non-zero duration
    nowMs += 45000;
    vm2SshOk = true;
    vm2PeerOk = true;
    await engine.runOnce();
    await engine.flushNotifications();
    const recs = sent.filter((t) => t.includes('🟢 PULIH'));
    assert.equal(recs.length, 1, `Expected 1 grouped recovery, got ${recs.length}`);
    const idA = alerts[0].match(/ID Insiden:\s*([^\n]+)/)?.[1]?.trim();
    const idR = recs[0].match(/ID Insiden:\s*([^\n]+)/)?.[1]?.trim();
    assert.ok(idA && idA === idR, `Incident ID mismatch: ${idA} vs ${idR}`);
    const dur = recs[0].match(/Durasi Gangguan:\s*([^\n]+)/)?.[1]?.trim();
    assert.notEqual(dur, '0 detik');
    engine.stop();
    const simParsed = {
      ok: true,
      groupedIncidentId: idA,
      groupedDurasi: dur,
      alertCount: alerts.length,
      recCount: recs.length,
      vm2ChildrenCount: vm2Children.length,
    };

    // Verify apps/admin_web 16/16 tests pass (covers UI VM-down crimson cascade + peer-signal-lost UNKNOWN)
    const webTest = await runCmd('npm', ['test'], { cwd: path.join(ROOT_DIR, 'apps/admin_web') });
    assert.equal(webTest.code, 0, `apps/admin_web npm test failed:\n${webTest.stdout}\n${webTest.stderr}`);
    const webSummary = webTest.stdout.split('\n').filter((l) => /Tests\s+\d+ passed/i.test(l)).slice(-1)[0]?.trim() || 'passed';
    const monSummary = monTest.stdout.split('\n').filter((l) => /pass \d+/i.test(l)).slice(-1)[0]?.trim() || 'passed';

    report.metrics.kondisi2 = { sim: simParsed, monitorTests: monSummary, webTests: webSummary };
    return `infra/monitor (${monSummary}) + targeted VM2 simulation PASS (2A: vm2 + ${simParsed.vm2ChildrenCount} children DOWN, 1 grouped ALERT + 1 RECOVERY ${simParsed.groupedIncidentId} durasi=${simParsed.groupedDurasi}, 0 child spam; 2B: SSH UP + peer lost -> vm2=UP, children=UNKNOWN); apps/admin_web (${webSummary}) PASS`;
  });

  // =========================================================================
  // KONDISI 3: Snapshot gagal terbaca berulang (Headless Chrome on live https://staging.farming403.my.id)
  // =========================================================================
  await runCase('kondisi_3', 'Kondisi 3 — Repeated /status/v1 fetch failures on live https://staging.farming403.my.id -> Kedaluwarsa + paused flow', async () => {
    const page = await launchChromePage({ width: 1440, height: 900 });
    try {
      let interceptFail = false;
      let failedCount = 0;

      await page.send('Fetch.enable', {
        patterns: [{ urlPattern: '*/status/v1*', requestStage: 'Request' }],
      });

      page.on('Fetch.requestPaused', async (params) => {
        try {
          if (!interceptFail) {
            await page.send('Fetch.continueRequest', { requestId: params.requestId });
          } else {
            failedCount += 1;
            await page.send('Fetch.fulfillRequest', {
              requestId: params.requestId,
              responseCode: 503,
              responseHeaders: [
                { name: 'Content-Type', value: 'application/json' },
                { name: 'Cache-Control', value: 'no-store' },
              ],
              body: Buffer.from(JSON.stringify({ error: 'Status snapshot unavailable or stale' })).toString('base64'),
            });
          }
        } catch {
          // Ignore teardown race
        }
      });

      // Step 1: Load live staging homepage cleanly with initial 200 /status/v1
      await page.navigate(PUBLIC_URL);
      const initial = await pollUntil(async () => {
        const snap = await page.evaluate(`(() => {
          const hero = document.querySelector('[data-stale]');
          const conns = Array.from(document.querySelectorAll('[data-connector]'));
          const flowing = conns.filter((c) => c.getAttribute('data-flowing') === 'true').length;
          const rows = document.querySelectorAll('tbody tr').length;
          return {
            stale: hero?.getAttribute('data-stale'),
            flowing,
            totalConns: conns.length,
            rows,
            bodyText: document.body.innerText.slice(0, 400),
          };
        })()`);
        return snap?.stale === 'false' && snap.flowing > 0 && snap.rows === 26
          ? { done: true, value: snap }
          : { done: false, value: snap };
      }, { timeoutMs: 25000, intervalMs: 500, label: 'initial live Normal state with active flow' });

      // Step 2: Force repeated 503 failures on /status/v1 across 2 consecutive manual polls
      interceptFail = true;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const prevFails = failedCount;
        await page.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => /Periksa sekarang/i.test(b.textContent || ''));
          if (btn) btn.click();
        })()`);
        await pollUntil(async () => (failedCount > prevFails ? { done: true } : { done: false }), {
          timeoutMs: 10000,
          intervalMs: 200,
          label: `intercepted 503 poll #${attempt}`,
        });
        await new Promise((r) => setTimeout(r, 600));
      }

      // Step 3: Verify retained snapshot + Kedaluwarsa badge + repeated-failure banner + ALL flow paused + 0 console errors
      const staleState = await pollUntil(async () => {
        const snap = await page.evaluate(`(() => {
          const hero = document.querySelector('[data-stale]');
          const conns = Array.from(document.querySelectorAll('[data-connector]'));
          const flowing = conns.filter((c) => c.getAttribute('data-flowing') === 'true').length;
          const paused = conns.filter((c) => c.getAttribute('data-flowing') === 'false').length;
          const rows = document.querySelectorAll('tbody tr').length;
          const text = document.body.innerText;
          return {
            stale: hero?.getAttribute('data-stale'),
            hasKedaluwarsa: /Kedaluwarsa/.test(text),
            hasRepeatedBanner: /gagal berulang \\(\\d+x\\)/i.test(text),
            bannerLine: text.split('\\n').find((l) => /gagal berulang/i.test(l)) || '',
            hasPausedBtn: /Animasi Dijeda \\(Kedaluwarsa\\)/i.test(text),
            flowing,
            paused,
            rows,
          };
        })()`);
        return snap?.stale === 'true' && snap.hasRepeatedBanner && snap.flowing === 0
          ? { done: true, value: snap }
          : { done: false, value: snap };
      }, { timeoutMs: 15000, intervalMs: 400, label: 'stale Kedaluwarsa state with paused flow' });

      assert.equal(staleState.stale, 'true');
      assert.equal(staleState.hasKedaluwarsa, true);
      assert.equal(staleState.hasRepeatedBanner, true);
      assert.equal(staleState.hasPausedBtn, true);
      assert.equal(staleState.flowing, 0, `Expected flowing=0 when stale, got ${staleState.flowing}`);
      assert.equal(staleState.paused, initial.totalConns, `All ${initial.totalConns} connectors must be paused`);
      assert.equal(staleState.rows, 26, 'Last snapshot (26 rows) must be retained');
      assert.equal(page.consoleErrors.length, 0, `Console errors: ${page.consoleErrors.join('; ')}`);
      assert.equal(page.pageExceptions.length, 0, `Page exceptions: ${page.pageExceptions.join('; ')}`);

      report.metrics.kondisi3 = {
        initialFlowing: initial.flowing,
        totalConns: initial.totalConns,
        intercepted503Count: failedCount,
        staleState,
        consoleErrors: page.consoleErrors.length,
      };
      return `Live Chrome on ${PUBLIC_URL}: initial Normal (flowing=${initial.flowing}/${initial.totalConns}, 26 rows) -> after ${failedCount}x 503 polls: data-stale=true, Kedaluwarsa badge + banner ('${staleState.bannerLine.trim()}'), last snapshot retained (26 rows), flowing=0/${staleState.paused} paused, 0 console errors`;
    } finally {
      await page.close();
    }
  });

  // =========================================================================
  // Post-test steady-state check across all 3 VMs + live Cloudflare /status/v1
  // =========================================================================
  await runCase('steady_state', 'Post-test steady state (18/18 containers healthy & live /status/v1 24 UP + 2 UNMONITORED)', async () => {
    const pub = await fetchStatusV1(`${PUBLIC_URL}/status/v1`);
    const byId = assertValidStatusV1Response(pub);
    const counts = {};
    for (const c of byId.values()) counts[c.status] = (counts[c.status] || 0) + 1;
    assert.equal(counts.UP, 24, `Expected 24 UP, got ${JSON.stringify(counts)}`);
    assert.equal(counts.UNMONITORED, 2, `Expected 2 UNMONITORED, got ${JSON.stringify(counts)}`);

    let totalUp = 0;
    const perVm = {};
    for (const role of ['master', 'vm1', 'vm2']) {
      const r = await sshExec(targets, role, 'docker ps --filter name=presensi- --format "{{.Names}}\t{{.Status}}"', { envMap });
      const lines = r.stdout.split('\n').filter(Boolean);
      perVm[role] = lines.length;
      for (const l of lines) {
        assert.match(l, /\tUp\b/, `Container not Up on ${role}: ${l}`);
        assert.doesNotMatch(l, /unhealthy|restarting/i, `Unhealthy container on ${role}: ${l}`);
        totalUp += 1;
      }
    }
    assert.equal(totalUp, 18, `Expected 18 project containers Up, got ${totalUp}`);
    report.metrics.steadyState = { totalUp, perVm, publicCounts: counts };
    return `${totalUp}/18 containers healthy (master=${perVm.master}, vm1=${perVm.vm1}, vm2=${perVm.vm2}); live ${PUBLIC_URL}/status/v1 HTTP 200, Cache-Control: no-store, 24 UP + 2 UNMONITORED`;
  });

  report.finishedAt = new Date().toISOString();
  await fs.writeFile(RESULT_PATH, JSON.stringify(report, null, 2));
  const passed = report.results.filter((r) => r.status === 'PASS').length;
  const failed = report.results.filter((r) => r.status === 'FAIL').length;
  console.log(`\n3-Conditions verification summary: ${passed}/${report.results.length} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
