import { normalizeRole } from '../src/auth/auth.guards';
import { TokenService } from '../src/auth/token.service';
import { loadConfig } from '../src/common/config';
import { AppError } from '../src/common/envelope';
import {
  computePayloadFingerprint,
  generateUuidV7,
  getWitaBusinessDate,
  sha256Hex,
} from '../src/common/uuid';
import { resolveAudioFormat } from '../src/logbooks/logbooks.service';

describe('Core utilities, auth tokens, and audio format validation', () => {
  const config = loadConfig();
  const tokenService = new TokenService(config);

  it('generates valid unique RFC 9562 UUIDv7 identifiers', () => {
    const a = generateUuidV7();
    const b = generateUuidV7();
    const uuidV7Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(a).toMatch(uuidV7Regex);
    expect(b).toMatch(uuidV7Regex);
    expect(a).not.toEqual(b);
  });

  it('computes deterministic payload fingerprints regardless of key order', () => {
    const f1 = computePayloadFingerprint({ b: 2, a: 'hello', nested: { y: true, x: 1 } });
    const f2 = computePayloadFingerprint({ nested: { x: 1, y: true }, a: 'hello', b: 2 });
    const f3 = computePayloadFingerprint({ b: 3, a: 'hello', nested: { y: true, x: 1 } });
    expect(f1).toEqual(f2);
    expect(f1).not.toEqual(f3);
    expect(sha256Hex('abc')).toHaveLength(64);
  });

  it('computes WITA (UTC+8) business date accurately across midnight boundary', () => {
    // 2026-12-02 17:30 UTC is 2026-12-03 01:30 WITA
    const date = new Date('2026-12-02T17:30:00.000Z');
    expect(getWitaBusinessDate(date)).toBe('2026-12-03');
    // 2026-12-02 15:59 UTC is 2026-12-02 23:59 WITA
    expect(getWitaBusinessDate(new Date('2026-12-02T15:59:00.000Z'))).toBe('2026-12-02');
  });

  it('resolves Flutter M4A uploads (including application/octet-stream) and rejects invalid formats', () => {
    expect(resolveAudioFormat('application/octet-stream', 'logbook_123.m4a')).toEqual({
      ext: 'm4a',
      mime: 'audio/mp4',
    });
    expect(resolveAudioFormat('audio/x-m4a', 'rec.m4a')).toEqual({
      ext: 'm4a',
      mime: 'audio/mp4',
    });
    expect(resolveAudioFormat('audio/wav', 'clip.wav')).toEqual({
      ext: 'wav',
      mime: 'audio/wav',
    });

    expect(() => resolveAudioFormat('application/pdf', 'doc.pdf')).toThrow(AppError);
  });

  it('normalizes ASSISTANT / ASISTEN / ADMIN roles properly', () => {
    expect(normalizeRole('ADMIN')).toBe('ADMIN');
    expect(normalizeRole('ASSISTANT')).toBe('ASSISTANT');
    expect(normalizeRole('ASISTEN')).toBe('ASSISTANT');
    expect(normalizeRole('asisten')).toBe('ASSISTANT');
    expect(() => normalizeRole('SUPERUSER')).toThrow(AppError);
  });

  it('hashes/verifies passwords and signs/verifies access & refresh JWTs', async () => {
    const hash = await tokenService.hashPassword('Asisten1234!');
    expect(await tokenService.verifyPassword('Asisten1234!', hash)).toBe(true);
    expect(await tokenService.verifyPassword('WrongPass!', hash)).toBe(false);

    const access = tokenService.signAccessToken({
      sub: 'user-1',
      nim: '24061001',
      email: 'dinda@lab.example.edu',
      role: 'ASSISTANT',
      full_name: 'Dinda Pratiwi',
    });
    const decodedAccess = tokenService.verifyAccessToken(access);
    expect(decodedAccess.sub).toBe('user-1');
    expect(decodedAccess.role).toBe('ASSISTANT');

    const refresh = tokenService.signRefreshToken('user-1', 'sess-1');
    const decodedRefresh = tokenService.verifyRefreshToken(refresh);
    expect(decodedRefresh.jti).toBe('sess-1');

    // Access token cannot be used as refresh token
    expect(() => tokenService.verifyRefreshToken(access)).toThrow(AppError);
  });
});
