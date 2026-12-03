import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_HTTP_USER_AGENT } from '../src/config.js';
import { StructuredLogger } from '../src/logger.js';
import { DualRouterPipeline, createRouterAdapter } from '../src/providers/router-failover.js';
import { NineRouterMockAdapter } from '../src/providers/router-mock.js';
import {
  NineRouterHttpAdapter,
  ProviderError,
  normalizeAudioMetadata,
} from '../src/providers/router-provider.js';
import type { RouterEndpointConfig } from '../src/types.js';

function makeSilentLogger(): StructuredLogger {
  return new StructuredLogger('test-worker', 'worker-test', 'error', () => {});
}

// Minimal valid-looking M4A ftyp header + dummy AAC frame bytes
const SAMPLE_M4A_BUFFER = Buffer.concat([
  Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // ftyp box
    0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00, // M4A
    0x4d, 0x34, 0x41, 0x20, 0x69, 0x73, 0x6f, 0x6d, // M4A isom
  ]),
  Buffer.alloc(256, 0x42),
]);

function makeEndpointConfig(
  id: 'A' | 'B',
  overrides: Partial<RouterEndpointConfig> = {},
): RouterEndpointConfig {
  return {
    id,
    mode: overrides.mode ?? 'live',
    baseUrl: overrides.baseUrl ?? `http://router-${id.toLowerCase()}.local/v1`,
    apiKey: overrides.apiKey ?? `test-key-${id}`,
    sttModel: overrides.sttModel ?? `whisper-${id.toLowerCase()}`,
    formatModel: overrides.formatModel ?? `formatter-${id.toLowerCase()}`,
    sttTimeoutMs: overrides.sttTimeoutMs ?? 2000,
    formatTimeoutMs: overrides.formatTimeoutMs ?? 2000,
    userAgent: overrides.userAgent ?? DEFAULT_HTTP_USER_AGENT,
  };
}

describe('Dual 9Router Provider, M4A Handling & Failover', () => {
  const serversToClose: http.Server[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const srv = serversToClose.pop()!;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('normalizes Flutter M4A MIME types and filenames properly', () => {
    expect(
      normalizeAudioMetadata({
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'logbook_audio.m4a',
        contentType: 'audio/m4a',
      }),
    ).toEqual({ filename: 'logbook_audio.m4a', mimeType: 'audio/mp4' });

    expect(
      normalizeAudioMetadata({
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'recording',
        contentType: 'audio/x-m4a; codecs=mp4a.40.2',
      }),
    ).toEqual({ filename: 'recording.m4a', mimeType: 'audio/mp4' });
  });

  it('sends application User-Agent header and Flutter sample-logbook.m4a multipart upload to /audio/transcriptions and /chat/completions', async () => {
    let receivedMultipartBody = '';
    let receivedAuth = '';
    let receivedSttUserAgent = '';
    let receivedChatUserAgent = '';
    let receivedChatPayload: Record<string, unknown> | null = null;

    const fixturePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../tests/e2e/fixtures/sample-logbook.m4a',
    );
    const sampleM4aBytes = readFileSync(fixturePath);
    expect(sampleM4aBytes.byteLength).toBeGreaterThan(1000);

    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const bodyBuf = Buffer.concat(chunks);

      if (req.url === '/v1/audio/transcriptions') {
        receivedAuth = req.headers.authorization ?? '';
        receivedSttUserAgent = String(req.headers['user-agent'] ?? '');
        receivedMultipartBody = bodyBuf.toString('latin1');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            text: 'Mendampingi praktikum jaringan VLAN dan mengecek koneksi switch.',
          }),
        );
        return;
      }

      if (req.url === '/v1/chat/completions') {
        receivedChatUserAgent = String(req.headers['user-agent'] ?? '');
        receivedChatPayload = JSON.parse(bodyBuf.toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    kegiatan: 'Mendampingi praktikum jaringan VLAN dan mengecek koneksi switch.',
                    kendala: 'tidak disebutkan',
                    tindakan: 'tidak disebutkan',
                    ringkasan: 'Pendampingan praktikum jaringan VLAN berjalan lancar.',
                  }),
                },
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
    serversToClose.push(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const routerA = new NineRouterHttpAdapter(
      makeEndpointConfig('A', { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'secret-a' }),
    );
    const routerB = createRouterAdapter(makeEndpointConfig('B', { mode: 'disabled' }));
    expect(routerB).toBeNull();
    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());

    const result = await pipeline.processAudio(
      {
        buffer: sampleM4aBytes,
        filename: 'sample-logbook.m4a',
        contentType: 'audio/m4a',
      },
      { jobId: 'job-1', logbookId: 'lb-1' },
    );

    expect(receivedAuth).toBe('Bearer secret-a');
    expect(receivedSttUserAgent).toBe(DEFAULT_HTTP_USER_AGENT);
    expect(receivedChatUserAgent).toBe(DEFAULT_HTTP_USER_AGENT);
    expect(receivedMultipartBody).toContain('filename="sample-logbook.m4a"');
    expect(receivedMultipartBody).toContain('Content-Type: audio/mp4');
    expect(receivedMultipartBody).toContain('name="language"');
    expect(receivedMultipartBody).toContain('id');
    expect(receivedChatPayload?.model).toBe('formatter-a');
    expect(receivedChatPayload?.stream).toBe(false);
    expect(result.sttProvider).toBe('router_a');
    expect(result.formatterProvider).toBe('router_a');
    expect(result.failoverUsed).toBe(false);
    expect(result.rawTranscript).toBe(
      'Mendampingi praktikum jaringan VLAN dan mengecek koneksi switch.',
    );
    expect(result.formattedContent).toContain('Kegiatan:');
    expect(result.formattedContent).toContain('Kendala: tidak disebutkan');
    expect(result.rawTranscript).not.toBe(result.formattedContent);
  });

  it('never calls or mocks Router B when ROUTER_B_MODE=disabled even on Router A 429/503/timeout', async () => {
    const fetch429: typeof fetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('user-agent')).toBe('CustomWorkerAgent/2.0');
      return new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const routerA = new NineRouterHttpAdapter(
      makeEndpointConfig('A', { userAgent: 'CustomWorkerAgent/2.0' }),
      fetch429,
    );
    const routerB = createRouterAdapter(makeEndpointConfig('B', { mode: 'disabled' }));
    expect(routerB).toBeNull();

    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());
    expect(pipeline.getRouterSummary().secondaryMode).toBe('disabled');

    await expect(
      pipeline.processAudio(
        {
          buffer: SAMPLE_M4A_BUFFER,
          filename: 'voice_disabled_b.m4a',
          contentType: 'audio/mp4',
        },
        { jobId: 'job-disabled-b', logbookId: 'lb-disabled-b' },
      ),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'RATE_LIMITED',
      routerId: 'A',
    });
  });

  it('fails over from 9Router A -> 9Router B mock adapter on HTTP 429', async () => {
    const fetch429: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), fetch429);
    const routerB = createRouterAdapter(makeEndpointConfig('B', { mode: 'mock' }));
    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());

    const result = await pipeline.processAudio(
      {
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'voice.m4a',
        contentType: 'audio/mp4',
      },
      { jobId: 'job-429', logbookId: 'lb-429' },
    );

    expect(result.failoverUsed).toBe(true);
    expect(result.sttProvider).toBe('router_b_mock');
    expect(result.formatterProvider).toBe('router_b_mock');
    expect(result.rawTranscript).toContain('voice.m4a');
    expect(result.formattedContent).toContain('Kegiatan:');
  });

  it('fails over from 9Router A -> 9Router B on HTTP 503', async () => {
    const fetch503: typeof fetch = async () =>
      new Response('Service Unavailable', { status: 503 });

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), fetch503);
    const routerB = new NineRouterMockAdapter(makeEndpointConfig('B', { mode: 'mock' }), {
      simulatedLatencyMs: 5,
    });
    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());

    const result = await pipeline.processAudio(
      {
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'voice_503.m4a',
        contentType: 'audio/mp4',
      },
      { jobId: 'job-503', logbookId: 'lb-503' },
    );

    expect(result.failoverUsed).toBe(true);
    expect(result.sttProvider).toBe('router_b_mock');
    expect(result.formatterProvider).toBe('router_b_mock');
  });

  it('fails over from 9Router A -> 9Router B on request timeout', async () => {
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const routerA = new NineRouterHttpAdapter(
      makeEndpointConfig('A', { sttTimeoutMs: 60, formatTimeoutMs: 60 }),
      hangingFetch,
    );
    const routerB = new NineRouterMockAdapter(makeEndpointConfig('B', { mode: 'mock' }), {
      simulatedLatencyMs: 5,
    });
    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());

    const result = await pipeline.processAudio(
      {
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'timeout.m4a',
        contentType: 'audio/mp4',
      },
      { jobId: 'job-timeout', logbookId: 'lb-timeout' },
    );

    expect(result.failoverUsed).toBe(true);
    expect(result.sttProvider).toBe('router_b_mock');
    expect(result.formatterProvider).toBe('router_b_mock');
  });

  it('respects PRIMARY_ROUTER=B preference for worker-2 and fails over to A if B fails', async () => {
    const fetchB500: typeof fetch = async () =>
      new Response('Internal Server Error', { status: 500 });

    const routerA = new NineRouterMockAdapter(makeEndpointConfig('A', { mode: 'mock' }), {
      simulatedLatencyMs: 5,
    });
    const routerB = new NineRouterHttpAdapter(makeEndpointConfig('B'), fetchB500);
    const pipeline = new DualRouterPipeline('B', routerA, routerB, makeSilentLogger());

    const summary = pipeline.getRouterSummary();
    expect(summary.primaryRouter).toBe('B');
    expect(summary.secondaryRouter).toBe('A');

    const result = await pipeline.processAudio(
      {
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'worker2.m4a',
        contentType: 'audio/m4a',
      },
      { jobId: 'job-b2a', logbookId: 'lb-b2a' },
    );

    expect(result.failoverUsed).toBe(true);
    expect(result.sttProvider).toBe('router_a_mock');
    expect(result.formatterProvider).toBe('router_a_mock');
  });

  it('does NOT failover on non-retryable client/invalid audio errors (HTTP 415)', async () => {
    let routerBCalled = false;
    const fetch415: typeof fetch = async () =>
      new Response('Unsupported Media Type', { status: 415 });

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), fetch415);
    const routerB = new NineRouterMockAdapter(makeEndpointConfig('B', { mode: 'mock' }));
    const origTranscribe = routerB.transcribe.bind(routerB);
    routerB.transcribe = async (...args) => {
      routerBCalled = true;
      return origTranscribe(...args);
    };

    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());

    await expect(
      pipeline.processAudio(
        {
          buffer: SAMPLE_M4A_BUFFER,
          filename: 'bad.bin',
          contentType: 'application/octet-stream',
        },
        { jobId: 'job-415', logbookId: 'lb-415' },
      ),
    ).rejects.toBeInstanceOf(ProviderError);

    expect(routerBCalled).toBe(false);
  });

  it('sends stream: false and parses SSE data chunks if upstream ignores stream: false', async () => {
    let seenStreamFlag: unknown;
    const sseBody = [
      'data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}',
      '',
      'data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"{\\"kegiatan\\":\\"Mendampingi praktikum lab.\\","}}]}',
      '',
      'data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"\\"kendala\\":\\"tidak disebutkan\\",\\"tindakan\\":\\"tidak disebutkan\\",\\"ringkasan\\":\\"Praktikum lancar.\\"}"}}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');

    const sseFetch: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { stream?: unknown };
      seenStreamFlag = parsed.stream;
      return new Response(sseBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), sseFetch);
    const formatted = await routerA.formatLogbook('Mendampingi praktikum lab.');

    expect(seenStreamFlag).toBe(false);
    expect(formatted.structured.kegiatan).toBe('Mendampingi praktikum lab.');
    expect(formatted.structured.kendala).toBe('tidak disebutkan');
    expect(formatted.formattedContent).toContain('Kegiatan: Mendampingi praktikum lab.');
  });

  it('parses SSE data chunks even when Content-Type is mistakenly application/json', async () => {
    const sseBody = [
      'data: {"id":"chunk-1","choices":[{"delta":{"content":"Kegiatan: Praktikum berjalan lancar."}}]}',
      'data: [DONE]',
    ].join('\n');

    const mislabeledFetch: typeof fetch = async () =>
      new Response(sseBody, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), mislabeledFetch);
    const formatted = await routerA.formatLogbook('Praktikum berjalan lancar.');
    expect(formatted.formattedContent).toBe('Kegiatan: Praktikum berjalan lancar.');
  });

  it('throws retryable ProviderError on malformed JSON or empty SSE from STT/formatter and allows failover', async () => {
    const badJsonFetch: typeof fetch = async () =>
      new Response('not-valid-json-response', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), badJsonFetch);
    await expect(
      routerA.transcribe({
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'audio.m4a',
        contentType: 'audio/mp4',
      }),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'INVALID_RESPONSE',
      retryable: true,
      routerId: 'A',
    });

    await expect(routerA.formatLogbook('Tes transkrip')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'INVALID_RESPONSE',
      retryable: true,
      routerId: 'A',
    });

    const routerB = new NineRouterMockAdapter(makeEndpointConfig('B', { mode: 'mock' }), {
      simulatedLatencyMs: 5,
    });
    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());
    const result = await pipeline.processAudio(
      {
        buffer: SAMPLE_M4A_BUFFER,
        filename: 'badjson-failover.m4a',
        contentType: 'audio/mp4',
      },
      { jobId: 'job-badjson', logbookId: 'lb-badjson' },
    );
    expect(result.failoverUsed).toBe(true);
    expect(result.sttProvider).toBe('router_b_mock');
  });

  it('aborts and throws retryable TIMEOUT ProviderError if response body stream stalls after 200 headers', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
      // Intentionally never end response so body read hits formatTimeoutMs
    });
    serversToClose.push(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const routerA = new NineRouterHttpAdapter(
      makeEndpointConfig('A', {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        formatTimeoutMs: 100,
      }),
    );

    await expect(routerA.formatLogbook('Tes timeout body stream')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'TIMEOUT',
      retryable: true,
      routerId: 'A',
    });
  });

  it('performs independent per-stage failover A -> B and returns to A on next job once A recovers', async () => {
    let failAStt = false;
    let failAFormat = true;

    const fetchA: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/audio/transcriptions')) {
        if (failAStt) {
          return new Response('rate limit', { status: 429 });
        }
        return new Response(JSON.stringify({ text: 'Mendampingi praktikum lab jaringan.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/chat/completions')) {
        if (failAFormat) {
          return new Response('upstream unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    kegiatan: 'Mendampingi praktikum lab jaringan.',
                    kendala: 'tidak disebutkan',
                    tindakan: 'tidak disebutkan',
                    ringkasan: 'Praktikum lab jaringan selesai.',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const fetchB: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: 'Transkrip via Router B.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  kegiatan: 'Dirapikan via Router B.',
                  kendala: 'tidak disebutkan',
                  tindakan: 'tidak disebutkan',
                  ringkasan: 'Hasil formatter Router B.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const routerA = new NineRouterHttpAdapter(makeEndpointConfig('A'), fetchA);
    const routerB = new NineRouterHttpAdapter(makeEndpointConfig('B'), fetchB);
    const pipeline = new DualRouterPipeline('A', routerA, routerB, makeSilentLogger());

    // Job 1: STT succeeds on A, Formatter fails on A -> fails over to B
    const job1 = await pipeline.processAudio(
      { buffer: SAMPLE_M4A_BUFFER, filename: 'stage1.m4a', contentType: 'audio/mp4' },
      { jobId: 'job-stage-1', logbookId: 'lb-stage-1' },
    );
    expect(job1.sttProvider).toBe('router_a');
    expect(job1.formatterProvider).toBe('router_b');
    expect(job1.failoverUsed).toBe(true);
    expect(job1.sttFailoverUsed).toBe(false);
    expect(job1.formatterFailoverUsed).toBe(true);

    // Job 2: STT fails on A -> fails over to B, Formatter succeeds on A
    failAStt = true;
    failAFormat = false;
    const job2 = await pipeline.processAudio(
      { buffer: SAMPLE_M4A_BUFFER, filename: 'stage2.m4a', contentType: 'audio/mp4' },
      { jobId: 'job-stage-2', logbookId: 'lb-stage-2' },
    );
    expect(job2.sttProvider).toBe('router_b');
    expect(job2.formatterProvider).toBe('router_a');
    expect(job2.failoverUsed).toBe(true);
    expect(job2.sttFailoverUsed).toBe(true);
    expect(job2.formatterFailoverUsed).toBe(false);

    // Job 3: Router A recovers -> new job returns to A for both stages
    failAStt = false;
    failAFormat = false;
    const job3 = await pipeline.processAudio(
      { buffer: SAMPLE_M4A_BUFFER, filename: 'stage3.m4a', contentType: 'audio/mp4' },
      { jobId: 'job-stage-3', logbookId: 'lb-stage-3' },
    );
    expect(job3.sttProvider).toBe('router_a');
    expect(job3.formatterProvider).toBe('router_a');
    expect(job3.failoverUsed).toBe(false);
    expect(job3.sttFailoverUsed).toBe(false);
    expect(job3.formatterFailoverUsed).toBe(false);
  });
});
