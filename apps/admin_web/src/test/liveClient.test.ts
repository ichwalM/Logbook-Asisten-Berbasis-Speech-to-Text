import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createLiveApiClient } from '../api/liveClient';
import { authStorage } from '../api/authStorage';

describe('LiveApiClient OpenAPI contract alignment', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    authStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('calls canonical /api/v1 endpoints with Bearer auth and unwraps envelopes', async () => {
    const calls: Array<{ url: string; method: string; auth?: string }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const headers = (init?.headers || {}) as Record<string, string>;
      calls.push({ url, method, auth: headers.Authorization });

      if (url === '/api/v1/auth/login') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: 'jwt-access-1',
              refresh_token: 'jwt-refresh-1',
              token_type: 'Bearer',
              expires_in: 900,
              user: {
                user_id: '019a0000-0000-7000-8000-000000000001',
                nim: 'ADMIN001',
                email: 'admin@lab.ac.id',
                full_name: 'Administrator',
                role: 'ADMIN',
                status: 'ACTIVE',
              },
            },
            meta: { request_id: 'req-1', server_time: '2026-12-02T00:00:00Z' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/me') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              user_id: '019a0000-0000-7000-8000-000000000001',
              nim: 'ADMIN001',
              email: 'admin@lab.ac.id',
              full_name: 'Administrator',
              role: 'ADMIN',
              status: 'ACTIVE',
            },
            meta: { request_id: 'req-2', server_time: '2026-12-02T00:00:00Z' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/admin/laboratories/lab-1/rotate-qr') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              lab_id: 'lab-1',
              lab_code: 'LAB-JAR',
              name: 'Lab Jaringan',
              room: 'Ruang A.02',
              status: 'ACTIVE',
              qr_version: 2,
              qr_payload: 'LABQR:v2:LAB-JAR:newtoken',
              qr_rotated_at: '2026-12-02T05:00:00Z',
            },
            meta: { request_id: 'req-3', server_time: '2026-12-02T05:00:00Z' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/v1/admin/logbooks/lb-1/audio') {
        return new Response(new Uint8Array([0, 1, 2, 3]), {
          status: 200,
          headers: {
            'Content-Type': 'audio/mp4',
            'X-Audio-Sha256': 'abc123',
          },
        });
      }

      return new Response(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'Not found', retryable: false } }), {
        status: 404,
      });
    }) as typeof fetch;

    const client = createLiveApiClient('');
    const loginRes = await client.login('admin@lab.ac.id', 'secret123');
    expect(loginRes.user.role).toBe('ADMIN');

    const me = await client.getMe();
    expect(me.nim).toBe('ADMIN001');

    const rotated = await client.rotateLaboratoryQr('lab-1');
    expect(rotated.qr_version).toBe(2);

    const audio = await client.fetchLogbookAudioBlob('lb-1');
    expect(audio.contentType).toBe('audio/mp4');
    expect(audio.sha256).toBe('abc123');

    expect(calls[0]).toEqual({ url: '/api/v1/auth/login', method: 'POST', auth: undefined });
    expect(calls[1]).toEqual({ url: '/api/v1/me', method: 'GET', auth: 'Bearer jwt-access-1' });
    expect(calls[2]).toEqual({
      url: '/api/v1/admin/laboratories/lab-1/rotate-qr',
      method: 'POST',
      auth: 'Bearer jwt-access-1',
    });
    expect(calls[3]).toEqual({
      url: '/api/v1/admin/logbooks/lb-1/audio',
      method: 'GET',
      auth: 'Bearer jwt-access-1',
    });
  });
});
