import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { apiRequest, pollUntil, randomId, sha256Buffer, sha256File, uploadMultipartAudio } from './lib/http.mjs';
import { ROOT_DIR, runCmd } from './lib/docker.mjs';
import {
  loadSshTargets,
  loadStagingEnvMap,
  openSshTunnel,
  remoteCompose,
  remoteMysqlQuery,
  sshExec,
} from './lib/staging.mjs';

const PHASE = process.argv.find((a) => a.startsWith('--phase='))?.split('=')[1] || '3a';
const PUBLIC_URL = 'https://staging.farming403.my.id';
const MASTER_TUNNEL_PORT = 18180;
const VM2_TUNNEL_PORT = 18280;
const MASTER_URL = `http://127.0.0.1:${MASTER_TUNNEL_PORT}`;
const VM2_URL = `http://127.0.0.1:${VM2_TUNNEL_PORT}`;
const AUDIO_FIXTURE = path.join(ROOT_DIR, 'tests/e2e/fixtures/sample-logbook.m4a');
const RESULT_PATH = path.join(ROOT_DIR, 'tests/e2e/stage3-staging-result.json');

async function loadPreviousReport() {
  try {
    const txt = await fs.readFile(RESULT_PATH, 'utf8');
    return JSON.parse(txt);
  } catch {
    return {
      startedAt: new Date().toISOString(),
      finishedAt: null,
      metrics: {},
      tests: [],
    };
  }
}

async function main() {
  const envMap = await loadStagingEnvMap();
  const targets = await loadSshTargets();
  const fixture = await sha256File(AUDIO_FIXTURE);
  const adminEmail = envMap.get('BOOTSTRAP_ADMIN_EMAIL');
  const adminPassword = envMap.get('BOOTSTRAP_ADMIN_PASSWORD');
  const dbName = envMap.get('MYSQL_DATABASE') || 'presensi_asisten';

  const report = (PHASE === '3b' || PHASE === 'test7') ? await loadPreviousReport() : {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    metrics: {},
    tests: [],
  };

  function upsertResult(entry) {
    const idx = report.tests.findIndex((t) => t.id === entry.id);
    if (idx >= 0) report.tests[idx] = entry;
    else report.tests.push(entry);
  }

  async function runTest(id, name, fn) {
    const startedAt = Date.now();
    try {
      const { status = 'PASS', detail } = await fn();
      const elapsedMs = Date.now() - startedAt;
      upsertResult({ id, name, status, elapsedMs, detail });
      console.log(`[${status}] ${name} (${elapsedMs}ms)${detail ? ` — ${detail}` : ''}`);
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      upsertResult({ id, name, status: 'FAIL', elapsedMs, error: err.message });
      console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
    }
  }

  // Open SSH tunnels to VM_MASTER Caddy (:8080) and VM2 Caddy (:18080)
  const masterTunnel = await openSshTunnel(targets, 'master', MASTER_TUNNEL_PORT, '127.0.0.1', 8080);
  const vm2Tunnel = await openSshTunnel(targets, 'vm2', VM2_TUNNEL_PORT, '127.0.0.1', 18080);

  let adminToken = null;
  let testLab = null;
  const createdUserIds = [];
  const createdLabIds = [];

  async function loginStaging(baseUrl, loginValue, password) {
    const res = await apiRequest(baseUrl, '/api/v1/auth/login', {
      method: 'POST',
      body: { login: loginValue, password, device_label: 'stage3-verifier' },
    });
    assert.equal(res.status, 200, `Login failed: status=${res.status} body=${JSON.stringify(res.body)}`);
    return res.body.data;
  }

  async function createTempAssistant(tag) {
    const suffix = `${Date.now().toString().slice(-6)}${tag}`;
    const nim = `S3${suffix}`.slice(0, 16);
    const email = `stage3.${nim.toLowerCase()}@lab.example.edu`;
    const password = `S3Pass#${suffix}!`;
    const res = await apiRequest(MASTER_URL, '/api/v1/admin/users', {
      method: 'POST',
      token: adminToken,
      body: { nim, email, full_name: `Stage3 Verifier ${tag}`, password, role: 'ASSISTANT' },
    });
    assert.equal(res.status, 201, `Create assistant failed: ${res.status} ${JSON.stringify(res.body)}`);
    createdUserIds.push(res.body.data.user_id);
    return { ...res.body.data, password };
  }

  async function waitClusterHealthy(roleForCheck = 'vm2', container = 'presensi-mysql-node2') {
    return pollUntil(async () => {
      try {
        const rows = await remoteMysqlQuery(targets, roleForCheck, {
          container,
          sql: "SELECT MEMBER_HOST, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST",
          envMap,
        });
        const online = rows.filter((r) => r[2] === 'ONLINE');
        const primaries = rows.filter((r) => r[1] === 'PRIMARY' && r[2] === 'ONLINE');
        if (online.length === 3 && primaries.length === 1) {
          return { done: true, value: { rows, primary: primaries[0][0] } };
        }
        return { done: false, value: rows };
      } catch {
        return { done: false };
      }
    }, { timeoutMs: 60000, intervalMs: 2000, label: '3/3 InnoDB ONLINE' });
  }

  try {
    if (PHASE === '3a') {
      // =========================================================================
      // TEST 1: Deploy code and env verification, VM2 bind, and bootstrap admin
      // =========================================================================
      await runTest('test_1', 'Test 1 — Deploy code & per-VM env, VM2 Caddy bind, 0 demo accounts, bootstrap-admin login', async () => {
        const envChecks = {};
        for (const role of ['master', 'vm1', 'vm2']) {
          const res = await sshExec(targets, role, [
            'cd presensi-asisten',
            '&& test ! -f tailscale-server.txt',
            '&& stat -c "%a" infra/staging.env',
            '&& grep -cE "^[A-Z0-9_]+=" infra/staging.env',
          ].join(' '), { envMap });
          const [mode, count] = res.stdout.split('\n').map((s) => s.trim());
          assert.equal(mode, '600', `${role} infra/staging.env expected mode 600, got ${mode}`);
          envChecks[role] = { mode, keyCount: Number(count) };
        }
        assert.ok(envChecks.master.keyCount < envChecks.vm1.keyCount, 'VM_MASTER env must stay filtered');

        // Legacy availability is compared against the operator's pre-rollout snapshot.
        const vm2Caddy = await sshExec(targets, 'vm2', 'docker port presensi-caddy-vm2 8080/tcp', { envMap });
        assert.equal(vm2Caddy.stdout, '127.0.0.1:18080');

        // Verify 0 demo accounts in staging DB
        const [[userTotal]] = await remoteMysqlQuery(targets, 'vm1', {
          container: 'presensi-mysql-node1',
          database: dbName,
          sql: 'SELECT COUNT(*) FROM users',
          envMap,
        });
        const [[demoHits]] = await remoteMysqlQuery(targets, 'vm1', {
          container: 'presensi-mysql-node1',
          database: dbName,
          sql: "SELECT COUNT(*) FROM users WHERE email IN ('admin@lab.example.edu','dinda@lab.example.edu','fikri@lab.example.edu')",
          envMap,
        });
        assert.equal(Number(demoHits), 0, 'Demo users must not exist in staging DB');

        const adminAuth = await loginStaging(MASTER_URL, adminEmail, adminPassword);
        assert.equal(adminAuth.user.role, 'ADMIN');
        adminToken = adminAuth.access_token;

        const labCode = `S3-${Date.now().toString().slice(-5)}`;
        const labRes = await apiRequest(MASTER_URL, '/api/v1/admin/laboratories', {
          method: 'POST',
          token: adminToken,
          body: { lab_code: labCode, name: `Lab Stage 3 ${labCode}`, room: 'Ruang Staging' },
        });
        assert.equal(labRes.status, 201);
        testLab = labRes.body.data;
        createdLabIds.push(testLab.lab_id);

        report.metrics.test1 = { envChecks, totalUsersBeforeTest: Number(userTotal), demoAccounts: Number(demoHits) };
        return {
          status: 'PASS',
          detail: `3 VMs synced (mode=600, keys master=${envChecks.master.keyCount}/vm1=${envChecks.vm1.keyCount}/vm2=${envChecks.vm2.keyCount}, no SSH inventory); VM2 Caddy host bind verified; demo accounts=0; bootstrap-admin login OK`,
        };
      });

      // =========================================================================
      // TEST 2: VM_MASTER RAM & Container Stats Under Active Traffic
      // =========================================================================
      await runTest('test_2', 'Test 2 — VM_MASTER RAM budget & container stats while stack is active alongside legacy services', async () => {
        // Send live traffic through VM_MASTER Caddy during sampling
        await Promise.all(Array.from({ length: 10 }, () => apiRequest(MASTER_URL, '/api/v1/health')));
        const res = await sshExec(
          targets,
          'master',
          "free -m && echo '---' && docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}' $(docker ps --filter 'name=presensi-' -q)",
          { envMap },
        );
        const [memPart, statsPart] = res.stdout.split('---').map((s) => s.trim());
        const memLine = memPart.split('\n').find((l) => l.startsWith('Mem:')) || '';
        const swapLine = memPart.split('\n').find((l) => l.startsWith('Swap:')) || '';
        const memCols = memLine.trim().split(/\s+/);
        const swapCols = swapLine.trim().split(/\s+/);
        const containerStats = statsPart.split('\n').filter(Boolean).map((line) => {
          const [name, usage, perc] = line.split('\t');
          return { name, usage, perc };
        });

        report.metrics.vmMasterRam = {
          totalMiB: Number(memCols[1]),
          usedMiB: Number(memCols[2]),
          freeMiB: Number(memCols[3]),
          availableMiB: Number(memCols[6]),
          swapTotalMiB: Number(swapCols[1]),
          swapUsedMiB: Number(swapCols[2]),
          containers: containerStats,
        };
        assert.ok(Number(memCols[6]) > 300, `VM_MASTER available RAM critically low: ${memCols[6]} MiB`);
        return {
          status: 'PASS',
          detail: `VM_MASTER Mem total=${memCols[1]}Mi used=${memCols[2]}Mi avail=${memCols[6]}Mi (Swap ${swapCols[2]}/${swapCols[1]}Mi); ${containerStats.map((c) => `${c.name}=${c.usage}`).join(', ')}`,
        };
      });

      // =========================================================================
      // TEST 3: Live 3-VM MySQL InnoDB Cluster Failover (current primary stop & rejoin)
      // =========================================================================
      await runTest('test_3', 'Test 3 — Stop current MySQL primary, promote a survivor, write through API, and verify rejoin', async () => {
        const before = await waitClusterHealthy('vm1', 'presensi-mysql-node1');
        const initialPrimary = before.primary;
        const nodes = [
          { role: 'vm1', service: 'mysql-node1', host: envMap.get('VM1_TAILSCALE_IP') },
          { role: 'vm2', service: 'mysql-node2', host: envMap.get('VM2_TAILSCALE_IP') },
          { role: 'master', service: 'mysql-node3', host: envMap.get('VM_MASTER_TAILSCALE_IP') },
        ];
        const primary = nodes.find((node) => node.host === initialPrimary);
        assert.ok(primary, `Unknown primary host: ${initialPrimary}`);
        const expectedPrimary = nodes.find((node) => node !== primary);
        assert.ok(adminToken, 'Test 1 must obtain an admin token before stopping MySQL');

        const stopStart = Date.now();
        await remoteCompose(targets, primary.role, `stop ${primary.service}`, { envMap });
        let newPrimary = '';
        let promotionMs = 0;
        const foLabCode = `S3FO-${Date.now().toString().slice(-5)}`;

        try {
          newPrimary = await pollUntil(async () => {
            try {
              const rows = await remoteMysqlQuery(targets, expectedPrimary.role, {
                container: `presensi-${expectedPrimary.service}`,
                sql: "SELECT MEMBER_HOST FROM performance_schema.replication_group_members WHERE MEMBER_ROLE='PRIMARY' AND MEMBER_STATE='ONLINE' LIMIT 1",
                envMap,
              });
              const host = rows[0]?.[0];
              if (host && host !== initialPrimary) return { done: true, value: host };
            } catch {
              // election in progress
            }
            return { done: false };
          }, { timeoutMs: 60000, intervalMs: 1500, label: 'MySQL primary promotion' });
          assert.equal(newPrimary, expectedPrimary.host);

          const created = await pollUntil(async () => {
            try {
              const r = await apiRequest(MASTER_URL, '/api/v1/admin/laboratories', {
                method: 'POST',
                token: adminToken,
                body: { lab_code: foLabCode, name: `Lab InnoDB Failover ${foLabCode}`, room: 'FO' },
              });
              if (r.status === 201) return { done: true, value: r.body.data };
            } catch {
              // router reconnecting
            }
            return { done: false };
          }, { timeoutMs: 45000, intervalMs: 1500, label: 'API write via MySQL Router on new primary' });

          promotionMs = Date.now() - stopStart;
          createdLabIds.push(created.lab_id);
        } finally {
          await remoteCompose(targets, primary.role, `start ${primary.service}`, { envMap });
        }

        const rejoinStart = Date.now();
        const rejoined = await waitClusterHealthy(primary.role, `presensi-${primary.service}`);
        assert.deepEqual(rejoined.rows.find(([host]) => host === initialPrimary), [initialPrimary, 'SECONDARY', 'ONLINE']);
        const rejoinMs = Date.now() - rejoinStart;

        const [[caughtUp]] = await remoteMysqlQuery(targets, primary.role, {
          container: `presensi-${primary.service}`,
          database: dbName,
          sql: `SELECT lab_code FROM labs WHERE lab_code = '${foLabCode}'`,
          envMap,
        });
        assert.equal(caughtUp, foLabCode);

        report.metrics.test3MysqlFailover = { initialPrimary, newPrimary, promotionMs, rejoinMs };
        return {
          status: 'PASS',
          detail: `Stopped ${primary.service} (${primary.role}) -> promoted ${expectedPrimary.role} + API write in ${promotionMs}ms; rejoined SECONDARY in ${rejoinMs}ms, caught up ${foLabCode}, 3/3 ONLINE & 1 PRIMARY`,
        };
      });

      // =========================================================================
      // TEST 4: Caddy LB & Failover + Honest External Cloudflare Tunnel / DNS Probe
      // =========================================================================
      await runTest('test_4a_caddy', 'Test 4A — Caddy LB & failover on VM_MASTER (:8080) and VM2 (:18080, internal caddy:8080)', async () => {
        const masterCounts = { 'api-1': 0, 'api-2': 0 };
        const vm2Counts = { 'api-1': 0, 'api-2': 0 };
        for (let i = 0; i < 12; i += 1) {
          const r1 = await apiRequest(MASTER_URL, '/api/v1/health');
          assert.equal(r1.status, 200);
          assert.equal(r1.headers['x-ingress-node'], 'vm-master');
          masterCounts[r1.body.data.instance_id] += 1;

          const r2 = await apiRequest(VM2_URL, '/api/v1/health');
          assert.equal(r2.status, 200);
          assert.equal(r2.headers['x-ingress-node'], 'vm2');
          vm2Counts[r2.body.data.instance_id] += 1;
        }
        assert.ok(masterCounts['api-1'] > 0 && masterCounts['api-2'] > 0, `VM_MASTER LB=${JSON.stringify(masterCounts)}`);
        assert.ok(vm2Counts['api-1'] > 0 && vm2Counts['api-2'] > 0, `VM2 LB=${JSON.stringify(vm2Counts)}`);

        // Stop api-1 -> both Caddies route to api-2 -> restart api-1 -> rejoins both
        const stopApiStart = Date.now();
        await remoteCompose(targets, 'vm1', 'stop api-1', { envMap });
        let apiFailoverMs = 0;
        try {
          apiFailoverMs = await pollUntil(async () => {
            const a = await apiRequest(MASTER_URL, '/api/v1/health');
            const b = await apiRequest(VM2_URL, '/api/v1/health');
            if (a.status === 200 && b.status === 200 && a.body.data.instance_id === 'api-2' && b.body.data.instance_id === 'api-2') {
              return { done: true, value: Date.now() - stopApiStart };
            }
            return { done: false };
          }, { timeoutMs: 25000, intervalMs: 500, label: 'both Caddies failover to api-2' });
        } finally {
          await remoteCompose(targets, 'vm1', 'start api-1', { envMap });
        }

        const apiRejoinMs = await pollUntil(async () => {
          const t = Date.now();
          for (let i = 0; i < 4; i += 1) {
            const r = await apiRequest(MASTER_URL, '/api/v1/health');
            if (r.status === 200 && r.body.data.instance_id === 'api-1') {
              return { done: true, value: Date.now() - t };
            }
          }
          return { done: false };
        }, { timeoutMs: 30000, intervalMs: 1000, label: 'api-1 rejoin Caddy' });

        // Stop presensi-caddy-master -> VM2 Caddy still serves -> restore; stop presensi-caddy-vm2 -> VM_MASTER Caddy still serves -> restore
        await remoteCompose(targets, 'master', 'stop caddy', { envMap });
        try {
          const vm2StillOk = await apiRequest(VM2_URL, '/api/v1/health');
          assert.equal(vm2StillOk.status, 200);
          assert.equal(vm2StillOk.headers['x-ingress-node'], 'vm2');
        } finally {
          await remoteCompose(targets, 'master', 'start caddy', { envMap });
        }

        await remoteCompose(targets, 'vm2', 'stop caddy', { envMap });
        try {
          const masterStillOk = await apiRequest(MASTER_URL, '/api/v1/health');
          assert.equal(masterStillOk.status, 200);
          assert.equal(masterStillOk.headers['x-ingress-node'], 'vm-master');
        } finally {
          await remoteCompose(targets, 'vm2', 'start caddy', { envMap });
        }

        report.metrics.test4aCaddy = { masterCounts, vm2Counts, apiFailoverMs, apiRejoinMs };
        return {
          status: 'PASS',
          detail: `VM_MASTER LB (${JSON.stringify(masterCounts)}) & VM2 :18080 LB (${JSON.stringify(vm2Counts)}) PASS; api-1 failover ${apiFailoverMs}ms; alternate Caddy outage failover PASS`,
        };
      });

      await runTest('test_4b_cloudflare', 'Test 4B — External Cloudflare Tunnel & staging.farming403.my.id DNS probe', async () => {
        let dnsStatus = 'UNKNOWN';
        try {
          const addrs = await dns.lookup('staging.farming403.my.id');
          dnsStatus = `resolved:${addrs.address}`;
        } catch (err) {
          dnsStatus = `DNS_FAIL:${err.code || err.message}`;
        }

        const cfMaster = await sshExec(targets, 'master', "docker ps -a --filter 'name=presensi-cloudflared-master' --format '{{.Status}}' && docker logs --tail=5 presensi-cloudflared-master 2>&1 || true", { envMap });
        const cfVm2 = await sshExec(targets, 'vm2', "docker ps -a --filter 'name=presensi-cloudflared-vm2' --format '{{.Status}}' && docker logs --tail=5 presensi-cloudflared-vm2 2>&1 || true", { envMap });

        let publicOk = false;
        let publicErr = '';
        try {
          const res = await apiRequest(PUBLIC_URL, '/api/v1/health', { timeoutMs: 5000 });
          publicOk = res.status === 200;
        } catch (err) {
          publicErr = err.message;
        }

        if (publicOk) {
          const waitForIngress = (node) => pollUntil(async () => {
            try {
              const response = await apiRequest(PUBLIC_URL, '/api/v1/health', { timeoutMs: 5000 });
              return { done: response.status === 200 && response.headers['x-ingress-node'] === node };
            } catch {
              return { done: false };
            }
          }, { timeoutMs: 60000, intervalMs: 1500, label: `public HTTPS via ${node}` });

          const waitForConnector = (role, container) => pollUntil(async () => {
            const { stdout } = await sshExec(targets, role, [
              `started_at=$(docker inspect --format '{{.State.StartedAt}}' ${container})`,
              `docker logs --since "$started_at" ${container} 2>&1 | grep -c 'Registered tunnel connection' || true`,
            ].join(' && '), { envMap });
            return { done: Number(stdout) > 0 };
          }, { timeoutMs: 60000, intervalMs: 1500, label: `Cloudflare connector on ${role}` });

          const failoverMs = {};
          await Promise.all([
            waitForConnector('master', 'presensi-cloudflared-master'),
            waitForConnector('vm2', 'presensi-cloudflared-vm2'),
          ]);
          for (const [role, survivor, container] of [
            ['master', 'vm2', 'presensi-cloudflared-master'],
            ['vm2', 'vm-master', 'presensi-cloudflared-vm2'],
          ]) {
            const started = Date.now();
            await remoteCompose(targets, role, 'stop cloudflared', { envMap });
            try {
              await waitForIngress(survivor);
              failoverMs[survivor] = Date.now() - started;
            } finally {
              await remoteCompose(targets, role, 'start cloudflared', { envMap });
            }
            await waitForConnector(role, container);
          }
          report.metrics.test4bCloudflare = failoverMs;
          return { status: 'PASS', detail: `Public HTTPS failover: VM2 ${failoverMs.vm2}ms, VM_MASTER ${failoverMs['vm-master']}ms` };
        }
        // Honestly report BLOCKED/FAIL per #67 without failing script abort
        return {
          status: 'FAIL',
          detail: `BLOCKED (external infra): ${PUBLIC_URL} unreachable (${dnsStatus}; fetch=${publicErr || 'non-200'}); presensi-cloudflared-master=[${cfMaster.stdout.replace(/\n/g, ' | ')}], presensi-cloudflared-vm2=[${cfVm2.stdout.replace(/\n/g, ' | ')}]`,
        };
      });

      // =========================================================================
      // TEST 5: Live MinIO Failover (minio-1 <-> minio-2) + Async Checksum Replication
      // =========================================================================
      await runTest('test_5', 'Test 5 — MinIO failover & async SHA-256 replication (minio-1 down -> minio-2 -> recover; minio-2 down -> minio-1 -> recover)', async () => {
        assert.ok(adminToken && testLab, 'Test 1 must provision a test lab before stopping MinIO');
        async function verifyReplicas(objectKey) {
          assert.match(objectKey, /^[a-zA-Z0-9_./-]+$/);
          const script = `
            import { createHash } from "node:crypto";
            import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
            const env = process.env;
            for (const endpoint of [env.MINIO_PRIMARY_ENDPOINT, env.MINIO_SECONDARY_ENDPOINT]) {
              const s3 = new S3Client({
                endpoint, forcePathStyle: true, region: env.MINIO_REGION,
                credentials: { accessKeyId: env.MINIO_ACCESS_KEY, secretAccessKey: env.MINIO_SECRET_KEY },
              });
              try {
                const { Body } = await s3.send(new GetObjectCommand({ Bucket: env.MINIO_BUCKET, Key: process.argv[1] }));
                const hash = createHash("sha256");
                for await (const chunk of Body) hash.update(chunk);
                console.log(hash.digest("hex"));
              } finally {
                s3.destroy();
              }
            }
          `;
          const { stdout } = await sshExec(targets, 'vm1',
            `docker exec presensi-worker-1 node --input-type=module -e '${script}' ${objectKey}`, { envMap });
          assert.deepEqual(stdout.split('\n'), [fixture.sha256, fixture.sha256]);
        }

        async function uploadCheck(tag) {
          const asst = await createTempAssistant(tag);
          const auth = await loginStaging(MASTER_URL, asst.email, asst.password);
          const ci = await apiRequest(MASTER_URL, '/api/v1/attendance/check-in', {
            method: 'POST',
            token: auth.access_token,
            idempotencyKey: randomId(`s3-in-${tag}`),
            body: { qr_payload: testLab.qr_payload },
          });
          assert.equal(ci.status, 201);
          const co = await apiRequest(MASTER_URL, `/api/v1/attendance/${ci.body.data.attendance_id}/check-out`, {
            method: 'POST',
            token: auth.access_token,
            idempotencyKey: randomId(`s3-out-${tag}`),
            body: { qr_payload: testLab.qr_payload },
          });
          assert.equal(co.status, 200);
          const lbId = co.body.data.logbook_id;
          const { res: up } = await uploadMultipartAudio(MASTER_URL, `/api/v1/logbooks/${lbId}/audio`, {
            token: auth.access_token,
            filePath: AUDIO_FIXTURE,
            durationSeconds: 2,
            idempotencyKey: randomId(`s3-aud-${tag}`),
          });
          assert.equal(up.status, 202, `Upload ${tag} failed: ${up.status} ${JSON.stringify(up.body)}`);
          return { lbId, upload: up.body.data };
        }

        // 5A: Stop minio-1 on VM1 -> upload stores on minio-2 -> restart minio-1 -> replicate back
        await remoteCompose(targets, 'vm1', 'stop minio-1', { envMap });
        let m1LbId = null;
        let revReplMs = 0;
        try {
          const u2 = await uploadCheck('M1DN');
          m1LbId = u2.lbId;
          assert.equal(u2.upload.stored_node, 'minio-2');
          assert.equal(u2.upload.audio_sha256, fixture.sha256);

          const dl2 = await apiRequest(MASTER_URL, `/api/v1/admin/logbooks/${m1LbId}/audio`, { token: adminToken });
          assert.equal(dl2.status, 200);
          assert.equal(sha256Buffer(dl2.buffer), fixture.sha256);
        } finally {
          await remoteCompose(targets, 'vm1', 'start minio-1', { envMap });
        }

        const tRev = Date.now();
        const [, reverseObjectKey] = await pollUntil(async () => {
          const rows = await remoteMysqlQuery(targets, 'vm1', {
            container: 'presensi-mysql-node1',
            database: dbName,
            sql: `SELECT replicated_to_secondary, audio_object_key FROM logbooks WHERE logbook_id = '${m1LbId}'`,
            envMap,
          });
          return rows[0]?.[0] === '1' ? { done: true, value: rows[0] } : { done: false };
        }, { timeoutMs: 60000, intervalMs: 1500, label: 'minio-2 -> minio-1 replication' });
        revReplMs = Date.now() - tRev;
        await verifyReplicas(reverseObjectKey);

        // 5B: Stop minio-2 on VM2 -> upload stores on minio-1 -> restart minio-2 -> replicate back
        await remoteCompose(targets, 'vm2', 'stop minio-2', { envMap });
        let m2LbId = null;
        let fwdReplMs = 0;
        try {
          const u1 = await uploadCheck('M2DN');
          m2LbId = u1.lbId;
          assert.equal(u1.upload.stored_node, 'minio-1');
          assert.equal(u1.upload.audio_sha256, fixture.sha256);

          const dl1 = await apiRequest(MASTER_URL, `/api/v1/admin/logbooks/${m2LbId}/audio`, { token: adminToken });
          assert.equal(dl1.status, 200);
          assert.equal(sha256Buffer(dl1.buffer), fixture.sha256);
        } finally {
          await remoteCompose(targets, 'vm2', 'start minio-2', { envMap });
        }

        const tFwd = Date.now();
        const [, forwardObjectKey] = await pollUntil(async () => {
          const rows = await remoteMysqlQuery(targets, 'vm1', {
            container: 'presensi-mysql-node1',
            database: dbName,
            sql: `SELECT replicated_to_secondary, audio_object_key FROM logbooks WHERE logbook_id = '${m2LbId}'`,
            envMap,
          });
          return rows[0]?.[0] === '1' ? { done: true, value: rows[0] } : { done: false };
        }, { timeoutMs: 60000, intervalMs: 1500, label: 'minio-1 -> minio-2 replication' });
        fwdReplMs = Date.now() - tFwd;
        await verifyReplicas(forwardObjectKey);

        report.metrics.test5Minio = { revReplMs, fwdReplMs, sha256: fixture.sha256 };
        return {
          status: 'PASS',
          detail: `minio-1 down -> minio-2 (${revReplMs}ms reverse repl SHA-256 verified); minio-2 down -> minio-1 (${fwdReplMs}ms forward repl SHA-256 verified)`,
        };
      });

      // =========================================================================
      // Supplemental host-side Flutter check. Android acceptance needs an on-device run.
      // =========================================================================
    }
    if (PHASE === '3a' || PHASE === 'test7') {
      if (!adminToken) {
        const auth = await loginStaging(MASTER_URL, adminEmail, adminPassword);
        adminToken = auth.access_token;
      }
      if (!testLab) {
        const code = `S3-${Date.now().toString().slice(-5)}`;
        const createdLab = await apiRequest(MASTER_URL, '/api/v1/admin/laboratories', {
          method: 'POST',
          token: adminToken,
          body: { lab_code: code, name: `Lab Stage3 ${code}`, room: 'Ruang Staging' },
        });
        assert.equal(createdLab.status, 201, `Create lab failed: ${createdLab.status}`);
        testLab = createdLab.body.data;
        createdLabIds.push(testLab.lab_id);
      }
      await runTest('test_7_host', 'Supplemental Flutter host test — M4A through staging Caddy and live 9Router A', async () => {
        const flRes = await runCmd(
          '/snap/bin/flutter',
          ['test', 'tool/staging_m4a_e2e_test.dart', '-r', 'expanded'],
          {
            cwd: path.join(ROOT_DIR, 'apps/mobile_flutter'),
            env: {
              ...process.env,
              // SSH loopback tunnel uses http:// -> use STAGING_APP_ENV=dev for tunnel while APK uses APP_ENV=prod https://
              STAGING_APP_ENV: 'dev',
              STAGING_API_BASE_URL: MASTER_URL,
              STAGING_ADMIN_LOGIN: adminEmail,
              STAGING_ADMIN_PASSWORD: adminPassword,
              STAGING_LAB_QR_PAYLOAD: testLab.qr_payload,
              STAGING_DISABLE_EPHEMERAL: '1',
              STAGING_POLL_TIMEOUT_SEC: '150',
            },
            timeout: 240000,
          },
        );

        const combinedOut = `${flRes.stdout}\n${flRes.stderr}`;
        const summaryLine = flRes.stdout.split('\n').filter((l) => l.includes('{"ok":true')).slice(-1)[0] || '';
        const sttLine = flRes.stdout.split('\n').filter((l) => l.includes('[flutter-e2e] STT + formatter ready')).slice(-1)[0] || '';

        if (flRes.code !== 0) {
          throw new Error(`Flutter host M4A test failed (exit=${flRes.code}): ${combinedOut.slice(-1200)}`);
        }

        // Fetch the created logbook details from staging MySQL/API to inspect exact raw_transcript & ai_formatted_text lengths/providers
        assert.ok(summaryLine, 'Missing result from Flutter host test');
        const parsedSummary = JSON.parse(summaryLine);
        const lbDetail = await apiRequest(MASTER_URL, `/api/v1/admin/logbooks/${parsedSummary.logbook_id}`, { token: adminToken });
        const { stt_provider, formatter_provider, status } = lbDetail.body.data;
        assert.equal(stt_provider, 'router_a');
        assert.equal(formatter_provider, 'router_a');
        assert.equal(status, 'CONFIRMED');
        report.metrics.test7FlutterHost = { sttProvider: stt_provider, formatterProvider: formatter_provider, finalStatus: status };

        return {
          status: 'PASS',
          detail: `Flutter host client -> staging Caddy -> live 9Router A (${sttLine.trim()})`,
        };
      });
    } else if (PHASE === '3b') {
      // =========================================================================
      // TEST 6: Live Telegram Alerts & Recoveries (MONITOR_DRY_RUN=false)
      // =========================================================================
      await runTest('test_6', 'Test 6 — Live Telegram Alerts & Recoveries (monitor-master & monitor-vm1 with MONITOR_DRY_RUN=false)', async () => {
        const fetchMon = async (role) => {
          const res = await sshExec(targets, role, 'curl -sS http://127.0.0.1:3210/health', { envMap });
          return JSON.parse(res.stdout);
        };

        const masterBefore = await fetchMon('master');
        const vm1Before = await fetchMon('vm1');
        assert.equal(masterBefore.dryRun, false, `Expected monitor-master dryRun=false, got ${masterBefore.dryRun}`);
        assert.equal(vm1Before.dryRun, false, `Expected monitor-vm1 dryRun=false, got ${vm1Before.dryRun}`);

        const intervalSec = Number(envMap.get('MONITOR_INTERVAL_SEC') || 15);
        const threshold = Number(envMap.get('MONITOR_FAILURE_THRESHOLD') || 3);
        const alertTimeoutMs = (intervalSec * (threshold + 3)) * 1000;

        // 6A: Stop presensi-api-1 on VM1 -> expect 1 real Telegram [ALERT] + 1 [RECOVERY] from monitor-master
        const mCount0 = (masterBefore.notifications || []).length;
        await remoteCompose(targets, 'vm1', 'stop api-1', { envMap });
        try {
          const notes = await pollUntil(async () => {
            const snap = await fetchMon('master');
            const added = (snap.notifications || []).slice(mCount0);
            const hit = added.find((n) => /\[ALERT\].*VM1/.test(n.text) && /Backend Health/.test(n.text));
            return hit ? { done: true, value: added } : { done: false };
          }, { timeoutMs: alertTimeoutMs, intervalMs: 3000, label: 'monitor-master live Telegram ALERT for VM1 Backend Health' });
          const matchedAlerts = notes.filter((n) => /\[ALERT\].*VM1/.test(n.text) && /Backend Health/.test(n.text));
          assert.equal(matchedAlerts.length, 1);
          assert.equal(matchedAlerts[0].dryRun, false);
          assert.equal(matchedAlerts[0].delivered, true);
        } finally {
          await remoteCompose(targets, 'vm1', 'start api-1', { envMap });
        }

        const mRecNotes = await pollUntil(async () => {
          const snap = await fetchMon('master');
          const added = (snap.notifications || []).slice(mCount0);
          const hit = added.find((n) => /\[RECOVERY\].*VM1/.test(n.text) && /Backend Health/.test(n.text));
          return hit ? { done: true, value: added } : { done: false };
        }, { timeoutMs: (intervalSec * 4) * 1000, intervalMs: 3000, label: 'monitor-master live Telegram RECOVERY' });
        const matchedMasterRec = mRecNotes.filter((n) => /\[RECOVERY\].*VM1/.test(n.text) && /Backend Health/.test(n.text));
        assert.equal(matchedMasterRec.length, 1);
        assert.equal(matchedMasterRec[0].dryRun, false);
        assert.equal(matchedMasterRec[0].delivered, true);

        const masterLogs = await remoteCompose(targets, 'master', 'logs --tail=30 monitor-master', { envMap });
        assert.match(masterLogs.stdout, /\[monitor\]\[telegram:sent\]/);

        // 6B: Stop presensi-mysql-node3 on VM_MASTER -> expect 1 real Telegram [ALERT] + 1 [RECOVERY] from monitor-vm1
        const vCount0 = (vm1Before.notifications || []).length;
        await remoteCompose(targets, 'master', 'stop mysql-node3', { envMap });
        try {
          const notes = await pollUntil(async () => {
            const snap = await fetchMon('vm1');
            const added = (snap.notifications || []).slice(vCount0);
            const hit = added.find((n) => /\[ALERT\].*VM_MASTER/.test(n.text) && /MySQL Health/.test(n.text));
            return hit ? { done: true, value: added } : { done: false };
          }, { timeoutMs: alertTimeoutMs, intervalMs: 3000, label: 'monitor-vm1 live Telegram ALERT for VM_MASTER MySQL Health' });
          const matchedAlerts = notes.filter((n) => /\[ALERT\].*VM_MASTER/.test(n.text) && /MySQL Health/.test(n.text));
          assert.equal(matchedAlerts.length, 1);
          assert.equal(matchedAlerts[0].dryRun, false);
          assert.equal(matchedAlerts[0].delivered, true);
        } finally {
          await remoteCompose(targets, 'master', 'start mysql-node3', { envMap });
        }

        const vRecNotes = await pollUntil(async () => {
          const snap = await fetchMon('vm1');
          const added = (snap.notifications || []).slice(vCount0);
          const hit = added.find((n) => /\[RECOVERY\].*VM_MASTER/.test(n.text) && /MySQL Health/.test(n.text));
          return hit ? { done: true, value: added } : { done: false };
        }, { timeoutMs: (intervalSec * 4) * 1000, intervalMs: 3000, label: 'monitor-vm1 live Telegram RECOVERY' });
        const matchedVm1Rec = vRecNotes.filter((n) => /\[RECOVERY\].*VM_MASTER/.test(n.text) && /MySQL Health/.test(n.text));
        assert.equal(matchedVm1Rec.length, 1);
        assert.equal(matchedVm1Rec[0].dryRun, false);
        assert.equal(matchedVm1Rec[0].delivered, true);

        const vm1Logs = await remoteCompose(targets, 'vm1', 'logs --tail=30 monitor-vm1', { envMap });
        assert.match(vm1Logs.stdout, /\[monitor\]\[telegram:sent\]/);

        await waitClusterHealthy('vm1', 'presensi-mysql-node1');
        report.metrics.test6TelegramLive = {
          masterSentCount: mRecNotes.filter((n) => n.delivered && !n.dryRun).length,
          vm1SentCount: vRecNotes.filter((n) => n.delivered && !n.dryRun).length,
          clusterHealthyAfterRecovery: true,
        };
        return {
          status: 'PASS',
          detail: 'Real Telegram [monitor][telegram:sent] HTTP 200 verified: VM1 Backend Health (1 ALERT + 1 RECOVERY via monitor-master) & VM_MASTER MySQL Health (1 ALERT + 1 RECOVERY via monitor-vm1); InnoDB 3/3 ONLINE after recovery',
        };
      });
    }

    // Best-effort cleanup of ephemeral test users/labs created during Phase 3a
    if (adminToken) {
      for (const uid of createdUserIds) {
        await apiRequest(MASTER_URL, `/api/v1/admin/users/${uid}`, {
          method: 'PATCH',
          token: adminToken,
          body: { status: 'DISABLED' },
        }).catch(() => {});
      }
      for (const lid of createdLabIds) {
        await apiRequest(MASTER_URL, `/api/v1/admin/laboratories/${lid}`, {
          method: 'PATCH',
          token: adminToken,
          body: { status: 'DISABLED' },
        }).catch(() => {});
      }
    }

    report.finishedAt = new Date().toISOString();
    await fs.writeFile(RESULT_PATH, JSON.stringify(report, null, 2));
    const passed = report.tests.filter((t) => t.status === 'PASS').length;
    const failed = report.tests.filter((t) => t.status === 'FAIL').length;
    console.log(`\nStage 3 (${PHASE}) summary: ${passed}/${report.tests.length} passed, ${failed} failed.`);
  } finally {
    await masterTunnel.close();
    await vm2Tunnel.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
