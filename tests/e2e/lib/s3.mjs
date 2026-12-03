import crypto from 'node:crypto';

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeUriPath(p) {
  return p
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Minimal AWS Signature V4 S3 client for MinIO object, checksum, and IAM policy verification.
 */
export async function s3Request({
  endpoint,
  accessKey,
  secretKey,
  region = 'us-east-1',
  method = 'GET',
  bucket = '',
  key = '',
  body = undefined,
  contentType = undefined,
  timeoutMs = 10000,
}) {
  const urlObj = new URL(endpoint);
  const cleanBucket = bucket.replace(/^\/+|\/+$/g, '');
  const cleanKey = key.replace(/^\/+/, '');
  let rawPath = '/';
  if (cleanBucket && cleanKey) {
    rawPath = `/${cleanBucket}/${cleanKey}`;
  } else if (cleanBucket) {
    rawPath = `/${cleanBucket}`;
  }
  const canonicalUri = rawPath === '/' ? '/' : encodeUriPath(rawPath);
  const fullUrl = `${urlObj.origin}${canonicalUri}`;

  const bodyBuf = body === undefined || body === null
    ? Buffer.alloc(0)
    : Buffer.isBuffer(body)
      ? body
      : Buffer.from(String(body), 'utf8');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(bodyBuf);
  const host = urlObj.host;

  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization,
  };
  if (contentType) {
    headers['content-type'] = contentType;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(fullUrl, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' || method === 'DELETE'
        ? undefined
        : bodyBuf.length > 0
          ? bodyBuf
          : undefined,
      signal: controller.signal,
    });
    const rawBuf = Buffer.from(await res.arrayBuffer());
    const text = res.ok ? null : rawBuf.toString('utf8');
    const sha256 = method === 'GET' && res.ok ? sha256Hex(rawBuf) : null;
    return {
      status: res.status,
      ok: res.ok,
      headers: Object.fromEntries(res.headers.entries()),
      buffer: method === 'GET' && res.ok ? rawBuf : null,
      text,
      size: method === 'GET' && res.ok ? rawBuf.length : Number(res.headers.get('content-length') || 0),
      sha256,
    };
  } finally {
    clearTimeout(timer);
  }
}
