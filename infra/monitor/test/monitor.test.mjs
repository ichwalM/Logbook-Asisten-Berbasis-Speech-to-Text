import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FullTopologyMonitor,
  PUBLIC_COMPONENT_IDS,
  createMonitorHttpServer,
  createTelegramNotifier,
  formatDurationId,
  formatWitaTimestamp,
  isPrivateOrTailscaleAddress,
} from '../src/monitor.mjs';
import { DEFAULT_STATUS_PAGE_URL } from '../src/telegram.mjs';

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

function makeClock(startIso = '2026-12-03T01:00:00.000Z') {
  let currentMs = Date.parse(startIso);
  return {
    now: () => new Date(currentMs),
    advanceSec: (sec) => {
      currentMs += sec * 1000;
    },
  };
}

function makeFreshPeerSnapshot(nodeId, hostId, nowIso, componentOks = {}, hostSsh = {}) {
  const components = {};
  for (const [id, ok] of Object.entries(componentOks)) {
    components[id] = { ok, checkedAt: nowIso };
  }
  return {
    ok: true,
    latencyMs: 5,
    error: null,
    snapshot: {
      nodeId,
      hostId,
      generatedAt: nowIso,
      components,
      hostSsh,
    },
  };
}

async function startServer(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

test('GET /status/v1 enforces strict 26-ID allowlist, Cache-Control: no-store, UNMONITORED/UNKNOWN rules, and 503 when empty or stale', async () => {
  const clock = makeClock('2026-12-03T02:00:00.000Z');
  const token = 'test-internal-token-secret-xyz';

  const engine = new FullTopologyMonitor({
    nodeId: 'monitor-master',
    sourceName: 'VM_MASTER',
    localHostId: 'vm-master',
    publicStatusEnabled: true,
    telegramEnabled: true,
    internalToken: token,
    statusMaxAgeSec: 45,
    localProbes: [
      { id: 'caddy-master', kind: 'http', url: 'http://caddy:8080/caddy-health' },
      { id: 'tunnel-master', kind: 'http', url: 'http://cloudflared:2000/ready' },
      { id: 'mysql-node3', kind: 'tcp', host: '100.118.113.122', port: 3307 },
      { id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' },
    ],
    hostSshProbes: {
      vm1: { host: '100.125.42.2', port: 22 },
      vm2: { host: '100.110.1.65', port: 22 },
    },
    peers: [
      { hostId: 'vm1', monitorId: 'monitor-vm1', url: 'http://100.125.42.2:3210' },
      { hostId: 'vm2', monitorId: 'monitor-vm2', url: 'http://100.110.1.65:3210' },
    ],
    probes: {
      tcp: async () => ({ ok: true, latencyMs: 4, error: null }),
      http: async () => ({ ok: true, statusCode: 200, latencyMs: 8, error: null }),
      fetchPeer: async ({ url }) => {
        const nowIso = clock.now().toISOString();
        if (url.includes('100.125.42.2')) {
          return makeFreshPeerSnapshot('monitor-vm1', 'vm1', nowIso, {
            'api-1': true,
            'worker-1': true,
            'mysql-node1': true,
            'mysql-router-1': true,
            'minio-1': true,
            // router-a & router-b intentionally omitted (unvalidated)
          });
        }
        return makeFreshPeerSnapshot('monitor-vm2', 'vm2', nowIso, {
          'caddy-vm2': true,
          'tunnel-vm2': true,
          'api-2': true,
          'worker-2': true,
          'mysql-node2': true,
          'mysql-router-2': true,
          'minio-2': true,
        });
      },
    },
    nowFn: clock.now,
    logger: silentLogger,
  });

  const server = createMonitorHttpServer(engine, { internalToken: token });
  const baseUrl = await startServer(server);

  try {
    // 1. Before first tick -> HTTP 503 + Cache-Control: no-store
    const preRes = await fetch(`${baseUrl}/status/v1`);
    assert.equal(preRes.status, 503);
    assert.equal(preRes.headers.get('cache-control'), 'no-store');
    const preBody = await preRes.json();
    assert.deepEqual(Object.keys(preBody), ['error']);

    // 2. After first tick -> HTTP 200 + strict allowlist
    await engine.runOnce();
    const res = await fetch(`${baseUrl}/status/v1`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const rawText = await res.text();

    // Must never leak internal URLs, IPs, or tokens
    assert.ok(!rawText.includes(token));
    assert.ok(!rawText.includes('100.125.42.2'));
    assert.ok(!rawText.includes('caddy:8080'));
    assert.ok(!rawText.includes('cloudflared:2000'));

    const body = JSON.parse(rawText);
    assert.deepEqual(Object.keys(body).sort(), ['components', 'updatedAt']);
    assert.equal(body.updatedAt, '2026-12-03T02:00:00.000Z');
    assert.equal(body.components.length, 26);
    assert.deepEqual(
      body.components.map((c) => c.id),
      PUBLIC_COMPONENT_IDS,
    );

    for (const item of body.components) {
      assert.deepEqual(Object.keys(item).sort(), ['checkedAt', 'id', 'status']);
    }

    const byId = Object.fromEntries(body.components.map((c) => [c.id, c]));
    // UNMONITORED always null checkedAt
    assert.deepEqual(byId['vm-router-a'], { id: 'vm-router-a', status: 'UNMONITORED', checkedAt: null });
    assert.deepEqual(byId['vm-router-b'], { id: 'vm-router-b', status: 'UNMONITORED', checkedAt: null });
    // Unvalidated routers report UNKNOWN with null checkedAt (never fake UP)
    assert.deepEqual(byId['router-a'], { id: 'router-a', status: 'UNKNOWN', checkedAt: null });
    assert.deepEqual(byId['router-b'], { id: 'router-b', status: 'UNKNOWN', checkedAt: null });
    // Probed components are UP with UTC ISO checkedAt
    assert.equal(byId['vm-master'].status, 'UP');
    assert.equal(byId['vm1'].status, 'UP');
    assert.equal(byId['vm2'].status, 'UP');
    assert.equal(byId['api-1'].status, 'UP');
    assert.equal(byId['worker-2'].status, 'UP');
    assert.equal(byId['public-ingress'].status, 'UP');
    assert.equal(byId['monitor-vm2'].status, 'UP');

    // 3. Stale snapshot (>45s) -> HTTP 503
    clock.advanceSec(46);
    const staleRes = await fetch(`${baseUrl}/status/v1`);
    assert.equal(staleRes.status, 503);
    assert.equal(staleRes.headers.get('cache-control'), 'no-store');
  } finally {
    engine.stop();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /internal/v1/local-snapshot requires valid X-Monitor-Token and private/Tailscale network', async () => {
  const token = 'secret-mesh-token-999';
  const engine = new FullTopologyMonitor({
    nodeId: 'monitor-vm2',
    sourceName: 'VM2',
    localHostId: 'vm2',
    publicStatusEnabled: false,
    telegramEnabled: false,
    internalToken: token,
    localProbes: [{ id: 'api-2', kind: 'http', url: 'http://api-2:3000/api/v1/health' }],
    probes: {
      http: async () => ({ ok: true, statusCode: 200, latencyMs: 5, error: null }),
    },
    logger: silentLogger,
  });

  await engine.runOnce();
  const server = createMonitorHttpServer(engine, { internalToken: token });
  const baseUrl = await startServer(server);

  try {
    // Missing token -> 401
    const noTok = await fetch(`${baseUrl}/internal/v1/local-snapshot`);
    assert.equal(noTok.status, 401);

    // Wrong token -> 401
    const badTok = await fetch(`${baseUrl}/internal/v1/local-snapshot`, {
      headers: { 'x-monitor-token': 'wrong-token' },
    });
    assert.equal(badTok.status, 401);

    // Valid token -> 200
    const okRes = await fetch(`${baseUrl}/internal/v1/local-snapshot`, {
      headers: { 'x-monitor-token': token },
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.nodeId, 'monitor-vm2');
    assert.equal(body.hostId, 'vm2');
    assert.equal(body.components['api-2'].ok, true);

    // monitor-vm2 never serves public /status/v1 (503)
    const pubRes = await fetch(`${baseUrl}/status/v1`);
    assert.equal(pubRes.status, 503);
  } finally {
    engine.stop();
    await new Promise((resolve) => server.close(resolve));
  }

  // Private / Tailscale IP validator checks
  assert.equal(isPrivateOrTailscaleAddress('127.0.0.1'), true);
  assert.equal(isPrivateOrTailscaleAddress('::ffff:100.118.113.122'), true);
  assert.equal(isPrivateOrTailscaleAddress('100.125.42.2'), true);
  assert.equal(isPrivateOrTailscaleAddress('172.18.0.4'), true);
  assert.equal(isPrivateOrTailscaleAddress('10.0.0.5'), true);
  assert.equal(isPrivateOrTailscaleAddress('8.8.8.8'), false);
  assert.equal(isPrivateOrTailscaleAddress('1.1.1.1'), false);
  assert.equal(isPrivateOrTailscaleAddress('100.128.0.1'), false);
});

test('Service 1st-fail DEGRADED, 3x-fail DOWN, single-owner Telegram format (WITA + Incident ID + duration), and zero alerts on monitor-vm2', async () => {
  const clock = makeClock('2026-12-03T03:00:00.000Z'); // 11:00:00 WITA
  let api1Ok = true;
  let api2Ok = true;
  let routerAOk = true;
  let publicIngressOk = true;

  const sentMaster = [];
  const notifierMaster = createTelegramNotifier({
    enabled: true,
    dryRun: true,
    logger: silentLogger,
  });
  const origSend = notifierMaster.send;
  notifierMaster.send = async (text, meta) => {
    sentMaster.push({ text, meta });
    return origSend(text, meta);
  };

  let incCounter = 0;
  const masterEngine = new FullTopologyMonitor({
    nodeId: 'monitor-master',
    sourceName: 'VM_MASTER',
    localHostId: 'vm-master',
    publicStatusEnabled: true,
    telegramEnabled: true,
    failureThreshold: 3,
    localProbes: [
      { id: 'caddy-master', kind: 'http', url: 'http://caddy:8080/caddy-health' },
      { id: 'tunnel-master', kind: 'http', url: 'http://cloudflared:2000/ready' },
      { id: 'mysql-node3', kind: 'tcp', host: '100.118.113.122', port: 3307 },
      { id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' },
      { id: 'router-a', kind: 'http', url: 'https://router-a.example/v1/models/stt' },
    ],
    hostSshProbes: {
      vm1: { host: '100.125.42.2', port: 22 },
      vm2: { host: '100.110.1.65', port: 22 },
    },
    peers: [
      { hostId: 'vm1', monitorId: 'monitor-vm1', url: 'http://100.125.42.2:3210' },
      { hostId: 'vm2', monitorId: 'monitor-vm2', url: 'http://100.110.1.65:3210' },
    ],
    notifier: notifierMaster,
    incidentIdFn: () => `INC-20261203-00000${++incCounter}`,
    nowFn: clock.now,
    probes: {
      tcp: async () => ({ ok: true, latencyMs: 3, error: null }),
      http: async ({ url }) => {
        if (url.includes('staging.farming403.my.id')) return { ok: publicIngressOk, statusCode: publicIngressOk ? 200 : 502, latencyMs: 10, error: null };
        if (url.includes('router-a')) return { ok: routerAOk, statusCode: routerAOk ? 200 : 503, latencyMs: 10, error: null };
        return { ok: true, statusCode: 200, latencyMs: 5, error: null };
      },
      fetchPeer: async ({ url }) => {
        const nowIso = clock.now().toISOString();
        if (url.includes('100.125.42.2')) {
          return makeFreshPeerSnapshot('monitor-vm1', 'vm1', nowIso, {
            'api-1': api1Ok,
            'worker-1': true,
            'mysql-node1': true,
            'mysql-router-1': true,
            'minio-1': true,
          });
        }
        return makeFreshPeerSnapshot('monitor-vm2', 'vm2', nowIso, {
          'caddy-vm2': true,
          'tunnel-vm2': true,
          'api-2': api2Ok,
          'worker-2': true,
          'mysql-node2': true,
          'mysql-router-2': true,
          'minio-2': true,
        });
      },
    },
    logger: silentLogger,
  });

  // Baseline UP
  await masterEngine.runOnce();
  assert.equal(sentMaster.length, 0);

  // Fail api-1 (owned by VM_MASTER) AND public-ingress (owned by VM1, NOT VM_MASTER!)
  api1Ok = false;
  publicIngressOk = false;

  // Cycle 1 -> DEGRADED, 0 alerts
  clock.advanceSec(15);
  let snap = await masterEngine.runOnce();
  await masterEngine.flushNotifications();
  assert.equal(snap.components.find((c) => c.id === 'api-1').status, 'DEGRADED');
  assert.equal(snap.components.find((c) => c.id === 'public-ingress').status, 'DEGRADED');
  assert.equal(sentMaster.length, 0);

  // Cycle 2 -> DEGRADED, 0 alerts
  clock.advanceSec(15);
  snap = await masterEngine.runOnce();
  await masterEngine.flushNotifications();
  assert.equal(snap.components.find((c) => c.id === 'api-1').status, 'DEGRADED');
  assert.equal(sentMaster.length, 0);

  // Cycle 3 -> DOWN; VM_MASTER alerts ONLY for api-1 (NOT public-ingress!)
  clock.advanceSec(15);
  snap = await masterEngine.runOnce();
  await masterEngine.flushNotifications();
  assert.equal(snap.components.find((c) => c.id === 'api-1').status, 'DOWN');
  assert.equal(snap.components.find((c) => c.id === 'public-ingress').status, 'DOWN');
  assert.equal(sentMaster.length, 1);

  const alertMsg = sentMaster[0].text;
  assert.match(alertMsg, /^🔴 GANGGUAN — API #1 \(VM1\)/);
  assert.match(alertMsg, /WITA/);
  assert.match(alertMsg, /INC-20261203-000001/);
  assert.ok(alertMsg.includes(DEFAULT_STATUS_PAGE_URL));
  assert.ok(!alertMsg.includes('http://api-1'));
  assert.ok(!alertMsg.includes('100.125.42.2'));

  // Cycle 4 still down -> no duplicate alert
  clock.advanceSec(15);
  await masterEngine.runOnce();
  await masterEngine.flushNotifications();
  assert.equal(sentMaster.length, 1);

  // Cycle 5 recover (after 60s since detection at Cycle 3 -> Cycle 5 is +30s; let's advance 45s -> total 60s)
  clock.advanceSec(45);
  api1Ok = true;
  publicIngressOk = true;
  snap = await masterEngine.runOnce();
  await masterEngine.flushNotifications();
  assert.equal(snap.components.find((c) => c.id === 'api-1').status, 'UP');
  assert.equal(sentMaster.length, 2);

  const recMsg = sentMaster[1].text;
  assert.match(recMsg, /^🟢 PULIH — API #1 \(VM1\)/);
  assert.match(recMsg, /WITA/);
  assert.match(recMsg, /INC-20261203-000001/); // exact matching Incident ID
  assert.match(recMsg, /Durasi Gangguan: 1 menit/); // 15 + 45 = 60s
  assert.ok(recMsg.includes(DEFAULT_STATUS_PAGE_URL));

  // Verify monitor-vm2 NEVER sends Telegram even when forced enabled=true
  const sentVm2 = [];
  const vm2Engine = new FullTopologyMonitor({
    nodeId: 'monitor-vm2',
    sourceName: 'VM2',
    localHostId: 'vm2',
    publicStatusEnabled: false,
    telegramEnabled: true, // must be forced false for monitor-vm2
    failureThreshold: 1,
    localProbes: [{ id: 'api-2', kind: 'http', url: 'http://api-2:3000/api/v1/health' }],
    notifier: {
      send: async (t) => {
        sentVm2.push(t);
      },
    },
    probes: {
      http: async () => ({ ok: false, statusCode: 500, latencyMs: 5, error: 'HTTP 500' }),
    },
    logger: silentLogger,
  });
  await vm2Engine.runOnce();
  await vm2Engine.runOnce();
  await vm2Engine.flushNotifications();
  assert.equal(sentVm2.length, 0);

  masterEngine.stop();
  vm2Engine.stop();
});

test('VM health correlation: SSH fail + peer fresh => DEGRADED; SSH up + peer lost => child UNKNOWN; both fail 3x => 1 grouped VM incident suppressing child alerts', async () => {
  const clock = makeClock('2026-12-03T04:00:00.000Z');
  let vm1SshOk = true;
  let vm1PeerOk = true;

  const sent = [];
  const engine = new FullTopologyMonitor({
    nodeId: 'monitor-master',
    sourceName: 'VM_MASTER',
    localHostId: 'vm-master',
    publicStatusEnabled: true,
    telegramEnabled: true,
    failureThreshold: 3,
    localProbes: [
      { id: 'caddy-master', kind: 'http', url: 'http://caddy:8080/caddy-health' },
      { id: 'tunnel-master', kind: 'http', url: 'http://cloudflared:2000/ready' },
      { id: 'mysql-node3', kind: 'tcp', host: '100.118.113.122', port: 3307 },
      { id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' },
    ],
    hostSshProbes: {
      vm1: { host: '100.125.42.2', port: 22 },
      vm2: { host: '100.110.1.65', port: 22 },
    },
    peers: [
      { hostId: 'vm1', monitorId: 'monitor-vm1', url: 'http://100.125.42.2:3210' },
      { hostId: 'vm2', monitorId: 'monitor-vm2', url: 'http://100.110.1.65:3210' },
    ],
    notifier: {
      send: async (text, meta) => {
        sent.push({ text, meta });
        return { delivered: true };
      },
    },
    incidentIdFn: () => 'INC-VM1-GROUPED',
    nowFn: clock.now,
    probes: {
      tcp: async ({ host }) => {
        if (host === '100.125.42.2') return { ok: vm1SshOk, latencyMs: 5, error: vm1SshOk ? null : 'refused' };
        return { ok: true, latencyMs: 3, error: null };
      },
      http: async () => ({ ok: true, statusCode: 200, latencyMs: 4, error: null }),
      fetchPeer: async ({ url }) => {
        const nowIso = clock.now().toISOString();
        if (url.includes('100.125.42.2')) {
          if (!vm1PeerOk) return { ok: false, latencyMs: 5000, snapshot: null, error: 'timeout' };
          return makeFreshPeerSnapshot('monitor-vm1', 'vm1', nowIso, {
            'api-1': true,
            'worker-1': true,
            'mysql-node1': true,
            'mysql-router-1': true,
            'minio-1': true,
          });
        }
        return makeFreshPeerSnapshot('monitor-vm2', 'vm2', nowIso, {
          'caddy-vm2': true,
          'tunnel-vm2': true,
          'api-2': true,
          'worker-2': true,
          'mysql-node2': true,
          'mysql-router-2': true,
          'minio-2': true,
        });
      },
    },
    logger: silentLogger,
  });

  // Scenario A: SSH fails while peer local snapshot is fresh -> VM1 stays DEGRADED (even for 4 cycles), 0 alerts, children remain UP
  vm1SshOk = false;
  vm1PeerOk = true;
  for (let i = 0; i < 4; i++) {
    clock.advanceSec(15);
    const snap = await engine.runOnce();
    const byId = Object.fromEntries(snap.components.map((c) => [c.id, c]));
    assert.equal(byId.vm1.status, 'DEGRADED');
    assert.equal(byId['api-1'].status, 'UP');
    assert.equal(byId['monitor-vm1'].status, 'UP');
  }
  await engine.flushNotifications();
  assert.equal(sent.length, 0);

  // Scenario B: SSH UP, but peer monitor stops -> VM1 UP, monitor-vm1 DEGRADED, child services UNKNOWN (no false child alerts)
  vm1SshOk = true;
  vm1PeerOk = false;
  clock.advanceSec(15);
  let snap = await engine.runOnce();
  let byId = Object.fromEntries(snap.components.map((c) => [c.id, c]));
  assert.equal(byId.vm1.status, 'UP');
  assert.equal(byId['monitor-vm1'].status, 'DEGRADED');
  assert.equal(byId['api-1'].status, 'UNKNOWN');
  assert.equal(byId['minio-1'].status, 'UNKNOWN');
  await engine.flushNotifications();
  assert.equal(sent.length, 0);

  // Scenario C: BOTH SSH and peer local snapshot fail for 3 cycles -> VM1 DOWN + 1 grouped VM alert, zero child alerts
  vm1SshOk = false;
  vm1PeerOk = false;

  clock.advanceSec(15);
  snap = await engine.runOnce();
  assert.equal(snap.components.find((c) => c.id === 'vm1').status, 'DEGRADED');

  clock.advanceSec(15);
  snap = await engine.runOnce();
  assert.equal(snap.components.find((c) => c.id === 'vm1').status, 'DEGRADED');
  assert.equal(sent.length, 0);

  clock.advanceSec(15);
  snap = await engine.runOnce();
  await engine.flushNotifications();
  byId = Object.fromEntries(snap.components.map((c) => [c.id, c]));
  assert.equal(byId.vm1.status, 'DOWN');
  assert.equal(byId['api-1'].status, 'DOWN');
  assert.equal(byId['worker-1'].status, 'DOWN');
  assert.equal(byId['mysql-node1'].status, 'DOWN');
  assert.equal(byId['monitor-vm1'].status, 'DOWN');

  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^🔴 GANGGUAN — VM1/);
  assert.match(sent[0].text, /INC-VM1-GROUPED/);
  assert.match(sent[0].text, /API #1/);
  assert.match(sent[0].text, /MinIO #1/);

  // Recovery -> 1 recovery alert with matching Incident ID
  vm1SshOk = true;
  vm1PeerOk = true;
  clock.advanceSec(30);
  snap = await engine.runOnce();
  await engine.flushNotifications();
  assert.equal(snap.components.find((c) => c.id === 'vm1').status, 'UP');
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /^🟢 PULIH — VM1/);
  assert.match(sent[1].text, /INC-VM1-GROUPED/);
  assert.match(sent[1].text, /Durasi Gangguan: 30 detik/);

  engine.stop();
});

test('Restarting monitor mid-incident loads /data/monitor-state.json: zero duplicate alert and matching Incident ID on recovery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'presensi-mon-'));
  const stateFilePath = path.join(tmpDir, 'monitor-state.json');
  const clock = makeClock('2026-12-03T05:00:00.000Z');
  let publicIngressOk = false;
  const sent = [];

  const makeEngine = (incId) =>
    new FullTopologyMonitor({
      nodeId: 'monitor-vm1',
      sourceName: 'VM1',
      localHostId: 'vm1',
      publicStatusEnabled: true,
      telegramEnabled: true,
      failureThreshold: 3,
      stateFilePath,
      localProbes: [
        { id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' },
      ],
      notifier: {
        send: async (text, meta) => {
          sent.push({ text, meta });
          return { delivered: true };
        },
      },
      incidentIdFn: () => incId,
      nowFn: clock.now,
      probes: {
        http: async () => ({ ok: publicIngressOk, statusCode: publicIngressOk ? 200 : 503, latencyMs: 5, error: null }),
      },
      logger: silentLogger,
    });

  try {
    // Instance 1 detects 3x failure -> sends alert with INC-PERSIST-01
    const e1 = makeEngine('INC-PERSIST-01');
    for (let i = 0; i < 3; i++) {
      clock.advanceSec(15);
      await e1.runOnce();
    }
    await e1.flushNotifications();
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /INC-PERSIST-01/);
    e1.stop();

    // Verify state file exists on disk
    assert.ok(fs.existsSync(stateFilePath));

    // Instance 2 boots after container restart while public-ingress is STILL DOWN
    const e2 = makeEngine('INC-SHOULD-NOT-BE-USED');
    clock.advanceSec(15);
    await e2.runOnce();
    clock.advanceSec(15);
    await e2.runOnce();
    await e2.flushNotifications();
    // Strictly ZERO duplicate alert!
    assert.equal(sent.length, 1);

    // Now public-ingress recovers 75s after detection -> Instance 2 sends recovery with EXACT SAME INC-PERSIST-01!
    publicIngressOk = true;
    clock.advanceSec(45);
    await e2.runOnce();
    await e2.flushNotifications();
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /^🟢 PULIH — Akses Publik/);
    assert.match(sent[1].text, /INC-PERSIST-01/);
    assert.match(sent[1].text, /Durasi Gangguan: 1 menit 15 detik/);
    e2.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Async Telegram dispatcher does NOT block the probe loop when Telegram is slow or transiently failing', async () => {
  const clock = makeClock('2026-12-03T06:00:00.000Z');
  let attempts = 0;
  const delivered = [];

  const engine = new FullTopologyMonitor({
    nodeId: 'monitor-vm1',
    sourceName: 'VM1',
    localHostId: 'vm1',
    publicStatusEnabled: true,
    telegramEnabled: true,
    failureThreshold: 1,
    retryBackoffMs: 30,
    localProbes: [{ id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' }],
    notifier: {
      send: async (text) => {
        attempts += 1;
        await new Promise((r) => setTimeout(r, 150));
        if (attempts === 1) {
          throw new Error('Simulated Telegram 502');
        }
        delivered.push(text);
        return { delivered: true };
      },
    },
    incidentIdFn: () => 'INC-ASYNC-1',
    nowFn: clock.now,
    probes: {
      http: async () => ({ ok: false, statusCode: 500, latencyMs: 2, error: 'HTTP 500' }),
    },
    logger: silentLogger,
  });

  try {
    const started = Date.now();
    const snap = await engine.runOnce();
    const elapsedMs = Date.now() - started;

    // runOnce() MUST finish immediately without waiting for the 150ms slow Telegram call!
    assert.ok(elapsedMs < 100, `Expected runOnce() to return non-blocking (<100ms), got ${elapsedMs}ms`);
    assert.equal(snap.components.find((c) => c.id === 'public-ingress').status, 'DOWN');

    // Background queue retries and delivers after transient failure
    await engine.flushNotifications({ maxWaitMs: 1500 });
    assert.equal(attempts, 2);
    assert.equal(delivered.length, 1);
    assert.match(delivered[0], /INC-ASYNC-1/);
  } finally {
    engine.stop();
  }
});

test('WITA timestamp and Indonesian duration formatters', () => {
  const wita = formatWitaTimestamp(new Date('2026-12-03T01:30:45.000Z'));
  assert.equal(wita, '2026-12-03 09:30:45 WITA');
  assert.equal(formatDurationId(0), '0 detik');
  assert.equal(formatDurationId(45), '45 detik');
  assert.equal(formatDurationId(125), '2 menit 5 detik');
  assert.equal(formatDurationId(3665), '1 jam 1 menit 5 detik');
});

test('restart keeps pending infrastructure alerts and drops old 9Router alerts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'presensi-filter-outbox-'));
  const stateFilePath = path.join(tmpDir, 'monitor-state.json');
  fs.writeFileSync(stateFilePath, JSON.stringify({ version: 1, outbox: [
    { type: 'alert', componentId: 'router-a', incidentId: 'ROUTER' },
    { type: 'alert', componentId: 'api-1', incidentId: 'API' },
  ] }));
  const engine = new FullTopologyMonitor({ nodeId: 'monitor-master', telegramEnabled: true, stateFilePath, logger: silentLogger });
  try {
    assert.deepEqual(engine.dispatcher.getOutbox().map((item) => item.incidentId), ['API']);
  } finally {
    engine.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('monitor-vm1 alerts for VM_MASTER and public ingress and keeps 9Router status visible', async () => {
  const clock = makeClock('2026-12-03T07:00:00.000Z');
  const sent = [];

  const engine = new FullTopologyMonitor({
    nodeId: 'monitor-vm1',
    sourceName: 'VM1',
    localHostId: 'vm1',
    publicStatusEnabled: true,
    telegramEnabled: true,
    failureThreshold: 3,
    localProbes: [
      { id: 'api-1', kind: 'http', url: 'http://api-1:3000/api/v1/health' },
      { id: 'router-a', kind: 'http', url: 'https://router-a.example/v1/models/stt' },
      { id: 'router-b', kind: 'http', url: 'https://router-b.example/v1/models/stt' },
      { id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' },
    ],
    hostSshProbes: {
      'vm-master': { host: '100.118.113.122', port: 22 },
      vm2: { host: '100.110.1.65', port: 22 },
    },
    peers: [
      { hostId: 'vm-master', monitorId: 'monitor-master', url: 'http://100.118.113.122:3210' },
      { hostId: 'vm2', monitorId: 'monitor-vm2', url: 'http://100.110.1.65:3210' },
    ],
    notifier: {
      send: async (text, meta) => {
        sent.push({ text, meta });
        return { delivered: true };
      },
    },
    nowFn: clock.now,
    probes: {
      tcp: async () => ({ ok: true, latencyMs: 3, error: null }),
      http: async () => ({ ok: false, statusCode: 503, latencyMs: 5, error: 'HTTP 503' }),
      fetchPeer: async ({ url }) => {
        const nowIso = clock.now().toISOString();
        if (url.includes('100.118.113.122')) {
          return makeFreshPeerSnapshot('monitor-master', 'vm-master', nowIso, {
            'caddy-master': false,
            'tunnel-master': true,
            'mysql-node3': true,
          });
        }
        return makeFreshPeerSnapshot('monitor-vm2', 'vm2', nowIso, {
          'caddy-vm2': false,
          'tunnel-vm2': true,
          'api-2': false,
          'worker-2': true,
          'mysql-node2': true,
          'mysql-router-2': true,
          'minio-2': true,
        });
      },
    },
    logger: silentLogger,
  });

  try {
    for (let i = 0; i < 3; i++) {
      clock.advanceSec(15);
      await engine.runOnce();
    }
    await engine.flushNotifications();

    const status = Object.fromEntries(engine.getPublicStatusSnapshot(clock.now()).components.map((c) => [c.id, c.status]));
    assert.equal(status['router-a'], 'DOWN');
    assert.equal(status['router-b'], 'DOWN');
    const alertedIds = sent.map((s) => s.meta.componentId).sort();
    assert.deepEqual(alertedIds, ['caddy-master', 'public-ingress']);
  } finally {
    engine.stop();
  }
});

test('Persisted null incidentStartedAtMs never coerces to 0 and reports accurate recovery duration (>0 detik)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'presensi-mon-null-'));
  const stateFilePath = path.join(tmpDir, 'monitor-state.json');
  const clock = makeClock('2026-12-03T08:00:00.000Z');
  let publicIngressOk = true;
  const sent = [];

  // Pre-seed persisted healthy state where incidentStartedAtMs is explicitly null (standard disk format)
  fs.writeFileSync(
    stateFilePath,
    JSON.stringify({
      version: 1,
      updatedAt: '2026-12-03T07:59:45.000Z',
      components: {
        'public-ingress': {
          status: 'UP',
          checkedAt: '2026-12-03T07:59:45.000Z',
          consecutiveFailures: 0,
          incidentId: null,
          incidentStartedAtMs: null,
          alertQueued: false,
          alertSent: false,
          impactSummary: null,
        },
      },
      outbox: [],
    }),
  );

  const engine = new FullTopologyMonitor({
    nodeId: 'monitor-vm1',
    sourceName: 'VM1',
    localHostId: 'vm1',
    publicStatusEnabled: true,
    telegramEnabled: true,
    failureThreshold: 3,
    stateFilePath,
    localProbes: [{ id: 'public-ingress', kind: 'http', url: 'https://staging.farming403.my.id/caddy-health' }],
    notifier: {
      send: async (text, meta) => {
        sent.push({ text, meta });
        return { delivered: true };
      },
    },
    incidentIdFn: () => 'INC-NULL-GUARD-01',
    nowFn: clock.now,
    probes: {
      http: async () => ({ ok: publicIngressOk, statusCode: publicIngressOk ? 200 : 503, latencyMs: 5, error: null }),
    },
    logger: silentLogger,
  });

  try {
    // 3 consecutive failures -> outage detected at +45s
    publicIngressOk = false;
    for (let i = 0; i < 3; i++) {
      clock.advanceSec(15);
      await engine.runOnce();
    }
    await engine.flushNotifications();
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /INC-NULL-GUARD-01/);

    // Recover 30s after detection -> duration MUST be "30 detik" (NOT "0 detik"!)
    publicIngressOk = true;
    clock.advanceSec(30);
    await engine.runOnce();
    await engine.flushNotifications();
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /^🟢 PULIH — Akses Publik/);
    assert.match(sent[1].text, /INC-NULL-GUARD-01/);
    assert.match(sent[1].text, /Durasi Gangguan: 30 detik/);
  } finally {
    engine.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
