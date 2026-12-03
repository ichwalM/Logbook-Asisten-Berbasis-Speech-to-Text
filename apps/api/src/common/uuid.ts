import crypto from 'crypto';

/**
 * Generates a RFC 9562 compliant UUIDv7 string (time-ordered, globally unique).
 */
export function generateUuidV7(): string {
  const bytes = crypto.randomBytes(16);
  const nowMs = BigInt(Date.now());

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Number((nowMs >> 40n) & 0xffn);
  bytes[1] = Number((nowMs >> 32n) & 0xffn);
  bytes[2] = Number((nowMs >> 24n) & 0xffn);
  bytes[3] = Number((nowMs >> 16n) & 0xffn);
  bytes[4] = Number((nowMs >> 8n) & 0xffn);
  bytes[5] = Number(nowMs & 0xffn);

  // Set version 7 (0111)
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  // Set variant RFC 4122 (10xx)
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

export function sha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function computePayloadFingerprint(payload: unknown): string {
  const canonical = stableStringify(payload ?? {});
  return sha256Hex(canonical);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => stableStringify(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    '{' +
    keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',') +
    '}'
  );
}

/**
 * Computes YYYY-MM-DD business date in Asia/Makassar (WITA, UTC+8).
 */
export function getWitaBusinessDate(date: Date = new Date()): string {
  const witaMs = date.getTime() + 8 * 60 * 60 * 1000;
  const wita = new Date(witaMs);
  const y = wita.getUTCFullYear().toString().padStart(4, '0');
  const m = (wita.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = wita.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toMysqlDatetime(date: Date = new Date()): string {
  return date.toISOString().slice(0, 23).replace('T', ' ');
}

export function toIsoUtc(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const s = String(value).trim();
  if (!s) return null;
  if (s.endsWith('Z') || s.includes('+') || s.includes('T')) {
    const parsed = new Date(s);
    return Number.isNaN(parsed.getTime()) ? s : parsed.toISOString();
  }
  // MySQL DATETIME string in UTC -> convert to ISO-8601 UTC
  const parsed = new Date(s.replace(' ', 'T') + 'Z');
  return Number.isNaN(parsed.getTime()) ? s : parsed.toISOString();
}
