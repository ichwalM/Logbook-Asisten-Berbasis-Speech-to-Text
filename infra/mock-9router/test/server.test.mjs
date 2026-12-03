import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock9RouterServer } from '../src/server.mjs';

test('mock 9router handles STT, chat formatting, /__stats with User-Agent tracking, and 429 fault injection + reset', async () => {
  const server = createMock9RouterServer({ routerName: 'mock-9router-test' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const appUa = 'PresensiAsistenWorker/1.0 (+https://staging.farming403.my.id)';

  try {
    // 1. Health check
    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.routerName, 'mock-9router-test');

    // 2. STT transcription with explicit User-Agent
    const form = new FormData();
    form.append('model', 'gemini/gemini-2.5-flash');
    form.append('file', new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: 'audio/mp4' }), 'sample.m4a');
    const sttRes = await fetch(`${base}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { 'user-agent': appUa },
      body: form,
    });
    assert.equal(sttRes.status, 200);
    const stt = await sttRes.json();
    assert.match(stt.text, /Sistem Terdistribusi/);
    assert.equal(stt.language, 'id');

    // 3. Chat completion formatting with explicit User-Agent
    const chatRes = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': appUa },
      body: JSON.stringify({
        model: 'gemini/gemini-2.5-flash',
        messages: [{ role: 'user', content: stt.text }],
      }),
    });
    assert.equal(chatRes.status, 200);
    const chat = await chatRes.json();
    assert.match(chat.choices[0].message.content, /Kegiatan Asistensi Laboratorium/);

    // 4. Inspect GET /__stats
    const statsRes = await fetch(`${base}/__stats`);
    assert.equal(statsRes.status, 200);
    const stats = await statsRes.json();
    assert.equal(stats.transcriptionsCount, 1);
    assert.equal(stats.chatCompletionsCount, 1);
    assert.equal(stats.totalRequests, 2);
    assert.equal(stats.endpoints['/v1/audio/transcriptions'], 1);
    assert.equal(stats.endpoints['/v1/chat/completions'], 1);
    assert.equal(stats.lastUserAgent, appUa);
    assert.ok(stats.userAgents.includes(appUa));

    // 5. Fault injection: 429 on next 1 request then auto-recover
    await fetch(`${base}/__control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'fail_429', failNext: 1 }),
    });
    const failRes = await fetch(`${base}/v1/audio/transcriptions`, { method: 'POST', body: form });
    assert.equal(failRes.status, 429);

    const recoveredRes = await fetch(`${base}/v1/audio/transcriptions`, { method: 'POST', body: form });
    assert.equal(recoveredRes.status, 200);

    // 6. Reset control zeroes all stats & User-Agents
    const resetRes = await fetch(`${base}/__control/reset`, { method: 'POST' });
    assert.equal(resetRes.status, 200);
    const resetData = await resetRes.json();
    assert.equal(resetData.stats.transcriptionsCount, 0);
    assert.equal(resetData.stats.chatCompletionsCount, 0);
    assert.equal(resetData.stats.totalRequests, 0);
    assert.deepEqual(resetData.stats.userAgents, []);
  } finally {
    server.close();
  }
});
