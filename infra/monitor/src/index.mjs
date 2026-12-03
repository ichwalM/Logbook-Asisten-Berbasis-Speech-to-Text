import {
  DEFAULT_USER_AGENT,
  FullTopologyMonitor,
  createMonitorHttpServer,
  createTelegramNotifier,
} from './monitor.mjs';
import { DEFAULT_STATUS_PAGE_URL } from './telegram.mjs';

function parseBool(val, defaultVal = false) {
  if (val === undefined || val === null || val === '') return defaultVal;
  return String(val).trim().toLowerCase() === 'true';
}

function parseJsonEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${name}: ${err.message}`);
  }
}

function parseStatusList(raw, fallback = [200]) {
  if (!raw || !String(raw).trim()) return fallback;
  const list = String(raw)
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 100 && n <= 599);
  return list.length > 0 ? list : fallback;
}

/**
 * Optionally append validated HTTPS probes for 9Router A / B.
 * Per ADR-006 & worker-s3-contract v1.2, monitors ONLY probe validated HTTPS
 * health URLs. If ROUTER_A_PROBE_URL / ROUTER_B_PROBE_URL is empty, the monitor
 * does NOT fabricate UP and instead reports UNKNOWN (checkedAt: null).
 */
function buildValidatedRouterProbes(userAgent) {
  const probes = [];
  for (const key of ['A', 'B']) {
    const explicitUrl = (process.env[`ROUTER_${key}_PROBE_URL`] || '').trim();
    const baseUrl = (process.env[`NINEROUTER_${key}_BASE_URL`] || '').trim();
    const probePath = (process.env[`ROUTER_${key}_PROBE_PATH`] || '').trim();
    const url = explicitUrl || (baseUrl && probePath ? `${baseUrl.replace(/\/+$/, '')}${probePath}` : '');
    if (!url) continue;
    const apiKey = (process.env[`NINEROUTER_${key}_API_KEY`] || '').trim();
    const useAuth = parseBool(process.env[`ROUTER_${key}_PROBE_AUTH`], Boolean(apiKey));
    const headers = { accept: 'application/json' };
    if (useAuth && apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    probes.push({
      id: key === 'A' ? 'router-a' : 'router-b',
      kind: 'http',
      url,
      expectedStatuses: parseStatusList(process.env[`ROUTER_${key}_PROBE_EXPECTED_STATUS`], [200]),
      headers,
      userAgent,
    });
  }
  return probes;
}

const nodeId = process.env.MONITOR_NODE_ID || 'monitor-master';
const sourceName = process.env.MONITOR_SOURCE_NAME || 'VM_MASTER';
const localHostId = process.env.MONITOR_LOCAL_HOST_ID === '' ? null : process.env.MONITOR_LOCAL_HOST_ID || null;
const publicStatusEnabled = parseBool(process.env.MONITOR_PUBLIC_STATUS_ENABLED, nodeId !== 'monitor-vm2');
const telegramEnabled = parseBool(process.env.MONITOR_TELEGRAM_ENABLED, nodeId !== 'monitor-vm2');
const dryRun = parseBool(process.env.MONITOR_DRY_RUN, true);
const intervalSec = Math.max(3, Number(process.env.MONITOR_INTERVAL_SEC || 15));
const failureThreshold = Math.max(1, Number(process.env.MONITOR_FAILURE_THRESHOLD || 3));
const timeoutMs = Math.min(5000, Math.max(500, Number(process.env.MONITOR_TIMEOUT_MS || 5000)));
const statusMaxAgeSec = Math.max(10, Number(process.env.MONITOR_STATUS_MAX_AGE_SEC || 45));
const peerFreshMaxAgeSec = Math.max(10, Number(process.env.MONITOR_PEER_FRESH_MAX_AGE_SEC || 45));
const port = Number(process.env.MONITOR_PORT || 3200);
const stateFilePath = process.env.MONITOR_STATE_FILE || '/data/monitor-state.json';
const internalToken = process.env.MONITOR_INTERNAL_TOKEN || '';
const statusPageUrl = process.env.MONITOR_STATUS_PAGE_URL || DEFAULT_STATUS_PAGE_URL;
const userAgent = process.env.HTTP_USER_AGENT || DEFAULT_USER_AGENT;

const localProbes = parseJsonEnv('MONITOR_LOCAL_PROBES_JSON', []);
const routerProbes = buildValidatedRouterProbes(userAgent);
for (const rp of routerProbes) {
  if (!localProbes.some((p) => p.id === rp.id)) {
    localProbes.push(rp);
  }
}

const publicIngressUrl = (process.env.PUBLIC_INGRESS_HEALTH_URL || '').trim();
if (publicIngressUrl && !localProbes.some((p) => p.id === 'public-ingress')) {
  localProbes.push({
    id: 'public-ingress',
    kind: 'http',
    url: publicIngressUrl,
    expectedStatus: 200,
    userAgent,
  });
}

const hostSshProbes = parseJsonEnv('MONITOR_HOST_SSH_PROBES_JSON', {});
const peers = parseJsonEnv('MONITOR_PEERS_JSON', []);
const ownershipOverride = parseJsonEnv('MONITOR_OWNED_COMPONENTS_JSON', null);

const notifier = createTelegramNotifier({
  botToken: telegramEnabled ? process.env.TELEGRAM_BOT_TOKEN || '' : '',
  chatId: telegramEnabled ? process.env.TELEGRAM_CHAT_ID || '' : '',
  enabled: telegramEnabled,
  dryRun,
});

const engine = new FullTopologyMonitor({
  nodeId,
  sourceName,
  localHostId,
  publicStatusEnabled,
  telegramEnabled,
  ownershipOverride,
  localProbes,
  hostSshProbes,
  peers,
  internalToken,
  failureThreshold,
  timeoutMs,
  statusMaxAgeSec,
  peerFreshMaxAgeSec,
  statusPageUrl,
  stateFilePath,
  notifier,
});

const server = createMonitorHttpServer(engine, {
  internalToken,
  enforcePrivateNetwork: parseBool(process.env.MONITOR_ENFORCE_PRIVATE_NET, true),
});

let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    await engine.runOnce();
  } catch (err) {
    console.error('[monitor] tick error:', err?.message || err);
  } finally {
    running = false;
  }
}

server.listen(port, '0.0.0.0', () => {
  console.log(
    `[monitor] started nodeId=${nodeId} source=${sourceName} localProbes=${localProbes.length} peers=${peers.length} publicStatus=${publicStatusEnabled} telegram=${telegramEnabled} dryRun=${dryRun} interval=${intervalSec}s threshold=${failureThreshold} timeout=${timeoutMs}ms port=${port}`,
  );
  tick();
});

const timer = setInterval(tick, intervalSec * 1000);

function shutdown(signal) {
  console.log(`[monitor] received ${signal}, shutting down...`);
  clearInterval(timer);
  engine.stop();
  engine.persistState();
  server.close(() => process.exit(0));
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
