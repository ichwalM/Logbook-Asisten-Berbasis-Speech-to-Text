import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { apiRequest, pollUntil, randomId, sha256Buffer, sha256File, uploadMultipartAudio } from './lib/http.mjs';
import { ROOT_DIR, runCmd } from './lib/docker.mjs';
import { loadSshTargets, loadStagingEnvMap, remoteCompose, remoteMysqlQuery, sshExec } from './lib/staging.mjs';

const STAGING_URL = process.env.STAGING_PUBLIC_URL || 'https://staging.farming403.my.id';
const AUDIO_FIXTURE = path.join(ROOT_DIR, 'tests/e2e/fixtures/sample-logbook.m4a');

const report = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  stagingUrl: STAGING_URL,
  metrics: {},
  tests: [],
};

async function runTest(name, fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    const elapsedMs = Date.now() - startedAt;
    report.tests.push({ name, status: 'PASS', elapsedMs, detail });
    console.log(`[PASS] ${name} (${elapsedMs}ms)${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    report.tests.push({ name, status: 'FAIL', elapsedMs, error: err.message });
    console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
  }
}

async function loginStaging(loginValue, password) {
  const res = await apiRequest(STAGING_URL, '/api/v1/auth/login', {
    method: 'POST',
    body: { login: loginValue, password, device_label: 'stage3-e2e' },
  });
  assert.equal(res.status, 200, `Login failed for ${loginValue}: status=${res.status} body=${JSON.stringify(res.body)}`);
  return res.body.data;
}

async function waitPublicHealth({ timeoutMs = 60000, expectInstance = null, expectIngress = null, expectDbOk = true } = {}) {
  return pollUntil(async () => {
    try {
      const res = await apiRequest(STAGING_URL, '/api/v1/health', { timeoutMs: 5000 });
      if (res.status !== 200 || !res.body?.success) return { done: false, value: res.status };
      const data = res.body.data || {};
      if (expectDbOk && data.db !== 'ok') return { done: false, value: data };
      if (expectInstance && data.instance_id !== expectInstance) return { done: false, value: data.instance_id };
      const ingress = res.headers['x-ingress-node'];
      if (expectIngress && ingress !== expectIngress) return { done: false, value: ingress };
      return { done: true, value: { data, ingress, elapsedMs: res.elapsedMs } };
    } catch {
      return { done: false };
    }
  }, { timeoutMs, intervalMs: 1000, label: `public health (${expectInstance || expectIngress || 'any'})` });
}

async function main() {
  const envMap = await loadStagingEnvMap();
  const targets = await loadSshTargets();
  const fixture = await sha256File(AUDIO_FIXTURE);
  const adminEmail = envMap.get('BOOTSTRAP_ADMIN_EMAIL');
  const adminPassword = envMap.get('BOOTSTRAP_ADMIN_PASSWORD');
  assert.ok(adminEmail && adminPassword, 'BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD required in infra/staging.env');

  let adminToken = null;
  let testLab = null;
  const createdUserIds = [];
  const createdLabIds = [];

  async function createTempAssistant(tag) {
    const suffix = `${Date.now().toString().slice(-6)}${tag}`;
    const nim = `STG${suffix}`.slice(0, 16);
    const email = `stg.${nim.toLowerCase()}@lab.example.edu`;
    const password = `StgPass#${suffix}!`;
    const res = await apiRequest(STAGING_URL, '/api/v1/admin/users', {
      method: 'POST',
      token: adminToken,
      body: { nim, email, full_name: `Staging E2E ${tag}`, password, role: 'ASSISTANT' },
    });
    assert.equal(res.status, 201, `Create staging assistant failed: ${res.status} ${JSON.stringify(res.body)}`);
    createdUserIds.push(res.body.data.user_id);
    return { ...res.body.data, password };
  }

  // =========================================================================
  // TEST #1: Steady-state public HTTPS, Admin Web, Dual LB, Zero Demo Users, Cross-Backend Idempotency
  // =========================================================================
  await runTest('1. Steady-state HTTPS, Admin Web SPA (/), Dual LB (api-1 & api-2), zero demo accounts & Idempotency-Key', async () => {
    const webRes = await apiRequest(STAGING_URL, '/');
    assert.equal(webRes.status, 200);
    assert.match(String(webRes.headers['content-type'] || ''), /text\/html/i);

    const counts = { 'api-1': 0, 'api-2': 0, other: 0 };
    const ingresses = new Set();
    for (let i = 0; i < 16; i += 1) {
      const h = await apiRequest(STAGING_URL, '/api/v1/health', { timeoutMs: 8000 });
      assert.equal(h.status, 200, `/api/v1/health #${i} failed: ${h.status}`);
      assert.equal(h.body?.data?.db, 'ok');
      const id = h.body?.data?.instance_id;
      if (id === 'api-1' || id === 'api-2') counts[id] += 1;
      else counts.other += 1;
      if (h.headers['x-ingress-node']) ingresses.add(h.headers['x-ingress-node']);
    }
    assert.ok(counts['api-1'] > 0 && counts['api-2'] > 0, `Expected both api-1 and api-2 in LB, got ${JSON.stringify(counts)}`);

    // Verify ZERO local demo accounts exist in staging
    for (const demoLogin of [['admin@lab.example.edu', 'Admin1234!'], ['dinda@lab.example.edu', 'Asisten1234!']]) {
      const demoRes = await apiRequest(STAGING_URL, '/api/v1/auth/login', {
        method: 'POST',
        body: { login: demoLogin[0], password: demoLogin[1] },
      });
      assert.equal(demoRes.status, 401, `Demo user ${demoLogin[0]} MUST NOT exist in staging (got ${demoRes.status})`);
    }

    // Bootstrap admin login
    const adminAuth = await loginStaging(adminEmail, adminPassword);
    assert.equal(adminAuth.user.role, 'ADMIN');
    adminToken = adminAuth.access_token;

    const codeSuffix = Date.now().toString().slice(-5);
    const labRes = await apiRequest(STAGING_URL, '/api/v1/admin/laboratories', {
      method: 'POST',
      token: adminToken,
      body: { lab_code: `STG-${codeSuffix}`, name: `Lab Staging E2E ${codeSuffix}`, room: 'Lab Uji' },
    });
    assert.equal(labRes.status, 201, `Create staging lab failed: ${labRes.status} ${JSON.stringify(labRes.body)}`);
    testLab = labRes.body.data;
    createdLabIds.push(testLab.lab_id);

    // Cross-backend Idempotency-Key check-in retry via HTTPS LB
    const asst = await createTempAssistant('T1');
    const asstAuth = await loginStaging(asst.email, asst.password);
    const idemKey = randomId('stg-idem');
    const attIds = new Set();
    const instancesSeen = new Set();

    for (let i = 0; i < 6; i += 1) {
      const ci = await apiRequest(STAGING_URL, '/api/v1/attendance/check-in', {
        method: 'POST',
        token: asstAuth.access_token,
        idempotencyKey: idemKey,
        body: { qr_payload: testLab.qr_payload },
      });
      assert.equal(ci.status, 201);
      attIds.add(ci.body.data.attendance_id);
      if (ci.body.meta?.instance_id) instancesSeen.add(ci.body.meta.instance_id);
    }
    assert.equal(attIds.size, 1, 'Idempotent retries must return strictly 1 attendance_id');

    const conflict = await apiRequest(STAGING_URL, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: asstAuth.access_token,
      idempotencyKey: idemKey,
      body: { qr_payload: `${testLab.qr_payload}-modified` },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body?.error?.code, 'IDEMPOTENCY_KEY_REUSED');

    const [[cnt]] = await remoteMysqlQuery(targets, 'vm1', {
      container: 'presensi-mysql-node1',
      database: envMap.get('MYSQL_DATABASE') || 'presensi_asisten',
      sql: `SELECT COUNT(*) FROM attendance_sessions WHERE user_id = '${asst.user_id}'`,
      envMap,
    });
    assert.equal(Number(cnt), 1, `Expected 1 attendance row in staging MySQL, got ${cnt}`);

    report.metrics.steadyState = { lbCounts: counts, ingresses: [...ingresses], idempotentInstances: [...instancesSeen] };
    return `Admin Web 200; LB api-1=${counts['api-1']}, api-2=${counts['api-2']}; 0 demo users; Idempotency-Key -> 1 MySQL row`;
  });

  // =========================================================================
  // TEST #2: Backend LB Failover (stop api-1 on VM1 -> api-2 serves -> restart)
  // =========================================================================
  await runTest('2. Backend LB failover: stop presensi-api-1 on VM1 -> api-2 serves 100% -> api-1 rejoins', async () => {
    const stopStart = Date.now();
    await remoteCompose(targets, 'vm1', 'stop api-1', { envMap });
    try {
      const fo = await pollUntil(async () => {
        try {
          const r = await apiRequest(STAGING_URL, '/api/v1/health', { timeoutMs: 4000 });
          if (r.status === 200 && r.body?.data?.instance_id === 'api-2') {
            return { done: true, value: Date.now() - stopStart };
          }
        } catch {
          // retry
        }
        return { done: false };
      }, { timeoutMs: 30000, intervalMs: 500, label: 'staging failover to api-2' });

      for (let i = 0; i < 8; i += 1) {
        const r = await apiRequest(STAGING_URL, '/api/v1/health', { timeoutMs: 5000 });
        assert.equal(r.status, 200);
        assert.equal(r.body?.data?.instance_id, 'api-2');
      }

      const restartStart = Date.now();
      await remoteCompose(targets, 'vm1', 'start api-1', { envMap });
      await waitPublicHealth({ timeoutMs: 45000, expectInstance: 'api-1' });
      const recMs = Date.now() - restartStart;

      report.metrics.backendFailover = { failoverMs: fo, recoveryMs: recMs };
      return `api-1 stopped -> api-2 served 8/8 OK (failover ${fo}ms); api-1 rejoined LB (${recMs}ms)`;
    } finally {
      await remoteCompose(targets, 'vm1', 'start api-1', { envMap }).catch(() => {});
      await waitPublicHealth({ timeoutMs: 45000, expectInstance: 'api-1' }).catch(() => {});
    }
  });

  // =========================================================================
  // TEST #3: Cloudflare Tunnel Dual-Connector Ingress Failover (VM_MASTER <-> VM2)
  // =========================================================================
  await runTest('3. Dual Cloudflare Tunnel ingress failover: stop VM_MASTER ingress -> VM2 serves -> stop VM2 ingress -> VM_MASTER serves', async () => {
    // 3A: Stop ONLY presensi caddy + cloudflared on VM_MASTER
    const t0 = Date.now();
    await remoteCompose(targets, 'master', 'stop cloudflared caddy', { envMap });
    let vm2Ms = 0;
    try {
      await pollUntil(async () => {
        try {
          const r = await apiRequest(STAGING_URL, '/api/v1/health', { timeoutMs: 4000 });
          if (r.status === 200 && r.headers['x-ingress-node'] === 'vm2') {
            return { done: true, value: true };
          }
        } catch {
          // tunnel re-routing
        }
        return { done: false };
      }, { timeoutMs: 45000, intervalMs: 1000, label: 'Cloudflare Tunnel failover to VM2' });
      vm2Ms = Date.now() - t0;
    } finally {
      await remoteCompose(targets, 'master', 'start caddy cloudflared', { envMap });
    }

    // Wait until VM_MASTER cloudflared has re-registered tunnel connection(s) before stopping VM2
    await pollUntil(async () => {
      const logs = await remoteCompose(targets, 'master', 'logs --tail=20 cloudflared', { envMap });
      if (/Registered tunnel connection/i.test(logs.stdout)) return { done: true, value: true };
      return { done: false };
    }, { timeoutMs: 30000, intervalMs: 2000, label: 'VM_MASTER cloudflared re-registered' });
    await new Promise((r) => setTimeout(r, 3000));

    // 3B: Stop ONLY presensi caddy + cloudflared on VM2
    const t1 = Date.now();
    await remoteCompose(targets, 'vm2', 'stop cloudflared caddy', { envMap });
    let masterMs = 0;
    try {
      await pollUntil(async () => {
        try {
          const r = await apiRequest(STAGING_URL, '/api/v1/health', { timeoutMs: 4000 });
          if (r.status === 200 && r.headers['x-ingress-node'] === 'vm-master') {
            return { done: true, value: true };
          }
        } catch {
          // tunnel re-routing
        }
        return { done: false };
      }, { timeoutMs: 45000, intervalMs: 1000, label: 'Cloudflare Tunnel failover to VM_MASTER' });
      masterMs = Date.now() - t1;
    } finally {
      await remoteCompose(targets, 'vm2', 'start caddy cloudflared', { envMap });
    }

    await pollUntil(async () => {
      const logs = await remoteCompose(targets, 'vm2', 'logs --tail=20 cloudflared', { envMap });
      if (/Registered tunnel connection/i.test(logs.stdout)) return { done: true, value: true };
      return { done: false };
    }, { timeoutMs: 30000, intervalMs: 2000, label: 'VM2 cloudflared re-registered' });
    report.metrics.ingressFailover = { vmMasterStopToVm2Ms: vm2Ms, vm2StopToVmMasterMs: masterMs };
    return `VM_MASTER ingress stopped -> X-Ingress-Node: vm2 (${vm2Ms}ms); VM2 ingress stopped -> X-Ingress-Node: vm-master (${masterMs}ms)`;
  });

  // =========================================================================
  // TEST #4: Live 3-VM MySQL InnoDB Cluster Primary Promotion & Rejoin
  // =========================================================================
  await runTest('4. 3-VM MySQL InnoDB Cluster: stop mysql-node1 -> VM2 promotes -> write via API -> rejoin SECONDARY & catch up', async () => {
    const beforeMembers = await remoteMysqlQuery(targets, 'vm1', {
      container: 'presensi-mysql-node1',
      sql: "SELECT MEMBER_HOST, MEMBER_PORT, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST",
      envMap,
    });
    assert.equal(beforeMembers.length, 3, `Expected 3 InnoDB members, got ${JSON.stringify(beforeMembers)}`);
    assert.equal(beforeMembers.filter((m) => m[3] === 'ONLINE').length, 3);
    assert.equal(beforeMembers.filter((m) => m[2] === 'PRIMARY').length, 1);

    const stopStart = Date.now();
    await remoteCompose(targets, 'vm1', 'stop mysql-node1', { envMap });
    let promotionMs = 0;
    let newPrimaryHost = '';
    const failoverCode = `STG-FO-${Date.now().toString().slice(-5)}`;

    try {
      newPrimaryHost = await pollUntil(async () => {
        try {
          const rows = await remoteMysqlQuery(targets, 'vm2', {
            container: 'presensi-mysql-node2',
            sql: "SELECT MEMBER_HOST FROM performance_schema.replication_group_members WHERE MEMBER_ROLE='PRIMARY' AND MEMBER_STATE='ONLINE' LIMIT 1",
            envMap,
          });
          const host = rows[0]?.[0];
          if (host && host !== (envMap.get('VM1_TAILSCALE_IP') || '100.125.42.2')) {
            return { done: true, value: host };
          }
        } catch {
          // election in progress
        }
        return { done: false };
      }, { timeoutMs: 60000, intervalMs: 1500, label: '3-VM MySQL new PRIMARY election' });

      // Wait for MySQL Router + API write through promoted primary
      const created = await pollUntil(async () => {
        try {
          const res = await apiRequest(STAGING_URL, '/api/v1/admin/laboratories', {
            method: 'POST',
            token: adminToken,
            body: { lab_code: failoverCode, name: `Lab Cluster Failover ${failoverCode}`, room: 'FO' },
          });
          if (res.status === 201) return { done: true, value: res.body.data };
        } catch {
          // router reconnecting
        }
        return { done: false };
      }, { timeoutMs: 45000, intervalMs: 1500, label: 'API write on new InnoDB PRIMARY' });

      promotionMs = Date.now() - stopStart;
      createdLabIds.push(created.lab_id);
    } finally {
      await remoteCompose(targets, 'vm1', 'start mysql-node1', { envMap });
    }

    // Wait for mysql-node1 to rejoin ONLINE as SECONDARY (autorejoin or idempotent rejoinInstance)
    const rejoinStart = Date.now();
    let autoRejoined = false;
    try {
      await pollUntil(async () => {
        const rows = await remoteMysqlQuery(targets, 'vm2', {
          container: 'presensi-mysql-node2',
          sql: "SELECT MEMBER_HOST, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members",
          envMap,
        });
        const online = rows.filter((r) => r[2] === 'ONLINE');
        const primaries = rows.filter((r) => r[1] === 'PRIMARY' && r[2] === 'ONLINE');
        if (online.length === 3 && primaries.length === 1) {
          return { done: true, value: rows };
        }
        return { done: false, value: rows };
      }, { timeoutMs: 45000, intervalMs: 2000, label: 'mysql-node1 auto-rejoin' });
      autoRejoined = true;
    } catch {
      await sshExec(targets, 'vm1', 'cd presensi-asisten && ./deploy.sh bootstrap-db --skip-migrations', {
        timeout: 120000,
        envMap,
      });
    }

    const afterMembers = await remoteMysqlQuery(targets, 'vm1', {
      container: 'presensi-mysql-node1',
      sql: "SELECT MEMBER_HOST, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members",
      envMap,
    });
    assert.equal(afterMembers.filter((m) => m[2] === 'ONLINE').length, 3);
    assert.equal(afterMembers.filter((m) => m[1] === 'PRIMARY' && m[2] === 'ONLINE').length, 1);

    // Confirm old primary caught up the failover write
    const [[caughtUp]] = await remoteMysqlQuery(targets, 'vm1', {
      container: 'presensi-mysql-node1',
      database: envMap.get('MYSQL_DATABASE') || 'presensi_asisten',
      sql: `SELECT lab_code FROM labs WHERE lab_code = '${failoverCode}'`,
      envMap,
    });
    assert.equal(caughtUp, failoverCode);

    const rejoinMs = Date.now() - rejoinStart;
    report.metrics.mysqlClusterFailover = { newPrimaryHost, promotionMs, rejoinMs, autoRejoined };
    return `Promoted new primary (${newPrimaryHost}) + API write in ${promotionMs}ms; mysql-node1 rejoined SECONDARY (${rejoinMs}ms, auto=${autoRejoined}), caught up ${failoverCode}, 3/3 ONLINE & 1 PRIMARY`;
  });

  // =========================================================================
  // TEST #5: Live MinIO Failover (minio-1 <-> minio-2) + Replication + Worker Failover
  // =========================================================================
  await runTest('5. Live MinIO failover (minio-1 down -> minio-2 -> recover; minio-2 down -> minio-1 -> recover) & Worker failover', async () => {
    const dbName = envMap.get('MYSQL_DATABASE') || 'presensi_asisten';

    async function doUpload(tag) {
      const asst = await createTempAssistant(tag);
      const auth = await loginStaging(asst.email, asst.password);
      const ci = await apiRequest(STAGING_URL, '/api/v1/attendance/check-in', {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId(`stg-in-${tag}`),
        body: { qr_payload: testLab.qr_payload },
      });
      assert.equal(ci.status, 201);
      const co = await apiRequest(STAGING_URL, `/api/v1/attendance/${ci.body.data.attendance_id}/check-out`, {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId(`stg-out-${tag}`),
        body: { qr_payload: testLab.qr_payload },
      });
      assert.equal(co.status, 200);
      const lbId = co.body.data.logbook_id;
      const { res: up } = await uploadMultipartAudio(STAGING_URL, `/api/v1/logbooks/${lbId}/audio`, {
        token: auth.access_token,
        filePath: AUDIO_FIXTURE,
        durationSeconds: 2,
        idempotencyKey: randomId(`stg-aud-${tag}`),
      });
      assert.equal(up.status, 202, `Audio upload ${tag} failed: ${up.status} ${JSON.stringify(up.body)}`);
      return { token: auth.access_token, lbId, upload: up.body.data };
    }

    // 5A: Worker failover (stop worker-1 on VM1 -> worker-2 on VM2 completes STT via Router A)
    await remoteCompose(targets, 'vm1', 'stop worker-1', { envMap });
    try {
      const wJob = await doUpload('WFO');
      const ready = await pollUntil(async () => {
        const r = await apiRequest(STAGING_URL, `/api/v1/logbooks/${wJob.lbId}`, { token: wJob.token });
        return r.body?.data?.status === 'READY_REVIEW' ? { done: true, value: r.body.data } : { done: false };
      }, { timeoutMs: 60000, intervalMs: 1500, label: 'worker-2 failover STT READY_REVIEW' });
      assert.equal(ready.stt_provider, 'router_a');
    } finally {
      await remoteCompose(targets, 'vm1', 'start worker-1', { envMap });
    }

    // 5B: Stop minio-1 on VM1 -> upload stores on minio-2 -> restart minio-1 -> replicates back
    await remoteCompose(targets, 'vm1', 'stop minio-1', { envMap });
    let m1DownLbId = null;
    try {
      const up2 = await doUpload('M1DN');
      m1DownLbId = up2.lbId;
      assert.equal(up2.upload.stored_node, 'minio-2', `Expected minio-2 fallback, got ${JSON.stringify(up2.upload)}`);

      const audio2 = await apiRequest(STAGING_URL, `/api/v1/admin/logbooks/${m1DownLbId}/audio`, { token: adminToken });
      assert.equal(audio2.status, 200);
      assert.equal(sha256Buffer(audio2.buffer), fixture.sha256);
    } finally {
      await remoteCompose(targets, 'vm1', 'start minio-1', { envMap });
    }
    await pollUntil(async () => {
      const rows = await remoteMysqlQuery(targets, 'vm1', {
        container: 'presensi-mysql-node1',
        database: dbName,
        sql: `SELECT replicated_to_secondary FROM logbooks WHERE logbook_id = '${m1DownLbId}'`,
        envMap,
      });
      return rows[0]?.[0] === '1' ? { done: true, value: true } : { done: false };
    }, { timeoutMs: 45000, intervalMs: 1500, label: 'minio-2 -> minio-1 async replication' });

    // 5C: Stop minio-2 on VM2 -> upload stores on minio-1 -> restart minio-2 -> replicates back
    await remoteCompose(targets, 'vm2', 'stop minio-2', { envMap });
    let m2DownLbId = null;
    try {
      const up1 = await doUpload('M2DN');
      m2DownLbId = up1.lbId;
      assert.equal(up1.upload.stored_node, 'minio-1', `Expected minio-1, got ${JSON.stringify(up1.upload)}`);

      const audio1 = await apiRequest(STAGING_URL, `/api/v1/admin/logbooks/${m2DownLbId}/audio`, { token: adminToken });
      assert.equal(audio1.status, 200);
      assert.equal(sha256Buffer(audio1.buffer), fixture.sha256);
    } finally {
      await remoteCompose(targets, 'vm2', 'start minio-2', { envMap });
    }
    await pollUntil(async () => {
      const rows = await remoteMysqlQuery(targets, 'vm1', {
        container: 'presensi-mysql-node1',
        database: dbName,
        sql: `SELECT replicated_to_secondary FROM logbooks WHERE logbook_id = '${m2DownLbId}'`,
        envMap,
      });
      return rows[0]?.[0] === '1' ? { done: true, value: true } : { done: false };
    }, { timeoutMs: 45000, intervalMs: 1500, label: 'minio-1 -> minio-2 async replication' });

    return 'Worker-2 failover via 9Router A PASS; MinIO-1 down -> minio-2 + reverse replication SHA-256 PASS; MinIO-2 down -> minio-1 + replication SHA-256 PASS';
  });

  // =========================================================================
  // TEST #6: Live Monitors & Telegram Alert / Recovery Proof
  // =========================================================================
  await runTest('6. Monitors (monitor-master & monitor-vm1): strictly 1 owner/VM & 1 ALERT + 1 RECOVERY cycle', async () => {
    const fetchMonitorHealth = async (role) => {
      const res = await sshExec(targets, role, 'curl -sS http://127.0.0.1:3210/health', { envMap });
      return JSON.parse(res.stdout);
    };

    const masterMonBefore = await fetchMonitorHealth('master');
    const vm1MonBefore = await fetchMonitorHealth('vm1');

    assert.deepEqual([...new Set(masterMonBefore.targets.map((t) => t.vmName))].sort(), ['VM1', 'VM2']);
    assert.deepEqual([...new Set(vm1MonBefore.targets.map((t) => t.vmName))].sort(), ['VM_MASTER']);

    // Trigger controlled backend-only outage on VM1 (stop api-1 for threshold window -> 1 ALERT, then start -> 1 RECOVERY)
    const beforeCount = (masterMonBefore.notifications || []).length;
    const intervalSec = Number(envMap.get('MONITOR_INTERVAL_SEC') || 15);
    const threshold = Number(envMap.get('MONITOR_FAILURE_THRESHOLD') || 3);
    const waitAlertTimeoutMs = (intervalSec * (threshold + 2)) * 1000;

    await remoteCompose(targets, 'vm1', 'stop api-1', { envMap });
    try {
      const alerted = await pollUntil(async () => {
        const snap = await fetchMonitorHealth('master');
        const notes = (snap.notifications || []).slice(beforeCount);
        const backendAlert = notes.find((n) => /\[ALERT\].*VM1/s.test(n.text) && /Backend Health/.test(n.text));
        if (backendAlert) return { done: true, value: notes };
        return { done: false, value: notes.length };
      }, { timeoutMs: waitAlertTimeoutMs, intervalMs: 3000, label: 'monitor-master Backend Health ALERT' });

      assert.equal(
        alerted.filter((n) => /\[ALERT\].*VM1/.test(n.text) && /Backend Health/.test(n.text)).length,
        1,
        'Expected strictly 1 Backend Health ALERT for VM1',
      );
    } finally {
      await remoteCompose(targets, 'vm1', 'start api-1', { envMap });
    }

    const recoveredNotes = await pollUntil(async () => {
      const snap = await fetchMonitorHealth('master');
      const notes = (snap.notifications || []).slice(beforeCount);
      const rec = notes.find((n) => /\[RECOVERY\].*VM1/s.test(n.text) && /Backend Health/.test(n.text));
      if (rec) return { done: true, value: notes };
      return { done: false };
    }, { timeoutMs: (intervalSec * 3) * 1000, intervalMs: 3000, label: 'monitor-master Backend Health RECOVERY' });

    assert.equal(
      recoveredNotes.filter((n) => /\[RECOVERY\].*VM1/.test(n.text) && /Backend Health/.test(n.text)).length,
      1,
      'Expected strictly 1 Backend Health RECOVERY for VM1',
    );
    await waitPublicHealth({ timeoutMs: 45000, expectInstance: 'api-1' });

    report.metrics.monitorLive = {
      masterDryRun: masterMonBefore.dryRun,
      vm1DryRun: vm1MonBefore.dryRun,
      alertsDelivered: recoveredNotes.filter((n) => n.delivered).length,
    };
    return `monitor-master (dryRun=${masterMonBefore.dryRun}) & monitor-vm1 (dryRun=${vm1MonBefore.dryRun}) verified: strictly 1 ALERT + 1 RECOVERY delivered for VM1 Backend Health`;
  });

  // =========================================================================
  // TEST #7: Flutter (apps/mobile_flutter) M4A Flow via Live 9Router A on Staging HTTPS
  // =========================================================================
  await runTest('7. Flutter M4A end-to-end test via live 9Router A (https://staging.farming403.my.id)', async () => {
    const res = await runCmd(
      '/snap/bin/flutter',
      [
        'test',
        'tool/staging_m4a_e2e_test.dart',
        '--dart-define=APP_ENV=prod',
        `--dart-define=API_BASE_URL=${STAGING_URL}`,
        '-r', 'expanded',
      ],
      {
        cwd: path.join(ROOT_DIR, 'apps/mobile_flutter'),
        env: {
          ...process.env,
          STAGING_APP_ENV: 'prod',
          STAGING_API_BASE_URL: STAGING_URL,
          STAGING_ADMIN_LOGIN: adminEmail,
          STAGING_ADMIN_PASSWORD: adminPassword,
          STAGING_LAB_QR_PAYLOAD: testLab.qr_payload,
          STAGING_DISABLE_EPHEMERAL: '1',
          STAGING_POLL_TIMEOUT_SEC: '90',
        },
        timeout: 180000,
      },
    );
    assert.equal(res.code, 0, `Flutter staging M4A test failed (code=${res.code}):\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /stt_provider=router_a/);
    assert.match(res.stdout, /formatter_provider=router_a/);
    assert.match(res.stdout, /All tests passed!/);

    return 'Flutter staging_m4a_e2e_test.dart PASS (APP_ENV=prod, HTTPS, sample-logbook.m4a -> 9Router A STT+formatter -> COMPLETED, admin audio SHA-256 verified)';
  });

  // Best-effort cleanup of ephemeral test users/labs (mark DISABLED)
  if (adminToken) {
    for (const uid of createdUserIds) {
      await apiRequest(STAGING_URL, `/api/v1/admin/users/${uid}`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'DISABLED' },
      }).catch(() => {});
    }
    for (const lid of createdLabIds) {
      await apiRequest(STAGING_URL, `/api/v1/admin/laboratories/${lid}`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'DISABLED' },
      }).catch(() => {});
    }
  }

  report.finishedAt = new Date().toISOString();
  const failed = report.tests.filter((t) => t.status === 'FAIL');
  const passed = report.tests.length - failed.length;
  console.log(`\nStaging Live E2E summary: ${passed}/${report.tests.length} passed, ${failed.length} failed.`);
  await fs.writeFile(
    path.join(ROOT_DIR, 'tests/e2e/staging-e2e-result.json'),
    JSON.stringify(report, null, 2),
  );
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
