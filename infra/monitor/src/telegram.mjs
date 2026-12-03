import crypto from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';

// Docker bridge networks commonly lack IPv6 egress; prefer IPv4 first so
// api.telegram.org never fails with ENETUNREACH/ETIMEDOUT on AAAA records.
dns.setDefaultResultOrder('ipv4first');

export const DEFAULT_STATUS_PAGE_URL = 'https://staging.farming403.my.id/#arsitektur';

/**
 * Format timestamp in WITA (Asia/Makassar) for all Telegram alerts and recoveries.
 */
export function formatWitaTimestamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  try {
    const formatted = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Makassar',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
    return `${formatted} WITA`;
  } catch {
    return `${d.toISOString()} WITA`;
  }
}

/**
 * Format duration in clear Indonesian wording (e.g., "45 detik", "2 menit 15 detik", "1 jam 5 menit 10 detik").
 */
export function formatDurationId(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;

  const parts = [];
  if (hours > 0) parts.push(`${hours} jam`);
  if (minutes > 0) parts.push(`${minutes} menit`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} detik`);
  return parts.join(' ');
}

/**
 * Generate compact, collision-resistant incident identifier (e.g. INC-20261203-A1B2C3).
 */
export function generateIncidentId(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  let ymd;
  try {
    ymd = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Makassar',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(d)
      .replace(/-/g, '');
  } catch {
    ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
  }
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INC-${ymd}-${suffix}`;
}

/**
 * Format Telegram outage message strictly per ADR-006:
 *  - Title: 🔴 GANGGUAN
 *  - Target name
 *  - WITA timestamp
 *  - Verified impact (grouped child services when VM down)
 *  - Matching Incident ID
 *  - Status link: https://staging.farming403.my.id/#arsitektur
 *  - ZERO probe URLs, credentials, or raw internal errors
 */
export function formatOutageMessage({
  targetName,
  timestampWita,
  incidentId,
  impactSummary,
  statusUrl = DEFAULT_STATUS_PAGE_URL,
}) {
  return [
    `🔴 GANGGUAN — ${targetName}`,
    `Target: ${targetName}`,
    `Waktu: ${timestampWita}`,
    `Dampak: ${impactSummary}`,
    `ID Insiden: ${incidentId}`,
    `Status: ${statusUrl}`,
  ].join('\n');
}

/**
 * Format Telegram recovery message strictly per ADR-006:
 *  - Title: 🟢 PULIH
 *  - Target name
 *  - WITA timestamp
 *  - Duration since detection
 *  - Verified impact
 *  - Matching Incident ID (same as 🔴 GANGGUAN)
 *  - Status link: https://staging.farming403.my.id/#arsitektur
 */
export function formatRecoveryMessage({
  targetName,
  timestampWita,
  incidentId,
  durationText,
  impactSummary,
  statusUrl = DEFAULT_STATUS_PAGE_URL,
}) {
  return [
    `🟢 PULIH — ${targetName}`,
    `Target: ${targetName}`,
    `Waktu Pulih: ${timestampWita}`,
    `Durasi Gangguan: ${durationText}`,
    `Dampak: ${impactSummary}`,
    `ID Insiden: ${incidentId}`,
    `Status: ${statusUrl}`,
  ].join('\n');
}

/**
 * IPv4-forced HTTPS POST transport for Telegram Bot API (guards against unrouted IPv6 in Docker).
 */
function postJsonIpv4(endpoint, payload, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint);
    const bodyStr = JSON.stringify(payload);
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        family: 4,
        timeout: timeoutMs,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(bodyStr),
          'user-agent': 'presensi-monitor/2.0',
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const textBody = Buffer.concat(chunks).toString('utf8');
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 0,
            text: async () => textBody,
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Telegram HTTPS timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

/**
 * Create low-level Telegram sender (supports dry-run, disabled, and custom fetchImpl for tests).
 */
export function createTelegramNotifier({
  botToken = '',
  chatId = '',
  enabled = true,
  dryRun = false,
  fetchImpl = null,
  maxRetries = 3,
  retryDelayMs = 400,
  timeoutMs = 8000,
  logger = console,
} = {}) {
  const history = [];
  const attemptsLimit = Math.max(1, Number(maxRetries) || 3);

  async function send(text, metadata = {}) {
    if (!enabled) {
      return {
        sentAt: new Date().toISOString(),
        dryRun: Boolean(dryRun),
        skipped: true,
        delivered: true,
        text,
        ...metadata,
      };
    }

    const entry = {
      sentAt: new Date().toISOString(),
      dryRun: Boolean(dryRun),
      text,
      delivered: false,
      ...metadata,
    };

    if (dryRun || !botToken || !chatId) {
      entry.delivered = true;
      history.push(entry);
      if (history.length > 100) history.shift();
      logger.info(`[monitor][telegram:${dryRun ? 'dry-run' : 'unconfigured'}]\n${text}`);
      return entry;
    }

    const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const payload = {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    };

    let lastErr = null;
    for (let attempt = 1; attempt <= attemptsLimit; attempt += 1) {
      try {
        const res = fetchImpl
          ? await fetchImpl(endpoint, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(timeoutMs),
            })
          : await postJsonIpv4(endpoint, payload, timeoutMs);

        if (res.ok) {
          entry.delivered = true;
          history.push(entry);
          if (history.length > 100) history.shift();
          logger.info(`[monitor][telegram:sent] Delivered (${text.split('\n')[0]})`);
          return entry;
        }

        const body = await res.text().catch(() => '');
        const err = new Error(`Telegram API HTTP ${res.status}: ${body.slice(0, 200)}`);
        if (res.status !== 429 && res.status < 500) {
          throw err;
        }
        lastErr = err;
      } catch (err) {
        lastErr = err;
      }

      if (attempt < attemptsLimit && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }

    throw lastErr || new Error('Telegram API delivery failed');
  }

  return { send, getHistory: () => [...history] };
}

/**
 * Non-blocking persistent asynchronous Telegram delivery queue.
 * Enqueueing returns synchronously so slow or failing Telegram API calls NEVER
 * block the 15s probe loop or /status/v1 snapshot freshness.
 */
export class AsyncTelegramDispatcher {
  constructor({
    notifier,
    initialOutbox = [],
    onPersist = () => {},
    onDelivered = () => {},
    retryBackoffMs = 5000,
    maxBackoffMs = 60000,
    logger = console,
  }) {
    this.notifier = notifier;
    this.outbox = Array.isArray(initialOutbox) ? initialOutbox.map((item) => ({ ...item })) : [];
    this.onPersist = onPersist;
    this.onDelivered = onDelivered;
    this.retryBackoffMs = Math.max(20, Number(retryBackoffMs) || 5000);
    this.maxBackoffMs = Math.max(this.retryBackoffMs, Number(maxBackoffMs) || 60000);
    this.logger = logger;
    this.draining = false;
    this.stopped = false;
    this.retryTimer = null;
    this.drainPromise = null;
  }

  enqueue(item) {
    const entry = {
      id: item.id || `msg-${crypto.randomBytes(4).toString('hex')}`,
      type: item.type,
      componentId: item.componentId,
      incidentId: item.incidentId,
      text: item.text,
      createdAt: item.createdAt || new Date().toISOString(),
      attempts: Number(item.attempts) || 0,
    };
    this.outbox.push(entry);
    this.onPersist();
    this.scheduleDrain();
    return entry;
  }

  getOutbox() {
    return this.outbox.map((item) => ({ ...item }));
  }

  scheduleDrain(delayMs = 0) {
    if (this.stopped || this.draining || this.outbox.length === 0) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (delayMs > 0) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.startDrain();
      }, delayMs);
      if (typeof this.retryTimer.unref === 'function') this.retryTimer.unref();
    } else {
      setImmediate(() => this.startDrain());
    }
  }

  startDrain() {
    if (this.stopped || this.draining || this.outbox.length === 0) return this.drainPromise;
    this.draining = true;
    this.drainPromise = this._drainLoop().finally(() => {
      this.draining = false;
      this.drainPromise = null;
    });
    return this.drainPromise;
  }

  async _drainLoop() {
    while (!this.stopped && this.outbox.length > 0) {
      const current = this.outbox[0];
      current.attempts += 1;
      try {
        await this.notifier.send(current.text, {
          type: current.type,
          componentId: current.componentId,
          incidentId: current.incidentId,
        });
        this.outbox.shift();
        this.onDelivered(current);
        this.onPersist();
      } catch (err) {
        this.logger.error(
          `[monitor][telegram-queue] Delivery failed for ${current.componentId} (${current.incidentId}, attempt ${current.attempts}): ${err.message}`,
        );
        this.onPersist();
        const backoff = Math.min(this.maxBackoffMs, this.retryBackoffMs * Math.min(current.attempts, 8));
        this.draining = false;
        this.scheduleDrain(backoff);
        return;
      }
    }
  }

  /**
   * Flush helper primarily for tests and graceful shutdown.
   */
  async flush({ maxWaitMs = 2000 } = {}) {
    if (this.outbox.length === 0 && !this.draining) return;
    const deadline = Date.now() + maxWaitMs;
    if (!this.draining && !this.retryTimer) {
      this.startDrain();
    }
    while ((this.draining || this.outbox.length > 0) && Date.now() < deadline) {
      if (this.draining && this.drainPromise) {
        await Promise.race([this.drainPromise, new Promise((r) => setTimeout(r, 25))]);
      } else {
        await new Promise((r) => setTimeout(r, 20));
        if (!this.draining && this.outbox.length > 0 && !this.retryTimer) {
          this.startDrain();
        }
      }
    }
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
