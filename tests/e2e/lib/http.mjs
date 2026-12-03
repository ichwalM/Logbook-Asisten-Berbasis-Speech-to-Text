import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function randomId(prefix = 'e2e') {
  return `${prefix}-${crypto.randomUUID()}`;
}

export async function sha256File(filePath) {
  const buf = await fs.readFile(filePath);
  return {
    buffer: buf,
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function apiRequest(baseUrl, reqPath, options = {}) {
  const {
    method = 'GET',
    token = null,
    headers = {},
    body = undefined,
    idempotencyKey = undefined,
    timeoutMs = 15000,
  } = options;

  const url = `${baseUrl.replace(/\/+$/, '')}${reqPath}`;
  const reqHeaders = {
    Accept: 'application/json',
    'X-Request-Id': crypto.randomUUID(),
    ...headers,
  };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    reqHeaders['Idempotency-Key'] = idempotencyKey;
  }

  let fetchBody = body;
  if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string' && !Buffer.isBuffer(body)) {
    reqHeaders['Content-Type'] = 'application/json';
    fetchBody = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const res = await fetch(url, {
      method,
      headers: reqHeaders,
      body: fetchBody,
      signal: controller.signal,
    });
    const elapsedMs = Date.now() - startedAt;
    const contentType = res.headers.get('content-type') || '';
    let parsed = null;
    let rawBuffer = null;
    if (contentType.includes('application/json')) {
      const text = await res.text();
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { rawText: text };
      }
    } else if (contentType.startsWith('audio/') || contentType.includes('octet-stream')) {
      rawBuffer = Buffer.from(await res.arrayBuffer());
    } else {
      const text = await res.text();
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      headers: Object.fromEntries(res.headers.entries()),
      body: parsed,
      buffer: rawBuffer,
      elapsedMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function uploadMultipartAudio(baseUrl, reqPath, {
  token,
  filePath,
  filename = null,
  fieldName = 'file',
  durationSeconds = 2,
  idempotencyKey = undefined,
  mimeType = 'audio/mp4',
}) {
  const { buffer, size, sha256 } = await sha256File(filePath);
  const form = new FormData();
  form.append(fieldName, new Blob([buffer], { type: mimeType }), filename || path.basename(filePath));
  if (durationSeconds !== undefined && durationSeconds !== null) {
    form.append('duration_seconds', String(durationSeconds));
  }

  const res = await apiRequest(baseUrl, reqPath, {
    method: 'POST',
    token,
    body: form,
    idempotencyKey,
    timeoutMs: 30000,
  });

  return { res, size, sha256 };
}

export async function pollUntil(fn, { timeoutMs = 45000, intervalMs = 1000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = null;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      lastResult = result;
      if (result && result.done) {
        return result.value;
      }
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const detail = lastErr
    ? `last error: ${lastErr.message}`
    : `last result: ${JSON.stringify(lastResult)}`;
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms (${detail})`);
}
