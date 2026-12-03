import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { apiRequest, pollUntil, randomId, sha256Buffer, sha256File, uploadMultipartAudio } from './lib/http.mjs';
import { composeMust, mysqlQuery, ROOT_DIR, runCmd } from './lib/docker.mjs';
import { s3Request } from './lib/s3.mjs';

const CFG = {
  caddyUrl: process.env.E2E_CADDY_URL || 'http://127.0.0.1:8080',
  api1Url: process.env.E2E_API1_URL || 'http://127.0.0.1:3101',
  api2Url: process.env.E2E_API2_URL || 'http://127.0.0.1:3102',
  worker1Url: process.env.E2E_WORKER1_URL || 'http://127.0.0.1:3201',
  worker2Url: process.env.E2E_WORKER2_URL || 'http://127.0.0.1:3202',
  mockRouterAUrl: process.env.E2E_MOCK_ROUTER_A_URL || 'http://127.0.0.1:4001',
  mockRouterBUrl: process.env.E2E_MOCK_ROUTER_B_URL || 'http://127.0.0.1:4002',
  monitorUrl: process.env.E2E_MONITOR_URL || 'http://127.0.0.1:3210',
  minio1Url: process.env.E2E_MINIO1_URL || 'http://127.0.0.1:9100',
  minio2Url: process.env.E2E_MINIO2_URL || 'http://127.0.0.1:9200',
  minioAccessKey: process.env.MINIO_ROOT_USER || 'minioadmin',
  minioSecretKey: process.env.MINIO_ROOT_PASSWORD || 'minioadmin123',
  minioAppAccessKey: process.env.MINIO_ACCESS_KEY || 'presensi_audio_local',
  minioAppSecretKey: process.env.MINIO_SECRET_KEY || 'presensi_audio_local_secret_123',
  minioBucket: process.env.MINIO_BUCKET || 'presensi-audio',
  expectedUserAgent: process.env.HTTP_USER_AGENT || 'PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)',
  adminLogin: process.env.E2E_ADMIN_LOGIN || 'admin@lab.example.edu',
  adminPassword: process.env.E2E_ADMIN_PASSWORD || 'Admin1234!',
  audioFixture: path.join(ROOT_DIR, 'tests/e2e/fixtures/sample-logbook.m4a'),
};

const report = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  metrics: {},
  routerBStatus: {
    localE2eMode: 'Tested via apps/worker live HTTP adapter against mock-9router-b (:4002) + unit-tested built-in ROUTER_B_MODE=mock adapter',
    realStagingStatus: 'PENDING staging confirmation of 9Router B Indonesian STT model ID (ready for env-only activation with ROUTER_B_MODE=live)',
  },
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
    report.tests.push({ name, status: 'FAIL', elapsedMs, error: err.message, stack: err.stack });
    console.error(`[FAIL] ${name} (${elapsedMs}ms) — ${err.message}`);
  }
}

async function resetMocks() {
  await apiRequest(CFG.mockRouterAUrl, '/__control/reset', { method: 'POST' });
  await apiRequest(CFG.mockRouterBUrl, '/__control/reset', { method: 'POST' });
}

async function setMockControl(url, body) {
  const res = await apiRequest(url, '/__control', { method: 'POST', body });
  assert.equal(res.status, 200, `Failed to set mock control at ${url}: ${JSON.stringify(res.body)}`);
  return res.body;
}

async function getMockControl(url) {
  const res = await apiRequest(url, '/__control');
  assert.equal(res.status, 200);
  return res.body;
}

async function getMockStats(url) {
  const res = await apiRequest(url, '/__stats');
  assert.equal(res.status, 200, `Failed to get /__stats from ${url}: ${res.status}`);
  return res.body;
}

async function login(baseUrl, loginValue, password) {
  const res = await apiRequest(baseUrl, '/api/v1/auth/login', {
    method: 'POST',
    body: { login: loginValue, password, device_label: 'e2e-runner' },
  });
  assert.equal(res.status, 200, `Login failed for ${loginValue}: status=${res.status} body=${JSON.stringify(res.body)}`);
  assert.equal(res.body?.success, true);
  assert.ok(res.body?.data?.access_token);
  assert.ok(res.body?.data?.refresh_token);
  return res.body.data;
}

async function createTempAssistant(adminToken, suffix) {
  const nim = `E2E${Date.now().toString().slice(-6)}${suffix}`;
  const email = `e2e.${nim.toLowerCase()}@lab.example.edu`;
  const password = 'AsistenE2E123!';
  const res = await apiRequest(CFG.caddyUrl, '/api/v1/admin/users', {
    method: 'POST',
    token: adminToken,
    body: {
      nim,
      email,
      full_name: `Asisten E2E ${suffix}`,
      password,
      role: 'ASISTEN', // Verify alias normalization to ASSISTANT
    },
  });
  assert.equal(res.status, 201, `Create assistant failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.data.role, 'ASSISTANT', 'Expected ASISTEN alias to normalize to ASSISTANT');
  return { ...res.body.data, password };
}

async function waitForHealth(url, label, timeoutMs = 45000) {
  return pollUntil(async () => {
    try {
      const res = await apiRequest(url, '/api/v1/health', { timeoutMs: 3000 });
      if (res.status === 200 && res.body?.data?.status === 'ok') {
        return { done: true, value: res.body.data };
      }
      return { done: false, value: res.status };
    } catch {
      return { done: false };
    }
  }, { timeoutMs, intervalMs: 1000, label });
}

async function waitForWorkerHealth(url, label, timeoutMs = 30000) {
  return pollUntil(async () => {
    try {
      const res = await apiRequest(url, '/health', { timeoutMs: 3000 });
      if (res.status === 200) return { done: true, value: res.body };
      return { done: false, value: res.status };
    } catch {
      return { done: false };
    }
  }, { timeoutMs, intervalMs: 1000, label });
}

async function main() {
  const fixture = await sha256File(CFG.audioFixture);
  report.metrics.audioFixture = {
    path: 'tests/e2e/fixtures/sample-logbook.m4a',
    sizeBytes: fixture.size,
    sha256: fixture.sha256,
  };

  // Ensure all services are up and mocks clean before running
  await waitForHealth(CFG.api1Url, 'api-1 health');
  await waitForHealth(CFG.api2Url, 'api-2 health');
  await waitForHealth(CFG.caddyUrl, 'caddy LB health');
  await waitForWorkerHealth(CFG.worker1Url, 'worker-1 health');
  await waitForWorkerHealth(CFG.worker2Url, 'worker-2 health');
  await resetMocks();

  // =========================================================================
  // SUITE 1: Admin Web, Caddy LB distribution & API failover
  // =========================================================================
  await runTest('1.1 Caddy serves built Admin Web SPA at /', async () => {
    const res = await apiRequest(CFG.caddyUrl, '/');
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type'] || ''), /text\/html/i);
    assert.match(String(res.body || ''), /<html|<div id="root"/i);
    return 'HTTP 200 HTML served by Caddy';
  });

  await runTest('1.2 Caddy LB distributes /api/v1/health across api-1 and api-2', async () => {
    const counts = { 'api-1': 0, 'api-2': 0, other: 0 };
    for (let i = 0; i < 20; i += 1) {
      const res = await apiRequest(CFG.caddyUrl, '/api/v1/health');
      assert.equal(res.status, 200);
      const id = res.body?.data?.instance_id || res.body?.meta?.instance_id;
      if (id === 'api-1' || id === 'api-2') counts[id] += 1;
      else counts.other += 1;
    }
    assert.ok(counts['api-1'] > 0, `Expected api-1 hits > 0, got ${JSON.stringify(counts)}`);
    assert.ok(counts['api-2'] > 0, `Expected api-2 hits > 0, got ${JSON.stringify(counts)}`);
    report.metrics.caddyDistribution = counts;
    return `20 requests -> api-1: ${counts['api-1']}, api-2: ${counts['api-2']}`;
  });

  await runTest('1.3 Stopping api-1 fails over cleanly to api-2 and recovers on restart', async () => {
    const stopStart = Date.now();
    await composeMust(['stop', 'api-1']);
    try {
      // Wait until Caddy routes exclusively to api-2 with 200 OK
      const failoverMs = await pollUntil(async () => {
        const res = await apiRequest(CFG.caddyUrl, '/api/v1/health', { timeoutMs: 3000 });
        if (res.status === 200 && res.body?.data?.instance_id === 'api-2') {
          return { done: true, value: Date.now() - stopStart };
        }
        return { done: false, value: res.status };
      }, { timeoutMs: 20000, intervalMs: 500, label: 'Caddy failover to api-2' });

      for (let i = 0; i < 10; i += 1) {
        const res = await apiRequest(CFG.caddyUrl, '/api/v1/health');
        assert.equal(res.status, 200, `Request #${i} during api-1 outage failed with ${res.status}`);
        assert.equal(res.body?.data?.instance_id, 'api-2');
      }

      // Restart api-1 and verify it rejoins LB rotation
      const restartStart = Date.now();
      await composeMust(['start', 'api-1']);
      await waitForHealth(CFG.api1Url, 'api-1 restart health');

      const recoveryMs = await pollUntil(async () => {
        for (let i = 0; i < 6; i += 1) {
          const res = await apiRequest(CFG.caddyUrl, '/api/v1/health');
          if (res.status === 200 && res.body?.data?.instance_id === 'api-1') {
            return { done: true, value: Date.now() - restartStart };
          }
        }
        return { done: false };
      }, { timeoutMs: 30000, intervalMs: 1000, label: 'api-1 rejoin Caddy LB' });

      report.metrics.apiFailover = { failoverMs, recoveryMs };
      return `10/10 served by api-2 during api-1 outage (failover ${failoverMs}ms), api-1 rejoined LB (${recoveryMs}ms)`;
    } finally {
      await composeMust(['start', 'api-1']);
      await waitForHealth(CFG.api1Url, 'api-1 ensure healthy');
    }
  });

  // =========================================================================
  // SUITE 2: Full Assistant + Admin E2E Flow & RBAC
  // =========================================================================
  let adminToken = null;
  let labA = null;
  let labB = null;
  let suite2Assistant = null;
  let suite2AttendanceId = null;
  let suite2LogbookId = null;
  let suite2ObjectKey = null;

  await runTest('2.1 Admin login, RBAC enforcement, Lab CRUD & QR rotation', async () => {
    const unauth = await apiRequest(CFG.caddyUrl, '/api/v1/admin/summary');
    assert.equal(unauth.status, 401, `Expected 401 unauthenticated, got ${unauth.status}`);

    const adminAuth = await login(CFG.caddyUrl, CFG.adminLogin, CFG.adminPassword);
    assert.equal(adminAuth.user.role, 'ADMIN');
    adminToken = adminAuth.access_token;

    const codeSuffix = Date.now().toString().slice(-4);
    const createA = await apiRequest(CFG.caddyUrl, '/api/v1/admin/laboratories', {
      method: 'POST',
      token: adminToken,
      body: { lab_code: `E2EA-${codeSuffix}`, name: `Lab E2E Alpha ${codeSuffix}`, room: 'Ruang E2E.1' },
    });
    assert.equal(createA.status, 201, `Create Lab A failed: ${JSON.stringify(createA.body)}`);
    const oldQrPayload = createA.body.data.qr_payload;

    // Rotate QR on Lab A
    const rotateA = await apiRequest(CFG.caddyUrl, `/api/v1/admin/laboratories/${createA.body.data.lab_id}/rotate-qr`, {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(rotateA.status, 200);
    assert.notEqual(rotateA.body.data.qr_payload, oldQrPayload, 'QR payload must change on rotation');
    assert.equal(rotateA.body.data.qr_version, createA.body.data.qr_version + 1);
    labA = { ...rotateA.body.data, oldQrPayload };

    const createB = await apiRequest(CFG.caddyUrl, '/api/v1/admin/laboratories', {
      method: 'POST',
      token: adminToken,
      body: { lab_code: `E2EB-${codeSuffix}`, name: `Lab E2E Beta ${codeSuffix}`, room: 'Ruang E2E.2' },
    });
    assert.equal(createB.status, 201);
    labB = createB.body.data;

    return `Admin authenticated; created ${labA.lab_code} (QR rotated v1->v2) and ${labB.lab_code}`;
  });

  await runTest('2.2 Assistant creation, email+NIM login, refresh token, and RBAC denial on admin API', async () => {
    suite2Assistant = await createTempAssistant(adminToken, 'A1');

    // Login via Email
    const emailAuth = await login(CFG.caddyUrl, suite2Assistant.email, suite2Assistant.password);
    assert.equal(emailAuth.user.email, suite2Assistant.email);
    assert.equal(emailAuth.user.role, 'ASSISTANT');

    // Login via NIM
    const nimAuth = await login(CFG.caddyUrl, suite2Assistant.nim, suite2Assistant.password);
    assert.equal(nimAuth.user.nim, suite2Assistant.nim);

    // Refresh token rotation
    const refreshRes = await apiRequest(CFG.caddyUrl, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refresh_token: nimAuth.refresh_token },
    });
    assert.equal(refreshRes.status, 200);
    assert.ok(refreshRes.body.data.access_token);
    suite2Assistant.token = refreshRes.body.data.access_token;

    // /me profile check
    const meRes = await apiRequest(CFG.caddyUrl, '/api/v1/me', { token: suite2Assistant.token });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.user_id, suite2Assistant.user_id);

    // RBAC: assistant blocked from admin endpoints
    const forbidden = await apiRequest(CFG.caddyUrl, '/api/v1/admin/summary', { token: suite2Assistant.token });
    assert.equal(forbidden.status, 403, `Expected 403 for ASSISTANT on admin endpoint, got ${forbidden.status}`);

    return `Email & NIM login + refresh OK; ASSISTANT blocked (403) from /admin/summary`;
  });

  await runTest('2.3 Full Assistant Flow: QR check-in, duplicate guard, wrong-lab guard, check-out, M4A upload, STT+AI format, edit & confirm', async () => {
    const token = suite2Assistant.token;

    // 1. Initial state
    const initCurr = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/current', { token });
    assert.equal(initCurr.status, 200);
    assert.equal(initCurr.body.data.state, 'NO_ACTIVE_ATTENDANCE');

    // 2. Old rotated QR must be rejected
    const oldQrRes = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
      method: 'POST',
      token,
      idempotencyKey: randomId('idem-oldqr'),
      body: { qr_payload: labA.oldQrPayload },
    });
    assert.equal(oldQrRes.status, 422, `Expected 422 for rotated QR, got ${oldQrRes.status}`);
    assert.equal(oldQrRes.body?.error?.code, 'QR_INVALID');

    // 3. Valid check-in with Lab A active QR
    const checkInRes = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
      method: 'POST',
      token,
      idempotencyKey: randomId('idem-in'),
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(checkInRes.status, 201, `Check-in failed: ${checkInRes.status} ${JSON.stringify(checkInRes.body)}`);
    assert.equal(checkInRes.body.data.status, 'CHECKED_IN');
    suite2AttendanceId = checkInRes.body.data.attendance_id;

    // 4. Active session verified
    const activeCurr = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/current', { token });
    assert.equal(activeCurr.status, 200);
    assert.equal(activeCurr.body.data.state, 'CHECKED_IN');
    assert.equal(activeCurr.body.data.attendance.attendance_id, suite2AttendanceId);

    // 5. Duplicate check-in blocked
    const dupRes = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
      method: 'POST',
      token,
      idempotencyKey: randomId('idem-dup'),
      body: { qr_payload: labB.qr_payload },
    });
    assert.equal(dupRes.status, 409, `Expected 409 duplicate check-in, got ${dupRes.status}`);
    assert.equal(dupRes.body?.error?.code, 'ACTIVE_ATTENDANCE_EXISTS');

    // 6. Wrong lab QR on check-out rejected
    const wrongLabRes = await apiRequest(CFG.caddyUrl, `/api/v1/attendance/${suite2AttendanceId}/check-out`, {
      method: 'POST',
      token,
      idempotencyKey: randomId('idem-wronglab'),
      body: { qr_payload: labB.qr_payload },
    });
    assert.equal(wrongLabRes.status, 422, `Expected 422 LAB_MISMATCH, got ${wrongLabRes.status}`);
    assert.equal(wrongLabRes.body?.error?.code, 'LAB_MISMATCH');

    // 7. Same lab QR check-out -> PENDING_LOGBOOK
    const checkOutRes = await apiRequest(CFG.caddyUrl, `/api/v1/attendance/${suite2AttendanceId}/check-out`, {
      method: 'POST',
      token,
      idempotencyKey: randomId('idem-out'),
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(checkOutRes.status, 200, `Check-out failed: ${checkOutRes.status} ${JSON.stringify(checkOutRes.body)}`);
    assert.equal(checkOutRes.body.data.status, 'PENDING_LOGBOOK');
    assert.equal(checkOutRes.body.data.logbook_status, 'DRAFT');
    assert.ok(checkOutRes.body.data.checkout_scanned_at);
    const checkoutScannedAt = checkOutRes.body.data.checkout_scanned_at;
    suite2LogbookId = checkOutRes.body.data.logbook_id;

    // 8. Upload M4A audio -> 202 immediate confirmation after 1 MinIO write + MySQL job creation
    const { res: uploadRes, sha256, size } = await uploadMultipartAudio(
      CFG.caddyUrl,
      `/api/v1/logbooks/${suite2LogbookId}/audio`,
      {
        token,
        filePath: CFG.audioFixture,
        durationSeconds: 2,
        idempotencyKey: randomId('idem-audio'),
      },
    );
    assert.equal(uploadRes.status, 202, `Audio upload failed: ${uploadRes.status} ${JSON.stringify(uploadRes.body)}`);
    assert.equal(uploadRes.body.data.status, 'PROCESSING');
    assert.equal(uploadRes.body.data.audio_sha256, sha256);
    assert.equal(uploadRes.body.data.audio_size_bytes, size);
    assert.ok(uploadRes.body.data.job_id);
    report.metrics.audioUploadMs = uploadRes.elapsedMs;

    // 9. Poll until worker completes STT + Indonesian logbook formatting
    const readyLogbook = await pollUntil(async () => {
      const lbRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${suite2LogbookId}`, { token });
      if (lbRes.status === 200 && lbRes.body?.data?.status === 'READY_REVIEW') {
        return { done: true, value: lbRes.body.data };
      }
      return { done: false, value: lbRes.body?.data?.status };
    }, { timeoutMs: 30000, intervalMs: 1000, label: 'logbook READY_REVIEW' });

    assert.ok(readyLogbook.raw_transcript && readyLogbook.raw_transcript.length > 10, 'raw_transcript empty');
    assert.ok(readyLogbook.ai_formatted_text && readyLogbook.ai_formatted_text.length > 10, 'ai_formatted_text empty');
    assert.notEqual(readyLogbook.raw_transcript, readyLogbook.ai_formatted_text, 'raw_transcript must differ from ai_formatted_text');

    // Wait 1.1s so confirmed_at is strictly distinct from checkout_scanned_at
    await new Promise((r) => setTimeout(r, 1100));

    // 10. Assistant edits & confirms logbook
    const editedFinalText = `${readyLogbook.ai_formatted_text}\n- Catatan tambahan asisten setelah tinjauan manual E2E.`;
    const confirmRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${suite2LogbookId}/confirm`, {
      method: 'POST',
      token,
      idempotencyKey: randomId('idem-confirm'),
      body: {
        final_text: editedFinalText,
        acknowledged: true,
      },
    });
    assert.equal(confirmRes.status, 200, `Confirm failed: ${confirmRes.status} ${JSON.stringify(confirmRes.body)}`);
    assert.equal(confirmRes.body.data.attendance_status, 'COMPLETED');
    assert.equal(confirmRes.body.data.logbook_status, 'CONFIRMED');
    assert.equal(confirmRes.body.data.source, 'AI_REVIEWED');
    assert.ok(confirmRes.body.data.checked_out_at);
    assert.ok(confirmRes.body.data.completed_at);
    assert.notEqual(
      confirmRes.body.data.checked_out_at,
      confirmRes.body.data.completed_at,
      'checked_out_at (scan-out) and completed_at (confirmed_at) must be stored separately',
    );
    assert.equal(
      new Date(confirmRes.body.data.checked_out_at).getTime(),
      new Date(checkoutScannedAt).getTime(),
      'checked_out_at must match original checkout_scanned_at',
    );

    // 11. Verify raw_transcript and ai_formatted_text remained untouched after confirm
    const finalLbRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${suite2LogbookId}`, { token });
    assert.equal(finalLbRes.status, 200);
    assert.equal(finalLbRes.body.data.raw_transcript, readyLogbook.raw_transcript);
    assert.equal(finalLbRes.body.data.ai_formatted_text, readyLogbook.ai_formatted_text);
    assert.equal(finalLbRes.body.data.final_text, editedFinalText);

    // 12. Verify Admin API reflects the exact same presensi, logbook, and private audio
    const adminAtt = await apiRequest(CFG.caddyUrl, `/api/v1/admin/attendance/${suite2AttendanceId}`, { token: adminToken });
    assert.equal(adminAtt.status, 200);
    assert.equal(adminAtt.body.data.status, 'COMPLETED');
    assert.equal(adminAtt.body.data.logbook.raw_transcript, readyLogbook.raw_transcript);
    assert.equal(adminAtt.body.data.logbook.ai_formatted_text, readyLogbook.ai_formatted_text);
    assert.equal(adminAtt.body.data.logbook.final_text, editedFinalText);

    const adminLb = await apiRequest(CFG.caddyUrl, `/api/v1/admin/logbooks/${suite2LogbookId}`, { token: adminToken });
    assert.equal(adminLb.status, 200);
    assert.equal(adminLb.body.data.audio_sha256, sha256);

    const adminSum = await apiRequest(CFG.caddyUrl, '/api/v1/admin/summary', { token: adminToken });
    assert.equal(adminSum.status, 200);
    assert.ok(adminSum.body.data.stats.completed_count >= 1);

    // Private audio access: unauthenticated denied, Admin & Owner succeed with exact SHA-256
    const unauthAudio = await apiRequest(CFG.caddyUrl, `/api/v1/admin/logbooks/${suite2LogbookId}/audio`);
    assert.equal(unauthAudio.status, 401);

    const adminAudio = await apiRequest(CFG.caddyUrl, `/api/v1/admin/logbooks/${suite2LogbookId}/audio`, { token: adminToken });
    assert.equal(adminAudio.status, 200);
    assert.ok(adminAudio.buffer, 'Admin audio response did not return binary buffer');
    assert.equal(sha256Buffer(adminAudio.buffer), sha256, 'Admin streamed audio SHA-256 mismatch');

    const ownerAudio = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${suite2LogbookId}/audio-access`, { token });
    assert.equal(ownerAudio.status, 200);
    assert.ok(ownerAudio.buffer);
    assert.equal(sha256Buffer(ownerAudio.buffer), sha256, 'Owner streamed audio SHA-256 mismatch');

    // Fetch exact object key from MySQL for Suite 4 replication verification
    const rows = await mysqlQuery(
      `SELECT audio_object_key FROM logbooks WHERE logbook_id = '${suite2LogbookId}'`,
    );
    assert.equal(rows.length, 1);
    suite2ObjectKey = rows[0][0];

    return `E2E flow complete: upload ${uploadRes.elapsedMs}ms, STT provider=${readyLogbook.stt_provider}, check_out_at != confirmed_at, raw/ai/final preserved, private audio SHA-256 verified`;
  });

  // =========================================================================
  // SUITE 3: Cross-Backend Idempotency-Key Retry (api-1 -> api-2 -> Caddy)
  // =========================================================================
  let suite3Assistant = null;
  let suite3AttendanceId = null;
  let suite3LogbookId = null;

  await runTest('3.1 Cross-backend Idempotency-Key check-in & check-out (api-1 -> api-2 -> Caddy) with zero duplicate MySQL rows', async () => {
    suite3Assistant = await createTempAssistant(adminToken, 'A2');
    const auth = await login(CFG.api1Url, suite3Assistant.email, suite3Assistant.password);
    suite3Assistant.token = auth.access_token;

    const idemIn = randomId('idem-xbe-in');
    const res1 = await apiRequest(CFG.api1Url, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: suite3Assistant.token,
      idempotencyKey: idemIn,
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(res1.status, 201, `API-1 check-in failed: ${res1.status} ${JSON.stringify(res1.body)}`);
    assert.equal(res1.body.meta.instance_id, 'api-1');

    // Exact retry directly against API-2
    const res2 = await apiRequest(CFG.api2Url, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: suite3Assistant.token,
      idempotencyKey: idemIn,
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(res2.status, 201, `API-2 idempotent retry returned ${res2.status} ${JSON.stringify(res2.body)}`);
    assert.equal(res2.body.data.attendance_id, res1.body.data.attendance_id, 'API-2 must return identical attendance_id');

    // Exact retry via Caddy LB
    const res3 = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: suite3Assistant.token,
      idempotencyKey: idemIn,
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(res3.status, 201);
    assert.equal(res3.body.data.attendance_id, res1.body.data.attendance_id);

    // Same key with DIFFERENT payload -> 409 IDEMPOTENCY_KEY_REUSED
    const resConflict = await apiRequest(CFG.api2Url, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: suite3Assistant.token,
      idempotencyKey: idemIn,
      body: { qr_payload: labB.qr_payload },
    });
    assert.equal(resConflict.status, 409, `Expected 409 on reused key with different payload, got ${resConflict.status}`);
    assert.equal(resConflict.body?.error?.code, 'IDEMPOTENCY_KEY_REUSED');

    // Verify strictly 1 attendance row in MySQL
    const [[attCount]] = await mysqlQuery(
      `SELECT COUNT(*) FROM attendance_sessions WHERE user_id = '${suite3Assistant.user_id}'`,
    );
    assert.equal(Number(attCount), 1, `Expected 1 attendance row in MySQL, found ${attCount}`);
    suite3AttendanceId = res1.body.data.attendance_id;

    // Cross-backend idempotent check-out: API-2 -> API-1
    const idemOut = randomId('idem-xbe-out');
    const out1 = await apiRequest(CFG.api2Url, `/api/v1/attendance/${suite3AttendanceId}/check-out`, {
      method: 'POST',
      token: suite3Assistant.token,
      idempotencyKey: idemOut,
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(out1.status, 200);
    const out2 = await apiRequest(CFG.api1Url, `/api/v1/attendance/${suite3AttendanceId}/check-out`, {
      method: 'POST',
      token: suite3Assistant.token,
      idempotencyKey: idemOut,
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(out2.status, 200);
    assert.equal(out2.body.data.logbook_id, out1.body.data.logbook_id);

    const [[lbCount]] = await mysqlQuery(
      `SELECT COUNT(*) FROM logbooks WHERE attendance_id = '${suite3AttendanceId}'`,
    );
    assert.equal(Number(lbCount), 1, `Expected 1 logbook row, found ${lbCount}`);
    suite3LogbookId = out1.body.data.logbook_id;

    return `api-1 -> api-2 -> Caddy retries identical (attendance_id=${suite3AttendanceId}, MySQL rows=1), payload mismatch -> 409`;
  });

  // =========================================================================
  // SUITE 4: Async MinIO Audio Replication & MinIO Failover
  // =========================================================================
  await runTest('4.1 Async MinIO-1 -> MinIO-2 audio replication with identical SHA-256 checksum', async () => {
    assert.ok(suite2LogbookId && suite2ObjectKey, 'Suite 2 audio upload must succeed first');

    await pollUntil(async () => {
      const rows = await mysqlQuery(
        `SELECT replicated_to_secondary FROM logbooks WHERE logbook_id = '${suite2LogbookId}'`,
      );
      if (rows[0]?.[0] === '1') return { done: true, value: true };
      return { done: false, value: rows[0]?.[0] };
    }, { timeoutMs: 30000, intervalMs: 1000, label: 'MinIO-1 -> MinIO-2 replication' });

    const obj1 = await s3Request({
      endpoint: CFG.minio1Url,
      accessKey: CFG.minioAccessKey,
      secretKey: CFG.minioSecretKey,
      bucket: CFG.minioBucket,
      key: suite2ObjectKey,
    });
    const obj2 = await s3Request({
      endpoint: CFG.minio2Url,
      accessKey: CFG.minioAccessKey,
      secretKey: CFG.minioSecretKey,
      bucket: CFG.minioBucket,
      key: suite2ObjectKey,
    });

    assert.equal(obj1.status, 200, `MinIO-1 GET failed: ${obj1.status}`);
    assert.equal(obj2.status, 200, `MinIO-2 GET failed: ${obj2.status}`);
    assert.equal(obj1.sha256, fixture.sha256, 'MinIO-1 SHA-256 mismatch');
    assert.equal(obj2.sha256, fixture.sha256, 'MinIO-2 SHA-256 mismatch');
    assert.equal(obj1.sha256, obj2.sha256, 'MinIO-1 vs MinIO-2 SHA-256 mismatch');

    return `Verified identical SHA-256 (${obj1.sha256.slice(0, 16)}...) on both MinIO-1 and MinIO-2 for ${suite2ObjectKey}`;
  });

  await runTest('4.2 MinIO-1 outage failover upload to MinIO-2 + async replication back to MinIO-1 after recovery', async () => {
    assert.ok(suite3LogbookId, 'Suite 3 pending logbook required');

    await composeMust(['stop', 'minio-1']);
    let failoverObjectKey = null;
    try {
      const { res: upRes, sha256 } = await uploadMultipartAudio(
        CFG.caddyUrl,
        `/api/v1/logbooks/${suite3LogbookId}/audio`,
        {
          token: suite3Assistant.token,
          filePath: CFG.audioFixture,
          durationSeconds: 2,
          idempotencyKey: randomId('idem-minio-failover'),
        },
      );
      assert.equal(upRes.status, 202, `Upload during MinIO-1 outage failed: ${upRes.status} ${JSON.stringify(upRes.body)}`);
      assert.equal(upRes.body.data.audio_sha256, sha256);

      const [[primaryNode, objKey]] = await mysqlQuery(
        `SELECT audio_primary_node, audio_object_key FROM logbooks WHERE logbook_id = '${suite3LogbookId}'`,
      );
      assert.equal(primaryNode, 'minio-2', `Expected audio_primary_node=minio-2 during outage, got ${primaryNode}`);
      failoverObjectKey = objKey;

      // Verify object is readable directly from MinIO-2 AND via API while MinIO-1 is stopped
      const obj2 = await s3Request({
        endpoint: CFG.minio2Url,
        accessKey: CFG.minioAccessKey,
        secretKey: CFG.minioSecretKey,
        bucket: CFG.minioBucket,
        key: failoverObjectKey,
      });
      assert.equal(obj2.status, 200);
      assert.equal(obj2.sha256, fixture.sha256);

      const apiAudio = await apiRequest(CFG.caddyUrl, `/api/v1/admin/logbooks/${suite3LogbookId}/audio`, { token: adminToken });
      assert.equal(apiAudio.status, 200);
      assert.equal(sha256Buffer(apiAudio.buffer), fixture.sha256);

      // Restart MinIO-1 and verify worker asynchronously replicates minio-2 -> minio-1
      const recoverStart = Date.now();
      await composeMust(['start', 'minio-1']);

      await pollUntil(async () => {
        const rows = await mysqlQuery(
          `SELECT replicated_to_secondary FROM logbooks WHERE logbook_id = '${suite3LogbookId}'`,
        );
        if (rows[0]?.[0] === '1') return { done: true, value: true };
        return { done: false, value: rows[0]?.[0] };
      }, { timeoutMs: 45000, intervalMs: 1000, label: 'MinIO-2 -> MinIO-1 recovery replication' });

      const obj1 = await s3Request({
        endpoint: CFG.minio1Url,
        accessKey: CFG.minioAccessKey,
        secretKey: CFG.minioSecretKey,
        bucket: CFG.minioBucket,
        key: failoverObjectKey,
      });
      assert.equal(obj1.status, 200, `MinIO-1 GET after recovery failed: ${obj1.status}`);
      assert.equal(obj1.sha256, fixture.sha256, 'Recovered MinIO-1 SHA-256 mismatch');
      const recoveryMs = Date.now() - recoverStart;
      report.metrics.minioFailoverRecoveryMs = recoveryMs;

      return `Upload succeeded on minio-2 while minio-1 stopped; after restart, replicated back to minio-1 in ${recoveryMs}ms with identical SHA-256`;
    } finally {
      await composeMust(['start', 'minio-1']);
      await pollUntil(async () => {
        try {
          const res = await fetch(`${CFG.minio1Url}/minio/health/live`);
          if (res.ok) return { done: true, value: true };
        } catch {
          // keep polling
        }
        return { done: false };
      }, { timeoutMs: 25000, intervalMs: 500, label: 'minio-1 restart live' });
    }
  });

  await runTest('4.3 MinIO least-privilege app key: presensi-audio object R/W allowed, Admin/CreateBucket/other-bucket AccessDenied (403)', async () => {
    const testKey = `e2e-policy-probe/${randomId('probe')}.txt`;
    const body = 'least-privilege-minio-probe';

    for (const [nodeName, endpoint] of [['minio-1', CFG.minio1Url], ['minio-2', CFG.minio2Url]]) {
      // Allowed: PutObject, GetObject, DeleteObject on presensi-audio
      const putObj = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'PUT',
        bucket: CFG.minioBucket,
        key: testKey,
        body,
        contentType: 'text/plain',
      });
      assert.equal(putObj.status, 200, `${nodeName} PutObject on ${CFG.minioBucket} failed: ${putObj.status} ${putObj.text}`);

      const getObj = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'GET',
        bucket: CFG.minioBucket,
        key: testKey,
      });
      assert.equal(getObj.status, 200, `${nodeName} GetObject on ${CFG.minioBucket} failed: ${getObj.status}`);

      const delObj = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'DELETE',
        bucket: CFG.minioBucket,
        key: testKey,
      });
      assert.ok(delObj.status === 204 || delObj.status === 200, `${nodeName} DeleteObject failed: ${delObj.status}`);

      // ListAllMyBuckets (GET /) in MinIO only returns buckets the policy permits (strictly presensi-audio)
      const listAll = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'GET',
      });
      assert.equal(listAll.status, 200);
      const listXml = listAll.buffer ? listAll.buffer.toString('utf8') : '';
      const bucketNames = [...listXml.matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1]);
      assert.deepEqual(bucketNames, [CFG.minioBucket], `${nodeName} ListBuckets exposed unexpected buckets: ${JSON.stringify(bucketNames)}`);

      // Denied (403 AccessDenied): MinIO Admin API
      const adminCall = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'GET',
        bucket: 'minio',
        key: 'admin/v3/info',
      });
      assert.equal(adminCall.status, 403, `${nodeName} Admin API expected 403, got ${adminCall.status}`);
      assert.match(adminCall.text || '', /AccessDenied/i);

      // Denied (403 AccessDenied): CreateBucket (PUT /forbidden-bucket-e2e)
      const createBucket = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'PUT',
        bucket: 'forbidden-bucket-e2e',
      });
      assert.equal(createBucket.status, 403, `${nodeName} CreateBucket expected 403, got ${createBucket.status}`);
      assert.match(createBucket.text || '', /AccessDenied/i);

      // Denied (403 AccessDenied): ListBucket / PutObject / GetObject on another bucket
      const listOther = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'GET',
        bucket: 'other-bucket-e2e',
      });
      assert.equal(listOther.status, 403, `${nodeName} other-bucket ListBucket expected 403, got ${listOther.status}`);
      assert.match(listOther.text || '', /AccessDenied/i);

      const putOther = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'PUT',
        bucket: 'other-bucket-e2e',
        key: 'secret.txt',
        body: 'nope',
      });
      assert.equal(putOther.status, 403, `${nodeName} other-bucket PutObject expected 403, got ${putOther.status}`);
      assert.match(putOther.text || '', /AccessDenied/i);

      const getOther = await s3Request({
        endpoint,
        accessKey: CFG.minioAppAccessKey,
        secretKey: CFG.minioAppSecretKey,
        method: 'GET',
        bucket: 'other-bucket-e2e',
        key: 'secret.txt',
      });
      assert.equal(getOther.status, 403, `${nodeName} other-bucket GetObject expected 403, got ${getOther.status}`);
      assert.match(getOther.text || '', /AccessDenied/i);
    }

    return 'Verified on both minio-1 & minio-2: presensi-audio R/W=200/204; Admin API / CreateBucket / List+Put+Get other-bucket=403 AccessDenied';
  });

  // =========================================================================
  // SUITE 5: Worker Crash & Lease Recovery (No Duplicate Logbooks)
  // =========================================================================
  await runTest('5.1 Worker SIGKILL mid-job -> lease expiry -> worker-2 reclaims cleanly with zero duplicate logbooks', async () => {
    const asst = await createTempAssistant(adminToken, 'W1');
    const auth = await login(CFG.caddyUrl, asst.email, asst.password);

    const ci = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: auth.access_token,
      idempotencyKey: randomId('idem-crash-in'),
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(ci.status, 201);
    const attId = ci.body.data.attendance_id;

    const co = await apiRequest(CFG.caddyUrl, `/api/v1/attendance/${attId}/check-out`, {
      method: 'POST',
      token: auth.access_token,
      idempotencyKey: randomId('idem-crash-out'),
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(co.status, 200);
    const lbId = co.body.data.logbook_id;

    // Stop worker-2 and delay mock-9router-a so worker-1 holds the lease long enough for deterministic SIGKILL
    await composeMust(['stop', 'worker-2']);
    await resetMocks();
    await setMockControl(CFG.mockRouterAUrl, { mode: 'timeout', delayMs: 8000, endpoint: 'stt' });
    await setMockControl(CFG.mockRouterBUrl, { mode: 'timeout', delayMs: 8000, endpoint: 'stt' });

    try {
      const { res: upRes } = await uploadMultipartAudio(
        CFG.caddyUrl,
        `/api/v1/logbooks/${lbId}/audio`,
        {
          token: auth.access_token,
          filePath: CFG.audioFixture,
          durationSeconds: 2,
          idempotencyKey: randomId('idem-crash-audio'),
        },
      );
      assert.equal(upRes.status, 202);
      const jobId = upRes.body.data.job_id;

      // Wait until worker-1 holds the lease
      await pollUntil(async () => {
        const rows = await mysqlQuery(
          `SELECT status, lease_owner, attempts FROM stt_jobs WHERE job_id = '${jobId}'`,
        );
        if (rows[0]?.[0] === 'LEASED' && rows[0]?.[1] === 'worker-1') {
          return { done: true, value: rows[0] };
        }
        return { done: false, value: rows[0] };
      }, { timeoutMs: 15000, intervalMs: 250, label: 'worker-1 lease claim' });

      // Simulate abrupt mid-job worker crash (SIGKILL)
      const crashAt = Date.now();
      await composeMust(['kill', '-s', 'SIGKILL', 'worker-1']);

      // Restore mock routers and start worker-2 to reclaim expired lease
      await resetMocks();
      await composeMust(['start', 'worker-2']);
      await waitForWorkerHealth(CFG.worker2Url, 'worker-2 health');

      // Wait until worker-2 reclaims and completes the job after lease expiry (~10s)
      const jobFinal = await pollUntil(async () => {
        const rows = await mysqlQuery(
          `SELECT status, lease_owner, attempts, provider_used FROM stt_jobs WHERE job_id = '${jobId}'`,
        );
        if (rows[0]?.[0] === 'SUCCEEDED') {
          return { done: true, value: rows[0] };
        }
        return { done: false, value: rows[0] };
      }, { timeoutMs: 35000, intervalMs: 1000, label: 'worker-2 lease reclaim & completion' });

      const recoveryMs = Date.now() - crashAt;
      const [status, leaseOwner, attempts, providerUsed] = jobFinal;
      assert.equal(status, 'SUCCEEDED');
      assert.equal(leaseOwner, 'worker-2', `Expected worker-2 to reclaim lease, got ${leaseOwner}`);
      assert.ok(Number(attempts) >= 2, `Expected attempts >= 2 after crash recovery, got ${attempts}`);

      // Verify strictly 1 logbook row and READY_REVIEW state
      const [[lbCount]] = await mysqlQuery(`SELECT COUNT(*) FROM logbooks WHERE attendance_id = '${attId}'`);
      assert.equal(Number(lbCount), 1, `Duplicate logbook detected! count=${lbCount}`);

      const lbRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${lbId}`, { token: auth.access_token });
      assert.equal(lbRes.status, 200);
      assert.equal(lbRes.body.data.status, 'READY_REVIEW');
      assert.ok(lbRes.body.data.raw_transcript);
      assert.ok(lbRes.body.data.ai_formatted_text);

      report.metrics.workerCrashRecovery = { recoveryMs, reclaimedBy: leaseOwner, attempts: Number(attempts), providerUsed };
      return `worker-1 SIGKILLed mid-lease -> worker-2 reclaimed after lease expiry in ${recoveryMs}ms (attempts=${attempts}, logbooks=1)`;
    } finally {
      await resetMocks();
      await composeMust(['start', 'worker-1', 'worker-2']);
      await waitForWorkerHealth(CFG.worker1Url, 'worker-1 restart');
      await waitForWorkerHealth(CFG.worker2Url, 'worker-2 restart');
    }
  });

  // =========================================================================
  // SUITE 6: 9Router A -> 9Router B Failover (429, timeout, 503) & Parallelism
  // =========================================================================
  async function testRouterAFailover(scenarioName, controlPayload, expectedFailStep) {
    const asst = await createTempAssistant(adminToken, `F${scenarioName.replace(/[^a-z0-9]/gi, '').slice(0, 4)}`);
    const auth = await login(CFG.caddyUrl, asst.email, asst.password);

    const ci = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
      method: 'POST',
      token: auth.access_token,
      idempotencyKey: randomId(`idem-fo-in-${scenarioName}`),
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(ci.status, 201);
    const co = await apiRequest(CFG.caddyUrl, `/api/v1/attendance/${ci.body.data.attendance_id}/check-out`, {
      method: 'POST',
      token: auth.access_token,
      idempotencyKey: randomId(`idem-fo-out-${scenarioName}`),
      body: { qr_payload: labA.qr_payload },
    });
    assert.equal(co.status, 200);
    const lbId = co.body.data.logbook_id;

    // Keep only worker-1 (PRIMARY_ROUTER=A) active so Router A is guaranteed to be tried first
    await composeMust(['stop', 'worker-2']);
    await resetMocks();
    await setMockControl(CFG.mockRouterAUrl, controlPayload);

    try {
      const { res: upRes } = await uploadMultipartAudio(
        CFG.caddyUrl,
        `/api/v1/logbooks/${lbId}/audio`,
        {
          token: auth.access_token,
          filePath: CFG.audioFixture,
          durationSeconds: 2,
          idempotencyKey: randomId(`idem-fo-aud-${scenarioName}`),
        },
      );
      assert.equal(upRes.status, 202);

      const ready = await pollUntil(async () => {
        const lbRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${lbId}`, { token: auth.access_token });
        if (lbRes.status === 200 && lbRes.body?.data?.status === 'READY_REVIEW') {
          return { done: true, value: lbRes.body.data };
        }
        return { done: false, value: lbRes.body?.data?.status };
      }, { timeoutMs: 35000, intervalMs: 1000, label: `failover ${scenarioName} READY_REVIEW` });

      const statsA = await getMockStats(CFG.mockRouterAUrl);
      const statsB = await getMockStats(CFG.mockRouterBUrl);
      assert.ok(statsA.errorsInjected >= 1, `Expected Router A fault injected, statsA=${JSON.stringify(statsA)}`);
      assert.ok(statsA.userAgents.includes(CFG.expectedUserAgent), `Expected User-Agent on Router A, got ${JSON.stringify(statsA.userAgents)}`);
      assert.ok(statsB.userAgents.includes(CFG.expectedUserAgent), `Expected User-Agent on Router B, got ${JSON.stringify(statsB.userAgents)}`);

      if (expectedFailStep === 'stt') {
        assert.ok(statsB.transcriptionsCount >= 1, `Expected Router B STT fallback request, statsB=${JSON.stringify(statsB)}`);
        assert.match(String(ready.stt_provider || ''), /router_b/i, `Expected stt_provider router_b*, got ${ready.stt_provider}`);
      } else {
        assert.ok(statsB.chatCompletionsCount >= 1, `Expected Router B formatter fallback request, statsB=${JSON.stringify(statsB)}`);
        assert.match(String(ready.formatter_provider || ''), /router_b/i, `Expected formatter_provider router_b*, got ${ready.formatter_provider}`);
      }
      return `Router A injected ${controlPayload.mode} (errors=${statsA.errorsInjected}) -> failed over to Router B (stt=${ready.stt_provider}, fmt=${ready.formatter_provider}, UA verified)`;
    } finally {
      await resetMocks();
      await composeMust(['start', 'worker-2']);
      await waitForWorkerHealth(CFG.worker2Url, 'worker-2 restart');
    }
  }

  await runTest('6.1 9Router A HTTP 429 on STT -> automatic failover to 9Router B (mock adapter)', async () => {
    return testRouterAFailover('429', { mode: 'fail_429', endpoint: 'stt' }, 'stt');
  });

  await runTest('6.2 9Router A timeout on STT -> automatic failover to 9Router B (mock adapter)', async () => {
    return testRouterAFailover('timeout', { mode: 'timeout', delayMs: 9000, endpoint: 'stt' }, 'stt');
  });

  await runTest('6.3 9Router A HTTP 503 on formatter -> automatic failover to 9Router B (mock adapter)', async () => {
    return testRouterAFailover('503', { mode: 'fail_503', endpoint: 'chat' }, 'chat');
  });

  await runTest('6.4 Worker A & Worker B job receipt, User-Agent header, and parallel STT execution (/ __stats proof)', async () => {
    await resetMocks();

    const prepAndUpload = async (tag) => {
      const asst = await createTempAssistant(adminToken, `P${tag}`);
      const auth = await login(CFG.caddyUrl, asst.email, asst.password);
      const ci = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId(`idem-par-in-${tag}`),
        body: { qr_payload: labA.qr_payload },
      });
      assert.equal(ci.status, 201, `Check-in ${tag} failed: status=${ci.status} body=${JSON.stringify(ci.body)}`);
      const co = await apiRequest(CFG.caddyUrl, `/api/v1/attendance/${ci.body.data.attendance_id}/check-out`, {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId(`idem-par-out-${tag}`),
        body: { qr_payload: labA.qr_payload },
      });
      assert.equal(co.status, 200, `Check-out ${tag} failed: status=${co.status} body=${JSON.stringify(co.body)}`);
      const lbId = co.body.data.logbook_id;
      const { res: up } = await uploadMultipartAudio(CFG.caddyUrl, `/api/v1/logbooks/${lbId}/audio`, {
        token: auth.access_token,
        filePath: CFG.audioFixture,
        durationSeconds: 2,
        idempotencyKey: randomId(`idem-par-aud-${tag}`),
      });
      assert.equal(up.status, 202, `Upload ${tag} failed: ${up.status} ${JSON.stringify(up.body)}`);
      return { token: auth.access_token, lbId };
    };

    const waitReady = (job) => pollUntil(async () => {
      const res = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${job.lbId}`, { token: job.token });
      return res.body?.data?.status === 'READY_REVIEW' ? { done: true, value: res.body.data } : { done: false };
    }, { timeoutMs: 30000, intervalMs: 500, label: `job ${job.lbId} READY_REVIEW` });

    // Part A: Deterministically verify worker-1 (PRIMARY_ROUTER=A) calls Router A with User-Agent
    await composeMust(['stop', 'worker-2']);
    try {
      const jobA = await prepAndUpload('A1');
      const resA = await waitReady(jobA);
      assert.equal(resA.stt_provider, 'router_a');
      assert.equal(resA.formatter_provider, 'router_a');
    } finally {
      await composeMust(['start', 'worker-2']);
      await waitForWorkerHealth(CFG.worker2Url, 'worker-2 restart');
    }

    // Part B: Deterministically verify worker-2 (PRIMARY_ROUTER=B) calls Router B with User-Agent
    await composeMust(['stop', 'worker-1']);
    try {
      const jobB = await prepAndUpload('B1');
      const resB = await waitReady(jobB);
      assert.equal(resB.stt_provider, 'router_b');
      assert.equal(resB.formatter_provider, 'router_b');
    } finally {
      await composeMust(['start', 'worker-1']);
      await waitForWorkerHealth(CFG.worker1Url, 'worker-1 restart');
    }

    // Part C: Run 2 concurrent uploads with BOTH workers active
    const [p1, p2] = await Promise.all([prepAndUpload('C1'), prepAndUpload('C2')]);
    const [r1, r2] = await Promise.all([waitReady(p1), waitReady(p2)]);

    const statsA = await getMockStats(CFG.mockRouterAUrl);
    const statsB = await getMockStats(CFG.mockRouterBUrl);
    report.metrics.parallelStt = {
      concurrentJob1Provider: r1.stt_provider,
      concurrentJob2Provider: r2.stt_provider,
      routerA: {
        transcriptionsCount: statsA.transcriptionsCount,
        chatCompletionsCount: statsA.chatCompletionsCount,
        userAgents: statsA.userAgents,
        lastSttModel: statsA.lastSttModel,
      },
      routerB: {
        transcriptionsCount: statsB.transcriptionsCount,
        chatCompletionsCount: statsB.chatCompletionsCount,
        userAgents: statsB.userAgents,
        lastSttModel: statsB.lastSttModel,
      },
    };

    assert.ok(statsA.transcriptionsCount > 0, `Expected Router A transcriptionsCount > 0, got ${JSON.stringify(statsA)}`);
    assert.ok(statsA.chatCompletionsCount > 0, `Expected Router A chatCompletionsCount > 0, got ${JSON.stringify(statsA)}`);
    assert.ok(statsB.transcriptionsCount > 0, `Expected Router B transcriptionsCount > 0, got ${JSON.stringify(statsB)}`);
    assert.ok(statsB.chatCompletionsCount > 0, `Expected Router B chatCompletionsCount > 0, got ${JSON.stringify(statsB)}`);
    assert.ok(statsA.userAgents.includes(CFG.expectedUserAgent), `Router A missing expected User-Agent: ${JSON.stringify(statsA.userAgents)}`);
    assert.ok(statsB.userAgents.includes(CFG.expectedUserAgent), `Router B missing expected User-Agent: ${JSON.stringify(statsB.userAgents)}`);

    return `Router A (stt=${statsA.transcriptionsCount}, chat=${statsA.chatCompletionsCount}) & Router B (stt=${statsB.transcriptionsCount}, chat=${statsB.chatCompletionsCount}) both received jobs with User-Agent '${CFG.expectedUserAgent}'`;
  });

  await runTest('6.5 ROUTER_B_MODE=disabled: Router B never called/mocked, /health reports disabled, permanent Router A failure -> MANUAL_REVIEW + manual confirm', async () => {
    await composeMust(['stop', 'worker-1', 'worker-2']);
    await resetMocks();
    await setMockControl(CFG.mockRouterAUrl, { mode: 'fail_500', endpoint: 'all' });

    const containerName = `e2e-worker-b-disabled-${Date.now()}`;
    let workerImage = '';
    const imgRes = await runCmd('docker', ['compose', '-f', 'docker-compose.local.yml', 'images', '-q', 'worker-1']);
    workerImage = imgRes.stdout.trim();
    assert.ok(workerImage, 'Could not resolve worker-1 image ID');

    try {
      const startRes = await runCmd('docker', [
        'run', '-d', '--rm',
        '--name', containerName,
        '--network', 'presensi-local_local_net',
        '-p', '127.0.0.1:3299:3199',
        '-e', 'NODE_ENV=production',
        '-e', 'WORKER_ID=worker-disabled-b-proof',
        '-e', 'PRIMARY_ROUTER=A',
        '-e', 'WORKER_HEALTH_PORT=3199',
        '-e', `HTTP_USER_AGENT=${CFG.expectedUserAgent}`,
        '-e', 'MYSQL_HOST=mysql',
        '-e', 'MYSQL_PORT=3306',
        '-e', `MYSQL_USER=${process.env.MYSQL_APP_USER || 'presensi_app'}`,
        '-e', `MYSQL_PASSWORD=${process.env.MYSQL_APP_PASSWORD || 'local_app_pass'}`,
        '-e', `MYSQL_DATABASE=${process.env.MYSQL_DATABASE || 'presensi_asisten'}`,
        '-e', 'MINIO_PRIMARY_NODE_ID=minio-1',
        '-e', 'MINIO_PRIMARY_ENDPOINT=http://minio-1:9000',
        '-e', 'MINIO_SECONDARY_NODE_ID=minio-2',
        '-e', 'MINIO_SECONDARY_ENDPOINT=http://minio-2:9000',
        '-e', `MINIO_ACCESS_KEY=${CFG.minioAppAccessKey}`,
        '-e', `MINIO_SECRET_KEY=${CFG.minioAppSecretKey}`,
        '-e', `MINIO_BUCKET=${CFG.minioBucket}`,
        '-e', 'MINIO_REGION=us-east-1',
        '-e', 'NINEROUTER_A_BASE_URL=http://mock-9router-a:4001/v1',
        '-e', 'NINEROUTER_A_API_KEY=local-mock-key-a',
        '-e', 'ROUTER_A_MODE=live',
        '-e', 'NINEROUTER_B_BASE_URL=http://mock-9router-b:4002/v1',
        '-e', 'NINEROUTER_B_API_KEY=local-mock-key-b',
        '-e', 'ROUTER_B_MODE=disabled',
        '-e', 'WORKER_POLL_INTERVAL_MS=400',
        '-e', 'WORKER_BASE_BACKOFF_SEC=1',
        '-e', 'WORKER_MAX_BACKOFF_SEC=5',
        '-e', 'LEASE_DURATION_SECONDS=15',
        '-e', 'ENABLE_REPLICATION_WORKER=false',
        workerImage,
      ]);
      assert.equal(startRes.code, 0, `Failed to start disabled-B worker: ${startRes.stderr}`);

      const workerHealth = await waitForWorkerHealth('http://127.0.0.1:3299', 'worker disabled-B health');
      assert.equal(workerHealth.routers?.B?.mode, 'disabled', `Expected B.mode=disabled, got ${JSON.stringify(workerHealth)}`);
      assert.equal(workerHealth.routers?.B?.enabled, false);
      assert.equal(workerHealth.routers?.A?.stt_model, 'gemini/gemini-2.5-flash');
      assert.equal(workerHealth.http_user_agent, CFG.expectedUserAgent);

      const asst = await createTempAssistant(adminToken, 'BDIS');
      const auth = await login(CFG.caddyUrl, asst.email, asst.password);
      const ci = await apiRequest(CFG.caddyUrl, '/api/v1/attendance/check-in', {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId('idem-bdis-in'),
        body: { qr_payload: labA.qr_payload },
      });
      assert.equal(ci.status, 201);
      const attId = ci.body.data.attendance_id;
      const co = await apiRequest(CFG.caddyUrl, `/api/v1/attendance/${attId}/check-out`, {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId('idem-bdis-out'),
        body: { qr_payload: labA.qr_payload },
      });
      assert.equal(co.status, 200);
      const lbId = co.body.data.logbook_id;

      const { res: up } = await uploadMultipartAudio(CFG.caddyUrl, `/api/v1/logbooks/${lbId}/audio`, {
        token: auth.access_token,
        filePath: CFG.audioFixture,
        durationSeconds: 2,
        idempotencyKey: randomId('idem-bdis-aud'),
      });
      assert.equal(up.status, 202);

      // Wait for Router A retries (4 attempts, 1s+2s+4s backoff) -> FAILED_FINAL & MANUAL_REVIEW
      const manualLb = await pollUntil(async () => {
        const res = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${lbId}`, { token: auth.access_token });
        if (res.status === 200 && res.body?.data?.status === 'MANUAL_REVIEW') {
          return { done: true, value: res.body.data };
        }
        return { done: false, value: res.body?.data?.status };
      }, { timeoutMs: 35000, intervalMs: 1000, label: 'MANUAL_REVIEW fallback when Router B disabled' });

      assert.equal(manualLb.source, 'MANUAL_FALLBACK');
      assert.equal(manualLb.job?.status, 'FAILED_FINAL');

      const statsA = await getMockStats(CFG.mockRouterAUrl);
      const statsB = await getMockStats(CFG.mockRouterBUrl);
      assert.ok(statsA.transcriptionsCount >= 4, `Expected >=4 Router A attempts, got ${statsA.transcriptionsCount}`);
      assert.equal(statsB.totalRequests, 0, `Router B MUST NEVER be called when disabled, got ${JSON.stringify(statsB)}`);
      assert.equal(statsB.transcriptionsCount, 0);
      assert.equal(statsB.chatCompletionsCount, 0);

      // Complete via manual-fallback + confirm
      const fbRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${lbId}/manual-fallback`, {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId('idem-bdis-fb'),
        body: { final_text: 'Logbook manual fallback saat Router A error dan Router B disabled.' },
      });
      assert.equal(fbRes.status, 200);
      assert.equal(fbRes.body.data.attendance_id, attId);
      assert.equal(fbRes.body.data.source, 'MANUAL_FALLBACK');

      const confRes = await apiRequest(CFG.caddyUrl, `/api/v1/logbooks/${lbId}/confirm`, {
        method: 'POST',
        token: auth.access_token,
        idempotencyKey: randomId('idem-bdis-conf'),
        body: { final_text: 'Logbook manual fallback terkonfirmasi.', acknowledged: true },
      });
      assert.equal(confRes.status, 200);
      assert.equal(confRes.body.data.attendance_status, 'COMPLETED');
      assert.equal(confRes.body.data.source, 'MANUAL_FALLBACK');

      report.metrics.routerBDisabledProof = {
        healthMode: workerHealth.routers.B.mode,
        routerAAttempts: statsA.transcriptionsCount,
        routerBTotalRequests: statsB.totalRequests,
        finalLogbookStatus: manualLb.status,
      };
      return `/health B.mode=disabled; Router A failed ${statsA.transcriptionsCount}x -> Router B totalRequests=0 -> MANUAL_REVIEW -> manual-fallback COMPLETED`;
    } finally {
      await runCmd('docker', ['rm', '-f', containerName]);
      await resetMocks();
      await composeMust(['start', 'worker-1', 'worker-2']);
      await waitForWorkerHealth(CFG.worker1Url, 'worker-1 restart');
      await waitForWorkerHealth(CFG.worker2Url, 'worker-2 restart');
    }
  });

  await runTest('6.6 Telegram monitor dry-run service health & 3 separate check types verification', async () => {
    const res = await apiRequest(CFG.monitorUrl, '/health');
    assert.equal(res.status, 200, `Monitor /health returned ${res.status}`);
    assert.equal(res.body.dryRun, true);
    const checkTypes = new Set((res.body.targets || []).map((t) => t.checkType));
    assert.ok(checkTypes.has('vm_reachability'), 'Missing vm_reachability probe');
    assert.ok(checkTypes.has('mysql_health'), 'Missing mysql_health probe');
    assert.ok(checkTypes.has('backend_health'), 'Missing backend_health probe');
    return `Monitor dry-run healthy with 3 separate check types (${[...checkTypes].join(', ')})`;
  });

  report.finishedAt = new Date().toISOString();
  const failed = report.tests.filter((t) => t.status === 'FAIL');
  const passed = report.tests.length - failed.length;
  console.log(`\nE2E summary: ${passed}/${report.tests.length} passed, ${failed.length} failed.`);
  await fs.writeFile(
    path.join(ROOT_DIR, 'tests/e2e/e2e-result.json'),
    JSON.stringify(report, null, 2),
  );
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
