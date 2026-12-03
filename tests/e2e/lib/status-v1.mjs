import assert from 'node:assert/strict';

export const STATUS_V1_COMPONENT_IDS = Object.freeze([
  // Host (5)
  'vm-master',
  'vm1',
  'vm2',
  'vm-router-a',
  'vm-router-b',
  // Akses (5)
  'public-ingress',
  'caddy-master',
  'caddy-vm2',
  'tunnel-master',
  'tunnel-vm2',
  // Aplikasi (6)
  'api-1',
  'api-2',
  'worker-1',
  'worker-2',
  'router-a',
  'router-b',
  // Data (7)
  'mysql-node1',
  'mysql-node2',
  'mysql-node3',
  'mysql-router-1',
  'mysql-router-2',
  'minio-1',
  'minio-2',
  // Pemantauan (3)
  'monitor-master',
  'monitor-vm1',
  'monitor-vm2',
]);

export const ALLOWED_STATUS_VALUES = new Set([
  'UP',
  'DEGRADED',
  'DOWN',
  'UNKNOWN',
  'UNMONITORED',
]);

const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

export function assertValidStatusV1Response({ status, headers, body, rawText = '' }) {
  assert.equal(status, 200, `Expected HTTP 200 from /status/v1, got ${status}`);

  const cacheControl =
    typeof headers?.get === 'function'
      ? headers.get('cache-control') || ''
      : headers?.['cache-control'] || headers?.['Cache-Control'] || '';
  assert.match(
    String(cacheControl).toLowerCase(),
    /\bno-store\b/,
    `Expected Cache-Control: no-store header, got '${cacheControl}'`,
  );

  assert.ok(body && typeof body === 'object' && !Array.isArray(body), 'Body must be a JSON object');

  const topKeys = Object.keys(body).sort();
  assert.deepEqual(
    topKeys,
    ['components', 'updatedAt'],
    `Public /status/v1 must ONLY expose top-level keys [components, updatedAt], got [${topKeys.join(', ')}]`,
  );

  assert.equal(typeof body.updatedAt, 'string', 'updatedAt must be a UTC ISO string');
  assert.match(body.updatedAt, UTC_ISO_RE, `updatedAt must be UTC ISO 8601 (Z), got '${body.updatedAt}'`);
  assert.ok(!Number.isNaN(Date.parse(body.updatedAt)), `updatedAt is not a valid date: ${body.updatedAt}`);

  assert.ok(Array.isArray(body.components), 'components must be an array');
  assert.equal(
    body.components.length,
    STATUS_V1_COMPONENT_IDS.length,
    `Expected exactly ${STATUS_V1_COMPONENT_IDS.length} components, got ${body.components.length}`,
  );

  const seen = new Set();
  const byId = new Map();

  for (const item of body.components) {
    assert.ok(item && typeof item === 'object' && !Array.isArray(item), 'Component entry must be an object');
    const keys = Object.keys(item).sort();
    assert.deepEqual(
      keys,
      ['checkedAt', 'id', 'status'],
      `Component '${item.id}' must ONLY expose [checkedAt, id, status], got [${keys.join(', ')}]`,
    );

    assert.equal(typeof item.id, 'string', 'component.id must be string');
    assert.ok(!seen.has(item.id), `Duplicate component id '${item.id}'`);
    seen.add(item.id);
    byId.set(item.id, item);

    assert.ok(
      ALLOWED_STATUS_VALUES.has(item.status),
      `Invalid status '${item.status}' for component '${item.id}'`,
    );

    if (item.checkedAt !== null) {
      assert.equal(typeof item.checkedAt, 'string', `checkedAt for '${item.id}' must be string or null`);
      assert.match(
        item.checkedAt,
        UTC_ISO_RE,
        `checkedAt for '${item.id}' must be UTC ISO 8601 (Z), got '${item.checkedAt}'`,
      );
      assert.ok(!Number.isNaN(Date.parse(item.checkedAt)), `Invalid checkedAt date for '${item.id}'`);
    }
  }

  for (const expectedId of STATUS_V1_COMPONENT_IDS) {
    assert.ok(seen.has(expectedId), `Missing required stable component id '${expectedId}'`);
  }

  for (const unmonitoredHost of ['vm-router-a', 'vm-router-b']) {
    const comp = byId.get(unmonitoredHost);
    assert.equal(
      comp.status,
      'UNMONITORED',
      `Host '${unmonitoredHost}' must always be UNMONITORED, got '${comp.status}'`,
    );
    assert.equal(
      comp.checkedAt,
      null,
      `Host '${unmonitoredHost}' must have checkedAt=null, got '${comp.checkedAt}'`,
    );
  }

  const serialized = rawText || JSON.stringify(body);
  assert.doesNotMatch(serialized, /https?:\/\//i, 'Public /status/v1 must NOT expose probe URLs');
  assert.doesNotMatch(serialized, /bearer\s+/i, 'Public /status/v1 must NOT expose credentials');
  assert.doesNotMatch(serialized, /error|stack|exception|ECONNREFUSED|ETIMEDOUT/i, 'Public /status/v1 must NOT expose raw errors');
  assert.doesNotMatch(serialized, /\b100\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, 'Public /status/v1 must NOT expose private IPs');

  return byId;
}

/**
 * Parses new Section 4 Telegram alert/recovery format:
 * - Title: 🔴 GANGGUAN or 🟢 PULIH
 * - Target name, WITA timestamp, impact, link https://staging.farming403.my.id/#arsitektur
 * - Matching Incident ID across alert & recovery
 * - Recovery includes duration
 */
export function parseTelegramIncidentNotification(text) {
  const s = String(text || '');
  const kind = s.includes('🔴 GANGGUAN')
    ? 'ALERT'
    : s.includes('🟢 PULIH')
      ? 'RECOVERY'
      : 'OTHER';

  const incidentMatch =
    s.match(/(?:ID\s*Insiden|Incident\s*ID|Insiden)\s*[:#-]?\s*([A-Za-z0-9._-]{4,64})/i) ||
    s.match(/\b(INC-[A-Za-z0-9_-]{4,64})\b/i);

  const hasWita = /\bWITA\b/i.test(s);
  const hasArchLink = s.includes('https://staging.farming403.my.id/#arsitektur');
  const hasImpact = /(?:Dampak|Impact)\s*:/i.test(s);
  const hasDuration = /(?:Durasi|Duration)\s*:/i.test(s) || /\b\d+\s*(?:detik|menit|jam|s|m)\b/i.test(s);

  return {
    kind,
    incidentId: incidentMatch ? incidentMatch[1] : null,
    hasWita,
    hasArchLink,
    hasImpact,
    hasDuration,
    text: s,
  };
}
