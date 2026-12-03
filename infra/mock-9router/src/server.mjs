import http from 'node:http';

function readBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

export function createMock9RouterServer({
  routerName = process.env.ROUTER_NAME || 'mock-9router-a',
  defaultMode = process.env.MOCK_MODE || 'ok',
} = {}) {
  const control = {
    mode: defaultMode, // ok | fail_429 | fail_500 | fail_503 | timeout
    delayMs: Number(process.env.MOCK_TIMEOUT_DELAY_MS || 15000),
    endpoint: 'all', // all | stt | chat
    failNext: 0, // 0 = indefinite while mode != ok; >0 = decrement per injected error
  };

  function createEmptyStats() {
    return {
      sttRequests: 0,
      chatRequests: 0,
      transcriptionsCount: 0,
      chatCompletionsCount: 0,
      totalRequests: 0,
      errorsInjected: 0,
      endpoints: {},
      userAgents: [],
      lastUserAgent: null,
      lastSttModel: null,
      lastChatModel: null,
    };
  }

  let stats = createEmptyStats();

  function recordRequestMeta(req, urlPath) {
    stats.totalRequests += 1;
    stats.endpoints[urlPath] = (stats.endpoints[urlPath] || 0) + 1;
    const ua = String(req.headers['user-agent'] || '').trim();
    stats.lastUserAgent = ua || null;
    if (ua && !stats.userAgents.includes(ua)) {
      stats.userAgents.push(ua);
    }
  }

  function snapshotStats() {
    return {
      routerName,
      sttRequests: stats.sttRequests,
      chatRequests: stats.chatRequests,
      transcriptionsCount: stats.transcriptionsCount,
      chatCompletionsCount: stats.chatCompletionsCount,
      totalRequests: stats.totalRequests,
      errorsInjected: stats.errorsInjected,
      endpoints: { ...stats.endpoints },
      userAgents: [...stats.userAgents],
      lastUserAgent: stats.lastUserAgent,
      lastSttModel: stats.lastSttModel,
      lastChatModel: stats.lastChatModel,
    };
  }

  function shouldInjectFault(kind) {
    if (control.mode === 'ok') return false;
    if (control.endpoint !== 'all' && control.endpoint !== kind) return false;
    if (control.failNext > 0) {
      control.failNext -= 1;
      if (control.failNext === 0) {
        const modeToApply = control.mode;
        control.mode = 'ok';
        return modeToApply;
      }
    }
    return control.mode;
  }

  async function applyFaultIfAny(res, kind) {
    const fault = shouldInjectFault(kind);
    if (!fault) return false;
    stats.errorsInjected += 1;

    if (fault === 'timeout') {
      await new Promise((resolve) => setTimeout(resolve, control.delayMs));
      if (!res.writableEnded) {
        sendJson(res, 504, { error: { message: `Simulated timeout on ${routerName}`, type: 'timeout' } });
      }
      return true;
    }

    const code = fault === 'fail_429' ? 429 : fault === 'fail_503' ? 503 : 500;
    const headers = code === 429
      ? { 'retry-after': '1', 'content-type': 'application/json' }
      : { 'content-type': 'application/json' };
    res.writeHead(code, headers);
    res.end(JSON.stringify({
      error: {
        message: `Simulated HTTP ${code} fault on ${routerName}`,
        type: fault,
        router: routerName,
      },
    }));
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    try {
      if (req.method === 'GET' && urlPath === '/health') {
        return sendJson(res, 200, {
          status: 'ok',
          routerName,
          control: { ...control },
          stats: snapshotStats(),
        });
      }

      if (req.method === 'GET' && urlPath === '/__stats') {
        return sendJson(res, 200, snapshotStats());
      }

      if (req.method === 'GET' && urlPath === '/__control') {
        return sendJson(res, 200, { routerName, control: { ...control }, stats: snapshotStats() });
      }

      if (req.method === 'POST' && urlPath === '/__control/reset') {
        control.mode = 'ok';
        control.delayMs = Number(process.env.MOCK_TIMEOUT_DELAY_MS || 15000);
        control.endpoint = 'all';
        control.failNext = 0;
        stats = createEmptyStats();
        return sendJson(res, 200, { routerName, control: { ...control }, stats: snapshotStats() });
      }

      if (req.method === 'POST' && urlPath === '/__control') {
        const raw = await readBody(req, 1024 * 1024);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        if (body.mode) control.mode = String(body.mode);
        if (body.delayMs !== undefined) control.delayMs = Math.max(100, Number(body.delayMs));
        if (body.endpoint) control.endpoint = String(body.endpoint);
        if (body.failNext !== undefined) control.failNext = Math.max(0, Number(body.failNext));
        return sendJson(res, 200, { routerName, control: { ...control }, stats: snapshotStats() });
      }

      if (req.method === 'POST' && (urlPath === '/v1/audio/transcriptions' || urlPath === '/audio/transcriptions')) {
        recordRequestMeta(req, urlPath);
        stats.sttRequests += 1;
        stats.transcriptionsCount += 1;
        const raw = await readBody(req);
        if (await applyFaultIfAny(res, 'stt')) return;

        const asText = raw.toString('latin1');
        const modelMatch = asText.match(/name="model"\r?\n\r?\n([^\r\n]+)/);
        const model = modelMatch ? modelMatch[1].trim() : 'gemini/gemini-2.5-flash';
        stats.lastSttModel = model;

        return sendJson(res, 200, {
          text: `Hari ini saya mendampingi praktikum Sistem Terdistribusi di laboratorium, membantu mahasiswa melakukan konfigurasi node dan pengujian layanan terdistribusi. (audio ${raw.length} bytes via ${routerName})`,
          language: 'id',
          duration: 4.5,
          provider: routerName,
          model,
        });
      }

      if (req.method === 'POST' && (urlPath === '/v1/chat/completions' || urlPath === '/chat/completions')) {
        recordRequestMeta(req, urlPath);
        stats.chatRequests += 1;
        stats.chatCompletionsCount += 1;
        const raw = await readBody(req, 4 * 1024 * 1024);
        if (await applyFaultIfAny(res, 'chat')) return;

        const payload = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const model = payload.model || 'gemini/gemini-2.5-flash';
        stats.lastChatModel = model;

        const userMessages = Array.isArray(payload.messages)
          ? payload.messages.filter((m) => m.role === 'user').map((m) => String(m.content || ''))
          : [];
        const rawText = userMessages.join(' ').trim();
        const snippet = rawText.length > 240 ? `${rawText.slice(0, 240)}...` : rawText;

        const formatted = [
          'Kegiatan Asistensi Laboratorium:',
          '- Mendampingi pelaksanaan praktikum Sistem Terdistribusi dan membimbing mahasiswa dalam konfigurasi layanan.',
          `- Ringkasan sumber transkrip: ${snippet || 'Aktivitas asistensi laboratorium tercatat dengan baik.'}`,
          `- Status: Sesi praktikum berjalan lancar (dirapikan oleh ${routerName}).`,
        ].join('\n');

        return sendJson(res, 200, {
          id: `chatcmpl-mock-${Date.now()}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          provider: routerName,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: formatted,
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
        });
      }

      sendJson(res, 404, { error: { message: `Unknown path ${urlPath}` } });
    } catch (err) {
      sendJson(res, 500, { error: { message: err?.message || String(err) } });
    }
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4001);
  const routerName = process.env.ROUTER_NAME || 'mock-9router-a';
  const server = createMock9RouterServer({ routerName });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[mock-9router] ${routerName} listening on :${port}`);
  });
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => server.close(() => process.exit(0)));
  }
}
