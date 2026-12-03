import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pollUntil } from './lib/http.mjs';
import { ROOT_DIR, runCmd } from './lib/docker.mjs';

const TEST_COMPOSE = 'infra/compose/test-innodb-cluster.yml';
const NETWORK = 'presensi-innodb-test_innodb_test_net';
const ROOT_PASS = 'test_root_pass';
const ICADMIN_USER = 'icadmin';
const ICADMIN_PASS = 'test_icadmin_pass';
const APP_USER = 'presensi_app';
const APP_PASS = 'test_app_pass';
const DB_NAME = 'presensi_asisten';

const results = [];

async function step(name, fn) {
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
    throw err;
  }
}

async function testCompose(args) {
  const res = await runCmd('docker', ['compose', '-f', TEST_COMPOSE, ...args], { timeout: 180000 });
  if (res.code !== 0) {
    throw new Error(`docker compose ${args.join(' ')} failed (${res.code}): ${res.stderr || res.stdout}`);
  }
  return res;
}

async function runBootstrap({ skipMigrations = false } = {}) {
  const args = ['./infra/mysql/bootstrap-cluster.sh', '--env=none'];
  if (skipMigrations) args.push('--skip-migrations');
  return runCmd('bash', args, {
    env: {
      ...process.env,
      DOCKER_NETWORK: NETWORK,
      VM1_TAILSCALE_IP: 'mysql-node1',
      VM2_TAILSCALE_IP: 'mysql-node2',
      VM_MASTER_TAILSCALE_IP: 'mysql-node3',
      MYSQL_HOST_PORT: '3307',
      MYSQL_ROOT_PASSWORD: ROOT_PASS,
      MYSQL_CLUSTER_ADMIN_USER: ICADMIN_USER,
      MYSQL_CLUSTER_ADMIN_PASSWORD: ICADMIN_PASS,
      MYSQL_APP_USER: APP_USER,
      MYSQL_APP_PASSWORD: APP_PASS,
      MYSQL_DATABASE: DB_NAME,
    },
    timeout: 240000,
  });
}

async function mysqlViaNet({ host, port = 3307, user = 'root', password = ROOT_PASS, database = '', sql }) {
  const args = [
    'run', '--rm', '--network', NETWORK,
    '-e', `MYSQL_PWD=${password}`,
    'mysql:8.0',
    'mysql', '-h', host, '-P', String(port), '-u', user,
    '--batch', '--raw', '-N',
  ];
  if (database) args.push(database);
  args.push('-e', sql);
  const res = await runCmd('docker', args, { timeout: 30000 });
  if (res.code !== 0) {
    throw new Error(`mysql ${user}@${host}:${port} failed (${res.code}): ${res.stderr || res.stdout}`);
  }
  if (!res.stdout) return [];
  return res.stdout.split('\n').map((l) => l.split('\t'));
}

async function waitNodeReady(service, host) {
  await pollUntil(async () => {
    try {
      const rows = await mysqlViaNet({ host, port: 3307, sql: 'SELECT 1' });
      if (rows[0]?.[0] === '1') return { done: true, value: true };
    } catch {
      // keep waiting
    }
    return { done: false };
  }, { timeoutMs: 90000, intervalMs: 2000, label: `${service} ready` });
}

async function main() {
  const report = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    metrics: {},
    results,
  };

  // Start clean
  await runCmd('docker', ['compose', '-f', TEST_COMPOSE, '--profile', 'router', 'down', '-v', '--remove-orphans']);

  try {
    // 1. Negative test: < 3 nodes ONLINE -> bootstrap MUST fail with non-zero exit
    await step('1. Negative test: bootstrap fails non-zero when only 2/3 nodes are ONLINE', async () => {
      await testCompose(['up', '-d', 'mysql-node1', 'mysql-node2']);
      await waitNodeReady('mysql-node1', 'mysql-node1');
      await waitNodeReady('mysql-node2', 'mysql-node2');

      const res = await runBootstrap();
      assert.notEqual(res.code, 0, 'Expected bootstrap-cluster.sh to fail with non-zero exit when only 2/3 nodes are ONLINE');
      const combined = `${res.stdout}\n${res.stderr}`;
      assert.match(combined, /2\/3|STRICT 3-NODE CHECK FAILED|unreachable/i, `Unexpected failure message: ${combined}`);
      return `Exited with code=${res.code} as expected (3-node check rejected 2/3 online)`;
    });

    // 2. Positive test: start 3rd node -> bootstrap succeeds -> verify MYSQL communicationStack & SQL port 3307
    await step('2. Positive test: 3/3 nodes ONLINE, communicationStack=MYSQL, SQL port=3307, 1 PRIMARY + 2 SECONDARY', async () => {
      await testCompose(['up', '-d', 'mysql-node3']);
      await waitNodeReady('mysql-node3', 'mysql-node3');

      const res = await runBootstrap();
      assert.equal(res.code, 0, `Bootstrap failed (code=${res.code}): ${res.stderr}\n${res.stdout}`);

      // Verify communicationStack = MYSQL and consistent report_port = 3307 on all 3 nodes
      const stacks = [];
      for (const host of ['mysql-node1', 'mysql-node2', 'mysql-node3']) {
        const rows = await mysqlViaNet({
          host,
          sql: "SELECT @@hostname, @@port, @@report_port, @@group_replication_communication_stack",
        });
        assert.equal(rows.length, 1);
        const [hostname, port, reportPort, stack] = rows[0];
        assert.equal(port, '3307', `${hostname} port expected 3307, got ${port}`);
        assert.equal(reportPort, '3307', `${hostname} report_port expected 3307, got ${reportPort}`);
        assert.equal(stack, 'MYSQL', `${hostname} stack expected MYSQL, got ${stack}`);
        stacks.push(`${hostname}:${reportPort}/${stack}`);
      }

      const members = await mysqlViaNet({
        host: 'mysql-node1',
        sql: "SELECT MEMBER_HOST, MEMBER_PORT, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST",
      });
      assert.equal(members.length, 3, `Expected 3 members, got ${JSON.stringify(members)}`);
      const online = members.filter((m) => m[3] === 'ONLINE');
      const primaries = members.filter((m) => m[2] === 'PRIMARY' && m[3] === 'ONLINE');
      assert.equal(online.length, 3, `Expected 3 ONLINE members: ${JSON.stringify(members)}`);
      assert.equal(primaries.length, 1, `Expected 1 PRIMARY: ${JSON.stringify(members)}`);
      for (const m of members) {
        assert.equal(m[1], '3307', `Expected MEMBER_PORT=3307 for ${m[0]}, got ${m[1]}`);
      }

      // Verify re-running bootstrap is idempotent and exits 0
      const rerun = await runBootstrap({ skipMigrations: true });
      assert.equal(rerun.code, 0, `Idempotent re-run failed: ${rerun.stderr}\n${rerun.stdout}`);

      // Verify NO demo accounts exist after staging migrations
      const [[userCount]] = await mysqlViaNet({
        host: 'mysql-node1',
        database: DB_NAME,
        sql: 'SELECT COUNT(*) FROM users',
      });
      assert.equal(Number(userCount), 0, `Expected 0 demo accounts in fresh staging schema, found ${userCount}`);

      report.metrics.initialPrimary = primaries[0][0];
      report.metrics.nodes = stacks;
      return `3/3 ONLINE (${stacks.join(', ')}), primary=${primaries[0][0]}, 0 demo accounts, idempotent re-run PASS`;
    });

    // 3. Start MySQL Router & test RW write + RO read + idempotent bootstrap-admin + login
    let apiImage = process.env.E2E_API_IMAGE || 'presensi-local-api-1:latest';
    await step('3. MySQL Router (RW :6446 / RO :6447) + least-privilege app user + idempotent bootstrap-admin', async () => {
      await testCompose(['--profile', 'router', 'up', '-d', 'mysql-router']);

      // Wait until MySQL Router RW port accepts connections as presensi_app
      await pollUntil(async () => {
        try {
          const rows = await mysqlViaNet({
            host: 'mysql-router',
            port: 6446,
            user: APP_USER,
            password: APP_PASS,
            database: DB_NAME,
            sql: 'SELECT @@hostname',
          });
          if (rows[0]?.[0]) return { done: true, value: rows[0][0] };
        } catch {
          // router still bootstrapping
        }
        return { done: false };
      }, { timeoutMs: 60000, intervalMs: 2000, label: 'MySQL Router RW ready' });

      // Check which image name the local stack built for api-1 (fallback to presensi-api:test)
      const imgInspect = await runCmd('docker', ['image', 'inspect', apiImage]);
      if (imgInspect.code !== 0) {
        const fallback = await runCmd('docker', ['compose', '-f', 'docker-compose.local.yml', 'images', '-q', 'api-1']);
        if (fallback.code === 0 && fallback.stdout) {
          apiImage = fallback.stdout.trim();
        } else {
          apiImage = 'presensi-api:test';
        }
      }

      // Run bootstrap-admin twice via least-privilege presensi_app through MySQL Router :6446
      const runAdminBootstrap = () => runCmd('docker', [
        'run', '--rm', '--network', NETWORK,
        '-e', 'DB_HOST=mysql-router',
        '-e', 'DB_PORT=6446',
        '-e', `DB_USER=${APP_USER}`,
        '-e', `DB_PASSWORD=${APP_PASS}`,
        '-e', `DB_NAME=${DB_NAME}`,
        '-e', 'BOOTSTRAP_ADMIN_EMAIL=staging-admin@example.edu',
        '-e', 'BOOTSTRAP_ADMIN_PASSWORD=SyntheticStagePass123!',
        '-e', 'BOOTSTRAP_ADMIN_NAME=Staging Admin',
        '-e', 'BOOTSTRAP_ADMIN_NIM=ADM9001',
        apiImage,
        'node', 'dist/cli/bootstrap-admin.js',
      ], { timeout: 30000 });

      const b1 = await runAdminBootstrap();
      assert.equal(b1.code, 0, `bootstrap-admin #1 failed: ${b1.stderr}\n${b1.stdout}`);
      assert.match(b1.stdout, /CREATED/);
      assert.equal(b1.stdout.includes('SyntheticStagePass123!'), false, 'bootstrap-admin MUST NOT log password');

      const b2 = await runAdminBootstrap();
      assert.equal(b2.code, 0, `bootstrap-admin #2 failed: ${b2.stderr}\n${b2.stdout}`);
      assert.match(b2.stdout, /UNCHANGED/);

      const [[adminCount]] = await mysqlViaNet({
        host: 'mysql-router',
        port: 6446,
        user: APP_USER,
        password: APP_PASS,
        database: DB_NAME,
        sql: "SELECT COUNT(*) FROM users WHERE email = 'staging-admin@example.edu' AND role = 'ADMIN'",
      });
      assert.equal(Number(adminCount), 1);

      // Write a lab row via MySQL Router RW using least-privilege presensi_app
      await mysqlViaNet({
        host: 'mysql-router',
        port: 6446,
        user: APP_USER,
        password: APP_PASS,
        database: DB_NAME,
        sql: "INSERT INTO labs (lab_id, lab_code, name, room, status) VALUES ('01939000-0000-7000-8000-000000000001', 'CLUSTER-1', 'Cluster Lab 1', 'R1', 'ACTIVE')",
      });

      const roRead = await mysqlViaNet({
        host: 'mysql-router',
        port: 6447,
        user: APP_USER,
        password: APP_PASS,
        database: DB_NAME,
        sql: "SELECT lab_code FROM labs WHERE lab_code = 'CLUSTER-1'",
      });
      assert.equal(roRead[0]?.[0], 'CLUSTER-1');

      return 'MySQL Router RW/RO verified with presensi_app; bootstrap-admin CREATED -> UNCHANGED (idempotent, no password logged)';
    });

    // 4. Stop current PRIMARY -> verify automatic primary promotion -> write new data through MySQL Router
    await step('4. Primary stop -> automatic promotion -> write new data via MySQL Router on new PRIMARY', async () => {
      const stopStart = Date.now();
      await testCompose(['stop', 'mysql-node1']);

      const newPrimary = await pollUntil(async () => {
        try {
          const rows = await mysqlViaNet({
            host: 'mysql-router',
            port: 6446,
            user: APP_USER,
            password: APP_PASS,
            database: DB_NAME,
            sql: "SELECT @@hostname",
          });
          const host = rows[0]?.[0];
          if (host && host !== 'mysql-node1') {
            return { done: true, value: host };
          }
        } catch {
          // election/router failover in progress
        }
        return { done: false };
      }, { timeoutMs: 60000, intervalMs: 1500, label: 'new PRIMARY election + MySQL Router RW failover' });

      const failoverMs = Date.now() - stopStart;

      // Write new data through MySQL Router RW while old primary is down
      await mysqlViaNet({
        host: 'mysql-router',
        port: 6446,
        user: APP_USER,
        password: APP_PASS,
        database: DB_NAME,
        sql: "INSERT INTO labs (lab_id, lab_code, name, room, status) VALUES ('01939000-0000-7000-8000-000000000002', 'CLUSTER-FAILOVER', 'Failover Write Lab', 'R2', 'ACTIVE')",
      });

      report.metrics.primaryPromotion = { oldPrimary: 'mysql-node1', newPrimary, failoverMs };
      return `Old primary mysql-node1 stopped -> promoted ${newPrimary} in ${failoverMs}ms -> wrote CLUSTER-FAILOVER through MySQL Router`;
    });

    // 5. Restart old PRIMARY -> verify rejoin as SECONDARY, catch-up new data, strictly 1 PRIMARY
    await step('5. Restart old PRIMARY -> rejoins as SECONDARY, catches up new write, strictly 1 PRIMARY', async () => {
      const restartStart = Date.now();
      await testCompose(['start', 'mysql-node1']);
      await waitNodeReady('mysql-node1', 'mysql-node1');

      // Wait for autorejoin (or fallback rejoinInstance if autorejoin takes too long — first wait 35s for native autorejoin)
      let autoRejoined = false;
      try {
        await pollUntil(async () => {
          const members = await mysqlViaNet({
            host: 'mysql-node2',
            sql: "SELECT MEMBER_HOST, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST",
          });
          const n1 = members.find((m) => m[0] === 'mysql-node1');
          const online = members.filter((m) => m[2] === 'ONLINE');
          if (n1 && n1[2] === 'ONLINE' && n1[1] === 'SECONDARY' && online.length === 3) {
            return { done: true, value: members };
          }
          return { done: false, value: members };
        }, { timeoutMs: 40000, intervalMs: 2000, label: 'mysql-node1 autorejoin as SECONDARY' });
        autoRejoined = true;
      } catch {
        // Run idempotent bootstrap-cluster.sh (rejoinInstance) if native autorejoin wasn't triggered yet
        const rejoinRes = await runBootstrap({ skipMigrations: true });
        assert.equal(rejoinRes.code, 0, `Rejoin via bootstrap-cluster.sh failed: ${rejoinRes.stderr}\n${rejoinRes.stdout}`);
      }

      const members = await mysqlViaNet({
        host: 'mysql-node1',
        sql: "SELECT MEMBER_HOST, MEMBER_ROLE, MEMBER_STATE FROM performance_schema.replication_group_members ORDER BY MEMBER_HOST",
      });
      const online = members.filter((m) => m[2] === 'ONLINE');
      const primaries = members.filter((m) => m[1] === 'PRIMARY' && m[2] === 'ONLINE');
      const node1Row = members.find((m) => m[0] === 'mysql-node1');

      assert.equal(online.length, 3, `Expected 3 ONLINE after rejoin: ${JSON.stringify(members)}`);
      assert.equal(primaries.length, 1, `Expected strictly 1 PRIMARY: ${JSON.stringify(members)}`);
      assert.equal(node1Row?.[1], 'SECONDARY', `Expected mysql-node1 role=SECONDARY, got ${JSON.stringify(node1Row)}`);

      // Verify mysql-node1 caught up the row written while it was down
      const synced = await pollUntil(async () => {
        const rows = await mysqlViaNet({
          host: 'mysql-node1',
          database: DB_NAME,
          sql: "SELECT lab_code FROM labs WHERE lab_code = 'CLUSTER-FAILOVER'",
        });
        return rows[0]?.[0] === 'CLUSTER-FAILOVER' ? { done: true, value: true } : { done: false };
      }, { timeoutMs: 20000, intervalMs: 1000, label: 'mysql-node1 data catch-up' });
      assert.equal(synced, true);

      const rejoinMs = Date.now() - restartStart;
      report.metrics.rejoin = { autoRejoined, rejoinMs, primaryAfterRejoin: primaries[0][0], onlineCount: online.length };
      return `mysql-node1 rejoined as SECONDARY (${autoRejoined ? 'auto-rejoin' : 'bootstrap rejoin'}) in ${rejoinMs}ms; caught up CLUSTER-FAILOVER; 3/3 ONLINE, strictly 1 PRIMARY (${primaries[0][0]})`;
    });

    report.finishedAt = new Date().toISOString();
    await fs.writeFile(
      path.join(ROOT_DIR, 'tests/e2e/innodb-cluster-proof-result.json'),
      JSON.stringify(report, null, 2),
    );
    console.log(`\nInnoDB Cluster 3-node proof: ${results.length}/${results.length} passed, 0 failed.`);
  } finally {
    await runCmd('docker', ['compose', '-f', TEST_COMPOSE, '--profile', 'router', 'down', '-v', '--remove-orphans']);
  }
}

main().catch(async (err) => {
  await fs.writeFile(
    path.join(ROOT_DIR, 'tests/e2e/innodb-cluster-proof-result.json'),
    JSON.stringify({ startedAt: new Date().toISOString(), error: err.message, results }, null, 2),
  ).catch(() => {});
  console.error(err);
  process.exit(1);
});
