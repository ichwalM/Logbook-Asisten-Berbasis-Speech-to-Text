import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  MANAGED_VM_IDS,
  PUBLIC_COMPONENT_IDS,
  UNMONITORED_COMPONENT_IDS,
  VM_CHILDREN,
  VM_MONITOR_ID,
  buildVmGroupedImpact,
  getComponentImpactNote,
  getComponentName,
  isOwnedByNode,
  isPrivateOrTailscaleAddress,
} from './topology.mjs';
import { MonitorStateStore } from './state-store.mjs';
import {
  AsyncTelegramDispatcher,
  DEFAULT_STATUS_PAGE_URL,
  createTelegramNotifier,
  formatDurationId,
  formatOutageMessage,
  formatRecoveryMessage,
  formatWitaTimestamp,
  generateIncidentId,
} from './telegram.mjs';

export const DEFAULT_USER_AGENT = 'PresensiMonitor/2.0 (+https://staging.farming403.my.id)';
export const MAX_PROBE_TIMEOUT_MS = 5000;

/**
 * Clamp probe timeout so no single probe ever exceeds the 5s ADR-006 budget.
 */
export function clampProbeTimeout(timeoutMs, fallback = MAX_PROBE_TIMEOUT_MS) {
  const n = Number(timeoutMs);
  if (!Number.isFinite(n) || n <= 0) return Math.min(MAX_PROBE_TIMEOUT_MS, Math.max(200, fallback));
  return Math.min(MAX_PROBE_TIMEOUT_MS, Math.max(200, Math.round(n)));
}

/**
 * Probe TCP connectivity (used for VM SSH, MySQL SQL port 3307, MySQL Router RW port 6446).
 */
export function checkTcp({ host, port, timeoutMs = MAX_PROBE_TIMEOUT_MS }) {
  const effectiveTimeout = clampProbeTimeout(timeoutMs);
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let settled = false;

    const done = (ok, error = null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, latencyMs: Date.now() - started, error });
    };

    socket.setTimeout(effectiveTimeout);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false, `TCP timeout after ${effectiveTimeout}ms`));
    socket.once('error', (err) => done(false, `TCP error: ${err.code || err.message}`));
    socket.connect(Number(port), host);
  });
}

/**
 * Low-level IPv4-forced HTTP/HTTPS GET helper using node:http / node:https.
 * Guards against Docker bridge containers hanging on unreachable IPv6 AAAA records
 * (e.g. Cloudflare / 9Router endpoints).
 */
function httpGetIpv4({ url, timeoutMs, headers = {} }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const isIpv6Literal = parsed.hostname.startsWith('[') || net.isIPv6(parsed.hostname);

    const req = lib.request(
      {
        hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        ...(isIpv6Literal ? {} : { family: 4 }),
        timeout: timeoutMs,
        headers,
      },
      (res) => {
        res.resume(); // drain response body without buffering
        resolve({ status: res.statusCode || 0 });
      },
    );

    req.on('timeout', () => {
      const err = new Error(`HTTP timeout after ${timeoutMs}ms`);
      err.name = 'AbortError';
      req.destroy(err);
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Probe HTTP/HTTPS health endpoint with bounded timeout, IPv4-first transport,
 * and explicit application User-Agent.
 */
export async function checkHttp({
  url,
  timeoutMs = MAX_PROBE_TIMEOUT_MS,
  expectedStatus = 200,
  expectedStatuses = null,
  headers = {},
  userAgent = DEFAULT_USER_AGENT,
  fetchImpl = null,
}) {
  const effectiveTimeout = clampProbeTimeout(timeoutMs);
  const started = Date.now();
  const allowed =
    Array.isArray(expectedStatuses) && expectedStatuses.length > 0
      ? expectedStatuses.map(Number)
      : [Number(expectedStatus) || 200];

  const reqHeaders = {
    'user-agent': userAgent,
    ...headers,
  };

  if (fetchImpl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'manual',
        headers: reqHeaders,
      });
      const ok = allowed.includes(res.status);
      if (res.body && typeof res.body.cancel === 'function') {
        res.body.cancel().catch(() => {});
      }
      return {
        ok,
        statusCode: res.status,
        latencyMs: Date.now() - started,
        error: ok ? null : `HTTP ${res.status}`,
      };
    } catch (err) {
      const msg =
        err?.name === 'AbortError'
          ? `HTTP timeout after ${effectiveTimeout}ms`
          : `HTTP error: ${err?.message || String(err)}`;
      return { ok: false, statusCode: null, latencyMs: Date.now() - started, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    const res = await httpGetIpv4({ url, timeoutMs: effectiveTimeout, headers: reqHeaders });
    const ok = allowed.includes(res.status);
    return {
      ok,
      statusCode: res.status,
      latencyMs: Date.now() - started,
      error: ok ? null : `HTTP ${res.status}`,
    };
  } catch (err) {
    const msg =
      err?.name === 'AbortError'
        ? `HTTP timeout after ${effectiveTimeout}ms`
        : `HTTP error: ${err?.message || String(err)}`;
    return { ok: false, statusCode: null, latencyMs: Date.now() - started, error: msg };
  }
}

/**
 * Pull a peer monitor's internal local snapshot over Tailscale using X-Monitor-Token.
 */
export async function fetchPeerSnapshot({
  url,
  token = '',
  timeoutMs = MAX_PROBE_TIMEOUT_MS,
  userAgent = DEFAULT_USER_AGENT,
  fetchImpl = fetch,
}) {
  const effectiveTimeout = clampProbeTimeout(timeoutMs);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  const normalizedUrl = url.endsWith('/internal/v1/local-snapshot')
    ? url
    : `${url.replace(/\/+$/, '')}/internal/v1/local-snapshot`;

  try {
    const headers = { 'user-agent': userAgent };
    if (token) headers['x-monitor-token'] = token;

    const res = await fetchImpl(normalizedUrl, {
      method: 'GET',
      signal: controller.signal,
      headers,
    });
    if (!res.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        snapshot: null,
        error: `Peer HTTP ${res.status}`,
      };
    }
    const data = await res.json();
    if (!data || typeof data !== 'object' || typeof data.generatedAt !== 'string' || !data.components) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        snapshot: null,
        error: 'Invalid peer snapshot payload',
      };
    }
    return {
      ok: true,
      latencyMs: Date.now() - started,
      snapshot: data,
      error: null,
    };
  } catch (err) {
    const msg =
      err?.name === 'AbortError'
        ? `Peer timeout after ${effectiveTimeout}ms`
        : `Peer error: ${err?.message || String(err)}`;
    return { ok: false, latencyMs: Date.now() - started, snapshot: null, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function timingSafeTokenMatch(provided, expected) {
  if (!expected || typeof expected !== 'string') return false;
  if (!provided || typeof provided !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function createInitialComponentState(id, persisted = null) {
  if (UNMONITORED_COMPONENT_IDS.has(id)) {
    return {
      id,
      status: 'UNMONITORED',
      checkedAt: null,
      consecutiveFailures: 0,
      incidentId: null,
      incidentStartedAtMs: null,
      alertQueued: false,
      alertSent: false,
      impactSummary: null,
    };
  }
  const p = persisted && typeof persisted === 'object' ? persisted : {};
  const validStatuses = new Set(['UP', 'DEGRADED', 'DOWN', 'UNKNOWN', 'UNMONITORED']);
  return {
    id,
    status: validStatuses.has(p.status) ? p.status : 'UNKNOWN',
    checkedAt: typeof p.checkedAt === 'string' ? p.checkedAt : null,
    consecutiveFailures: Number.isFinite(Number(p.consecutiveFailures)) ? Math.max(0, Number(p.consecutiveFailures)) : 0,
    incidentId: typeof p.incidentId === 'string' ? p.incidentId : null,
    incidentStartedAtMs:
      typeof p.incidentStartedAtMs === 'number' && Number.isFinite(p.incidentStartedAtMs) && p.incidentStartedAtMs > 0
        ? p.incidentStartedAtMs
        : null,
    alertQueued: Boolean(p.alertQueued),
    alertSent: Boolean(p.alertSent),
    impactSummary: typeof p.impactSummary === 'string' ? p.impactSummary : null,
  };
}

/**
 * Full-Topology Monitor Engine implementing ADR-006:
 *  - Exact 26 stable public component IDs in canonical order
 *  - Local Docker probes + remote SSH probes + Tailscale peer snapshot exchange
 *  - 1st fail -> DEGRADED, 3 consecutive fails -> DOWN, next success -> UP
 *  - VM SSH + peer freshness correlation & grouped VM incident suppression
 *  - Strict GET /status/v1 allowlist + 503 when empty or stale (>45s)
 *  - Persistent /data/monitor-state.json across restarts
 *  - Single-owner Telegram alerting + async non-blocking outbox dispatcher
 */
export class FullTopologyMonitor {
  constructor({
    nodeId = 'monitor-master',
    sourceName = 'VM_MASTER',
    localHostId = 'vm-master',
    publicStatusEnabled = true,
    telegramEnabled = true,
    ownershipOverride = null,
    localProbes = [],
    hostSshProbes = {},
    peers = [],
    internalToken = '',
    failureThreshold = 3,
    timeoutMs = MAX_PROBE_TIMEOUT_MS,
    statusMaxAgeSec = 45,
    peerFreshMaxAgeSec = 45,
    statusPageUrl = DEFAULT_STATUS_PAGE_URL,
    stateFilePath = null,
    notifier = null,
    probes = null,
    nowFn = () => new Date(),
    incidentIdFn = (date) => generateIncidentId(date),
    retryBackoffMs = 5000,
    logger = console,
  } = {}) {
    this.nodeId = nodeId;
    this.sourceName = sourceName;
    this.localHostId = localHostId;
    this.publicStatusEnabled = Boolean(publicStatusEnabled);
    this.telegramEnabled = Boolean(telegramEnabled) && nodeId !== 'monitor-vm2';
    this.ownershipOverride = ownershipOverride;
    this.localProbes = Array.isArray(localProbes) ? localProbes : [];
    this.hostSshProbes = hostSshProbes && typeof hostSshProbes === 'object' ? hostSshProbes : {};
    this.peers = Array.isArray(peers) ? peers : [];
    this.internalToken = internalToken || '';
    this.failureThreshold = Math.max(1, Number(failureThreshold) || 3);
    this.timeoutMs = clampProbeTimeout(timeoutMs);
    this.statusMaxAgeSec = Math.max(5, Number(statusMaxAgeSec) || 45);
    this.peerFreshMaxAgeSec = Math.max(5, Number(peerFreshMaxAgeSec) || 45);
    this.statusPageUrl = statusPageUrl || DEFAULT_STATUS_PAGE_URL;
    this.nowFn = nowFn;
    this.incidentIdFn = incidentIdFn;
    this.logger = logger;

    this.probes = {
      tcp: probes?.tcp || checkTcp,
      http: probes?.http || checkHttp,
      fetchPeer: probes?.fetchPeer || fetchPeerSnapshot,
    };

    this.stateStore = new MonitorStateStore({ filePath: stateFilePath, logger });
    const persisted = this.stateStore.load();

    this.states = new Map();
    for (const id of PUBLIC_COMPONENT_IDS) {
      this.states.set(id, createInitialComponentState(id, persisted.components?.[id]));
    }

    // Never trust stale updatedAt from before container restart for public /status/v1 freshness:
    // require a real completed probe cycle before returning 200 on /status/v1.
    this.lastSnapshotAtMs = null;
    this.lastSnapshotUpdatedAt = null;
    this.lastLocalSnapshot = null;

    this.notifier =
      notifier ||
      createTelegramNotifier({
        enabled: this.telegramEnabled,
        dryRun: true,
        logger,
      });

    this.dispatcher = new AsyncTelegramDispatcher({
      notifier: this.notifier,
      initialOutbox: persisted.outbox.filter((item) => this._ownsAlertsFor(item.componentId)),
      retryBackoffMs,
      logger,
      onPersist: () => this.persistState(),
      onDelivered: (item) => {
        const st = this.states.get(item.componentId);
        if (!st) return;
        if (item.type === 'alert' && st.incidentId === item.incidentId) {
          st.alertSent = true;
          st.alertQueued = false;
        }
      },
    });

    // Resume draining any persisted outbox messages from before a restart.
    if (this.telegramEnabled && this.dispatcher.getOutbox().length > 0) {
      this.dispatcher.scheduleDrain();
    }
  }

  persistState() {
    const components = {};
    for (const [id, st] of this.states.entries()) {
      components[id] = {
        status: st.status,
        checkedAt: st.checkedAt,
        consecutiveFailures: st.consecutiveFailures,
        incidentId: st.incidentId,
        incidentStartedAtMs: st.incidentStartedAtMs,
        alertQueued: st.alertQueued,
        alertSent: st.alertSent,
        impactSummary: st.impactSummary,
      };
    }
    try {
      this.stateStore.save({
        updatedAt: this.lastSnapshotUpdatedAt || this.nowFn().toISOString(),
        components,
        outbox: this.dispatcher ? this.dispatcher.getOutbox() : [],
      });
    } catch (err) {
      this.logger.error(`[monitor][state] Failed to persist state: ${err.message}`);
    }
  }

  async _runProbe(probe) {
    const timeoutMs = clampProbeTimeout(probe.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    if (probe.kind === 'tcp') {
      return this.probes.tcp({
        host: probe.host,
        port: probe.port,
        timeoutMs,
      });
    }
    return this.probes.http({
      url: probe.url,
      timeoutMs,
      expectedStatus: probe.expectedStatus ?? 200,
      expectedStatuses: probe.expectedStatuses ?? null,
      headers: probe.headers || {},
      userAgent: probe.userAgent || DEFAULT_USER_AGENT,
    });
  }

  _ownsAlertsFor(componentId) {
    if (!this.telegramEnabled) return false;
    return isOwnedByNode(componentId, this.nodeId, this.ownershipOverride);
  }

  _enqueueOutage(componentId, state, now, impactSummary) {
    if (!this._ownsAlertsFor(componentId)) return;
    if (state.alertSent || state.alertQueued) return;

    const incidentId = state.incidentId || this.incidentIdFn(now);
    const startedAtMs =
      typeof state.incidentStartedAtMs === 'number' && state.incidentStartedAtMs > 0
        ? state.incidentStartedAtMs
        : now.getTime();
    const finalImpact = impactSummary || getComponentImpactNote(componentId);

    state.incidentId = incidentId;
    state.incidentStartedAtMs = startedAtMs;
    state.impactSummary = finalImpact;
    state.alertQueued = true;

    const text = formatOutageMessage({
      targetName: getComponentName(componentId),
      timestampWita: formatWitaTimestamp(now),
      incidentId,
      impactSummary: finalImpact,
      statusUrl: this.statusPageUrl,
    });

    this.dispatcher.enqueue({
      type: 'alert',
      componentId,
      incidentId,
      text,
      createdAt: now.toISOString(),
    });
  }

  _enqueueRecovery(componentId, state, now) {
    const hadIncident = Boolean(state.alertSent || state.alertQueued || state.incidentId);
    if (!hadIncident) return;

    const incidentId = state.incidentId;
    const startedAtMs = state.incidentStartedAtMs;
    const impactSummary = state.impactSummary || getComponentImpactNote(componentId);

    // Clear active incident fields immediately; the recovery message itself is
    // durably stored in the persistent outbox until delivered.
    state.incidentId = null;
    state.incidentStartedAtMs = null;
    state.alertSent = false;
    state.alertQueued = false;
    state.impactSummary = null;

    if (!this._ownsAlertsFor(componentId) || !incidentId) return;

    const durationSec = startedAtMs ? Math.max(0, Math.round((now.getTime() - startedAtMs) / 1000)) : 0;
    const text = formatRecoveryMessage({
      targetName: getComponentName(componentId),
      timestampWita: formatWitaTimestamp(now),
      incidentId,
      durationText: formatDurationId(durationSec),
      impactSummary,
      statusUrl: this.statusPageUrl,
    });

    this.dispatcher.enqueue({
      type: 'recovery',
      componentId,
      incidentId,
      text,
      createdAt: now.toISOString(),
    });
  }

  _applyProbeResult(componentId, ok, checkedAtIso, now, { impactSummary = null } = {}) {
    const state = this.states.get(componentId);
    if (!state || UNMONITORED_COMPONENT_IDS.has(componentId)) return;

    state.checkedAt = checkedAtIso;
    if (ok) {
      state.consecutiveFailures = 0;
      state.status = 'UP';
      this._enqueueRecovery(componentId, state, now);
      return;
    }

    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= this.failureThreshold) {
      state.status = 'DOWN';
      this._enqueueOutage(componentId, state, now, impactSummary);
    } else {
      state.status = 'DEGRADED';
    }
  }

  _isPeerSnapshotFresh(snapshot, nowMs) {
    if (!snapshot || typeof snapshot.generatedAt !== 'string') return false;
    const genMs = Date.parse(snapshot.generatedAt);
    if (!Number.isFinite(genMs)) return false;
    const ageMs = nowMs - genMs;
    return ageMs <= this.peerFreshMaxAgeSec * 1000 && ageMs >= -60_000;
  }

  async runOnce() {
    const localProbeTasks = this.localProbes.map(async (probe) => ({
      id: probe.id,
      result: await this._runProbe(probe),
    }));

    const sshEntries = Object.entries(this.hostSshProbes);
    const sshProbeTasks = sshEntries.map(async ([hostId, cfg]) => ({
      hostId,
      result: await this.probes.tcp({
        host: cfg.host,
        port: cfg.port ?? 22,
        timeoutMs: clampProbeTimeout(cfg.timeoutMs ?? this.timeoutMs, this.timeoutMs),
      }),
    }));

    const peerTasks = this.publicStatusEnabled
      ? this.peers.map(async (peer) => ({
          peer,
          result: await this.probes.fetchPeer({
            url: peer.url,
            token: peer.token ?? this.internalToken,
            timeoutMs: clampProbeTimeout(peer.timeoutMs ?? this.timeoutMs, this.timeoutMs),
          }),
        }))
      : [];

    const [localResultsArr, sshResultsArr, peerResultsArr] = await Promise.all([
      Promise.all(localProbeTasks),
      Promise.all(sshProbeTasks),
      Promise.all(peerTasks),
    ]);

    const now = this.nowFn();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const localResults = {};
    for (const { id, result } of localResultsArr) {
      localResults[id] = { ok: Boolean(result.ok), checkedAt: nowIso };
    }

    const sshResults = {};
    for (const { hostId, result } of sshResultsArr) {
      sshResults[hostId] = { ok: Boolean(result.ok), checkedAt: nowIso };
    }

    // Update internal local snapshot exposed at GET /internal/v1/local-snapshot
    this.lastLocalSnapshot = {
      nodeId: this.nodeId,
      hostId: this.localHostId,
      generatedAt: nowIso,
      components: localResults,
      hostSsh: sshResults,
    };

    // Enforce UNMONITORED components always
    for (const id of UNMONITORED_COMPONENT_IDS) {
      const st = this.states.get(id);
      st.status = 'UNMONITORED';
      st.checkedAt = null;
      st.consecutiveFailures = 0;
    }

    // Local-probe-only node (monitor-vm2): update local states for /health diagnostics, no Telegram
    if (!this.publicStatusEnabled) {
      if (this.localHostId && this.states.has(this.localHostId)) {
        const hostState = this.states.get(this.localHostId);
        hostState.status = 'UP';
        hostState.checkedAt = nowIso;
      }
      if (this.states.has(this.nodeId)) {
        const selfMon = this.states.get(this.nodeId);
        selfMon.status = 'UP';
        selfMon.checkedAt = nowIso;
      }
      for (const [id, res] of Object.entries(localResults)) {
        const st = this.states.get(id);
        if (!st) continue;
        st.checkedAt = res.checkedAt;
        if (res.ok) {
          st.consecutiveFailures = 0;
          st.status = 'UP';
        } else {
          st.consecutiveFailures += 1;
          st.status = st.consecutiveFailures >= this.failureThreshold ? 'DOWN' : 'DEGRADED';
        }
      }
      this.lastSnapshotAtMs = nowMs;
      this.lastSnapshotUpdatedAt = nowIso;
      this.persistState();
      return this.getPublicStatusSnapshot(now);
    }

    // Index fresh peer snapshots by hostId
    const peerByHost = new Map();
    for (const { peer, result } of peerResultsArr) {
      const fresh = Boolean(result.ok && this._isPeerSnapshotFresh(result.snapshot, nowMs));
      peerByHost.set(peer.hostId, {
        peer,
        fresh,
        snapshot: fresh ? result.snapshot : null,
      });
    }

    // Evaluate each managed VM (vm-master, vm1, vm2) and its child services
    for (const vmId of MANAGED_VM_IDS) {
      const vmState = this.states.get(vmId);
      const vmMonId = VM_MONITOR_ID[vmId];
      const otherChildren = VM_CHILDREN[vmId].filter((id) => id !== vmMonId);

      // 1. Self VM (this monitor is running on this host)
      if (vmId === this.localHostId) {
        const selfMonState = this.states.get(vmMonId);
        selfMonState.status = 'UP';
        selfMonState.checkedAt = nowIso;
        selfMonState.consecutiveFailures = 0;

        // Check if any fresh peer observed SSH failing to our own host
        let peerSawSshDown = false;
        for (const info of peerByHost.values()) {
          if (info.fresh && info.snapshot?.hostSsh?.[vmId]?.ok === false) {
            peerSawSshDown = true;
            break;
          }
        }
        vmState.checkedAt = nowIso;
        vmState.consecutiveFailures = 0;
        vmState.status = peerSawSshDown ? 'DEGRADED' : 'UP';
        this._enqueueRecovery(vmId, vmState, now);

        for (const childId of otherChildren) {
          const probe = localResults[childId];
          if (probe) {
            this._applyProbeResult(childId, probe.ok, probe.checkedAt, now);
          } else {
            const st = this.states.get(childId);
            st.status = 'UNKNOWN';
          }
        }
        continue;
      }

      // 2. Remote VM monitored via SSH + Peer local snapshot
      const peerInfo = peerByHost.get(vmId);
      const sshProbe = sshResults[vmId];

      if (peerInfo) {
        const sshOk = sshProbe ? Boolean(sshProbe.ok) : true;
        const peerFresh = peerInfo.fresh;
        const peerSnap = peerInfo.snapshot;

        if (sshOk && peerFresh) {
          // Healthy VM + fresh peer snapshot
          const vmWasDownOrDegraded = vmState.status === 'DOWN' || vmState.consecutiveFailures > 0;
          this._applyProbeResult(vmId, true, nowIso, now);
          this._applyProbeResult(vmMonId, true, peerSnap.generatedAt || nowIso, now);

          for (const childId of otherChildren) {
            const childProbe = peerSnap.components?.[childId];
            const childState = this.states.get(childId);
            if (childProbe && typeof childProbe.ok === 'boolean') {
              const checkedAt = typeof childProbe.checkedAt === 'string' ? childProbe.checkedAt : peerSnap.generatedAt || nowIso;
              // Booting grace on the exact recovery tick of a previously-DOWN VM
              if (vmWasDownOrDegraded && !childProbe.ok && !childState.alertSent && !childState.alertQueued) {
                childState.status = 'DEGRADED';
                childState.checkedAt = checkedAt;
                childState.consecutiveFailures = 0;
              } else {
                this._applyProbeResult(childId, childProbe.ok, checkedAt, now);
              }
            } else {
              childState.status = 'UNKNOWN';
            }
          }
        } else if (!sshOk && peerFresh) {
          // ADR-006: SSH fails while local probes are still fresh => VM DEGRADED (Terganggu), NOT DOWN
          vmState.checkedAt = nowIso;
          vmState.consecutiveFailures = 0;
          vmState.status = 'DEGRADED';
          this._enqueueRecovery(vmId, vmState, now);

          this._applyProbeResult(vmMonId, true, peerSnap.generatedAt || nowIso, now);

          for (const childId of otherChildren) {
            const childProbe = peerSnap.components?.[childId];
            if (childProbe && typeof childProbe.ok === 'boolean') {
              const checkedAt = typeof childProbe.checkedAt === 'string' ? childProbe.checkedAt : peerSnap.generatedAt || nowIso;
              this._applyProbeResult(childId, childProbe.ok, checkedAt, now);
            } else {
              this.states.get(childId).status = 'UNKNOWN';
            }
          }
        } else if (sshOk && !peerFresh) {
          // Host SSH reachable, but peer monitor stopped/stale => lost monitoring signal for child services
          this._applyProbeResult(vmId, true, nowIso, now);
          this._applyProbeResult(vmMonId, false, nowIso, now);

          for (const childId of otherChildren) {
            const childState = this.states.get(childId);
            childState.status = 'UNKNOWN';
            if (!childState.alertSent && !childState.alertQueued) {
              childState.consecutiveFailures = 0;
            }
          }
        } else {
          // BOTH SSH and peer local probes failed!
          vmState.checkedAt = nowIso;
          vmState.consecutiveFailures += 1;

          if (vmState.consecutiveFailures >= this.failureThreshold) {
            // Confirmed VM DOWN (3 consecutive cycles): 1 grouped VM incident, suppress child alerts!
            vmState.status = 'DOWN';
            this._enqueueOutage(vmId, vmState, now, buildVmGroupedImpact(vmId));

            for (const childId of VM_CHILDREN[vmId]) {
              const childState = this.states.get(childId);
              childState.status = 'DOWN';
              childState.checkedAt = nowIso;
              if (!childState.alertSent && !childState.alertQueued) {
                childState.consecutiveFailures = 0;
              }
            }
          } else {
            // Cycles 1..N-1: VM is DEGRADED, peer monitor DEGRADED (suppressed until VM confirms), children UNKNOWN
            vmState.status = 'DEGRADED';
            const monState = this.states.get(vmMonId);
            monState.status = 'DEGRADED';
            monState.checkedAt = nowIso;
            if (!monState.alertSent && !monState.alertQueued) {
              monState.consecutiveFailures = 0;
            }
            for (const childId of otherChildren) {
              const childState = this.states.get(childId);
              childState.status = 'UNKNOWN';
              if (!childState.alertSent && !childState.alertQueued) {
                childState.consecutiveFailures = 0;
              }
            }
          }
        }
        continue;
      }

      // 3. No peer configured (e.g. local-sim single-monitor mode): evaluate directly from localProbes
      if (localResults[vmId]) {
        this._applyProbeResult(vmId, localResults[vmId].ok, localResults[vmId].checkedAt, now);
      } else if (this.localHostId === null) {
        // Local simulation fallback when vm probe not explicitly specified
        vmState.status = 'UNKNOWN';
      }
      for (const childId of VM_CHILDREN[vmId]) {
        if (childId === this.nodeId) {
          const st = this.states.get(childId);
          st.status = 'UP';
          st.checkedAt = nowIso;
          st.consecutiveFailures = 0;
        } else if (localResults[childId]) {
          this._applyProbeResult(childId, localResults[childId].ok, localResults[childId].checkedAt, now);
        } else {
          this.states.get(childId).status = 'UNKNOWN';
        }
      }
    }

    // Evaluate public-ingress (prefer local probe, fallback to fresh peer observation)
    this._evaluateGlobalComponent('public-ingress', localResults, peerByHost, now);

    // Evaluate 9Router A & B (prefer local probe, fallback to fresh peer observation; UNKNOWN/null if unvalidated)
    this._evaluateGlobalComponent('router-a', localResults, peerByHost, now);
    this._evaluateGlobalComponent('router-b', localResults, peerByHost, now);

    this.lastSnapshotAtMs = nowMs;
    this.lastSnapshotUpdatedAt = nowIso;
    this.persistState();
    return this.getPublicStatusSnapshot(now);
  }

  _evaluateGlobalComponent(componentId, localResults, peerByHost, now) {
    if (localResults[componentId]) {
      this._applyProbeResult(componentId, localResults[componentId].ok, localResults[componentId].checkedAt, now);
      return;
    }

    // Prefer worker-hosting peers (vm1, vm2) then vm-master for peer-reported global probes
    for (const hostId of ['vm1', 'vm2', 'vm-master']) {
      const info = peerByHost.get(hostId);
      const probe = info?.fresh ? info.snapshot?.components?.[componentId] : null;
      if (probe && typeof probe.ok === 'boolean') {
        const checkedAt = typeof probe.checkedAt === 'string' ? probe.checkedAt : info.snapshot.generatedAt;
        this._applyProbeResult(componentId, probe.ok, checkedAt, now);
        return;
      }
    }

    // No validated probe source available: report UNKNOWN (never fake UP!)
    const state = this.states.get(componentId);
    state.status = 'UNKNOWN';
    if (!state.alertSent && !state.alertQueued) {
      state.consecutiveFailures = 0;
    }
  }

  /**
   * Strict public /status/v1 payload matching contracts/openapi.yaml (PublicStatusResponse):
   * Returns null when public status is disabled, no snapshot has been produced yet,
   * or the snapshot is older than statusMaxAgeSec (default 45s) -> HTTP 503.
   */
  getPublicStatusSnapshot(now = this.nowFn()) {
    if (!this.publicStatusEnabled) return null;
    if (this.lastSnapshotAtMs === null || !this.lastSnapshotUpdatedAt) return null;

    const ageMs = now.getTime() - this.lastSnapshotAtMs;
    if (ageMs > this.statusMaxAgeSec * 1000) {
      return null;
    }

    const components = PUBLIC_COMPONENT_IDS.map((id) => {
      const st = this.states.get(id);
      if (UNMONITORED_COMPONENT_IDS.has(id)) {
        return { id, status: 'UNMONITORED', checkedAt: null };
      }
      return {
        id,
        status: st ? st.status : 'UNKNOWN',
        checkedAt: st && typeof st.checkedAt === 'string' ? st.checkedAt : null,
      };
    });

    return {
      updatedAt: this.lastSnapshotUpdatedAt,
      components,
    };
  }

  getLocalSnapshot() {
    return this.lastLocalSnapshot ? { ...this.lastLocalSnapshot } : null;
  }

  /**
   * Safe internal health snapshot for Docker HEALTHCHECK and operator inspection
   * (zero secrets, zero tokens, zero probe URLs).
   */
  getHealthSummary(now = this.nowFn()) {
    const fresh = this.getPublicStatusSnapshot(now) !== null;
    return {
      status: 'ok',
      nodeId: this.nodeId,
      sourceName: this.sourceName,
      publicStatusEnabled: this.publicStatusEnabled,
      publicSnapshotFresh: fresh,
      telegramEnabled: this.telegramEnabled,
      updatedAt: this.lastSnapshotUpdatedAt,
      outboxPending: this.dispatcher.getOutbox().length,
      componentsCount: PUBLIC_COMPONENT_IDS.length,
    };
  }

  async flushNotifications(opts) {
    return this.dispatcher.flush(opts);
  }

  stop() {
    this.dispatcher.stop();
  }
}

/**
 * Create HTTP server exposing:
 *  - GET /status/v1                  -> Public strict allowlist (200 or 503, Cache-Control: no-store)
 *  - GET /internal/v1/local-snapshot -> Private/Tailscale + X-Monitor-Token guarded peer snapshot
 *  - GET /health                     -> Safe Docker healthcheck endpoint (no secrets/URLs)
 */
export function createMonitorHttpServer(
  engine,
  { internalToken = '', enforcePrivateNetwork = true } = {},
) {
  return http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    if (urlPath === '/status/v1') {
      const snapshot = engine.getPublicStatusSnapshot();
      if (!snapshot) {
        const body = JSON.stringify({ error: 'Status snapshot unavailable or stale' });
        res.writeHead(503, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? '' : body);
        return;
      }
      const body = JSON.stringify(snapshot);
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? '' : body);
      return;
    }

    if (urlPath === '/internal/v1/local-snapshot') {
      const remoteAddr = req.socket?.remoteAddress || '';
      if (enforcePrivateNetwork && !isPrivateOrTailscaleAddress(remoteAddr)) {
        res.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }

      const providedToken = String(req.headers['x-monitor-token'] || '');
      if (!timingSafeTokenMatch(providedToken, internalToken)) {
        res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const local = engine.getLocalSnapshot();
      if (!local) {
        res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Local snapshot not ready' }));
        return;
      }
      const body = JSON.stringify(local);
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? '' : body);
      return;
    }

    if (urlPath === '/health') {
      const body = JSON.stringify(engine.getHealthSummary());
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? '' : body);
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });
}

export {
  PUBLIC_COMPONENT_IDS,
  createTelegramNotifier,
  formatWitaTimestamp,
  formatDurationId,
  formatOutageMessage,
  formatRecoveryMessage,
  generateIncidentId,
  isPrivateOrTailscaleAddress,
};
