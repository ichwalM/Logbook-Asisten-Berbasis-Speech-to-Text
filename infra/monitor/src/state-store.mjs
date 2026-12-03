import fs from 'node:fs';
import path from 'node:path';

export function createEmptyPersistedState() {
  return {
    version: 1,
    updatedAt: null,
    components: {},
    outbox: [],
  };
}

/**
 * Atomic JSON state store for /data/monitor-state.json so container restarts
 * preserve active incident IDs, alert delivery flags, and queued outbound
 * Telegram notifications without duplicating alerts.
 */
export class MonitorStateStore {
  constructor({ filePath = null, logger = console } = {}) {
    this.filePath = filePath || null;
    this.logger = logger;
  }

  load() {
    if (!this.filePath) {
      return createEmptyPersistedState();
    }
    try {
      if (!fs.existsSync(this.filePath)) {
        return createEmptyPersistedState();
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) {
        return createEmptyPersistedState();
      }
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        components: parsed && typeof parsed.components === 'object' && parsed.components !== null ? parsed.components : {},
        outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
      };
    } catch (err) {
      this.logger.warn(`[monitor][state] Failed to load ${this.filePath}, starting fresh: ${err.message}`);
      return createEmptyPersistedState();
    }
  }

  save(state) {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    const payload = JSON.stringify(
      {
        version: 1,
        updatedAt: state.updatedAt ?? new Date().toISOString(),
        components: state.components ?? {},
        outbox: Array.isArray(state.outbox) ? state.outbox : [],
      },
      null,
      2,
    );
    fs.writeFileSync(tmpPath, payload, { mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }
}
