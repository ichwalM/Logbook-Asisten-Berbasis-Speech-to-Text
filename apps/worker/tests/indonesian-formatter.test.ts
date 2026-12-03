import { describe, expect, it } from 'vitest';
import {
  INDONESIAN_LOGBOOK_SYSTEM_PROMPT,
  NOT_MENTIONED_ID,
  buildDeterministicIndonesianLogbook,
  parseAndValidateFormattedResponse,
} from '../src/providers/indonesian-formatter.js';

describe('Indonesian Logbook Formatter', () => {
  it('enforces anti-hallucination and "tidak disebutkan" instructions in system prompt', () => {
    expect(INDONESIAN_LOGBOOK_SYSTEM_PROMPT).toContain('tidak disebutkan');
    expect(INDONESIAN_LOGBOOK_SYSTEM_PROMPT).toContain('kegiatan');
    expect(INDONESIAN_LOGBOOK_SYSTEM_PROMPT).toContain('kendala');
    expect(INDONESIAN_LOGBOOK_SYSTEM_PROMPT).toContain('tindakan');
    expect(INDONESIAN_LOGBOOK_SYSTEM_PROMPT).toContain('DILARANG');
  });

  it('parses fenced JSON and defaults omitted kendala/tindakan to "tidak disebutkan"', () => {
    const rawLlm = [
      '```json',
      JSON.stringify({
        kegiatan: 'Membantu praktikum basis data di laboratorium.',
        kendala: '',
        tindakan: null,
        ringkasan: 'Praktikum basis data berjalan tertib.',
      }),
      '```',
    ].join('\n');

    const { structured, formattedContent } = parseAndValidateFormattedResponse(
      rawLlm,
      'Membantu praktikum basis data di laboratorium.',
    );

    expect(structured.kegiatan).toBe('Membantu praktikum basis data di laboratorium.');
    expect(structured.kendala).toBe(NOT_MENTIONED_ID);
    expect(structured.tindakan).toBe(NOT_MENTIONED_ID);
    expect(structured.ringkasan).toBe('Praktikum basis data berjalan tertib.');
    expect(formattedContent).toContain('Kegiatan: Membantu praktikum basis data di laboratorium.');
    expect(formattedContent).toContain('Kendala: tidak disebutkan');
    expect(formattedContent).toContain('Tindakan: tidak disebutkan');
  });

  it('preserves clean plain formatted Indonesian text when router returns non-JSON text', () => {
    const plain =
      'Kegiatan Asistensi Laboratorium:\n- Mendampingi praktikum Sistem Terdistribusi.\n- Status: Lancar.';
    const { formattedContent } = parseAndValidateFormattedResponse(
      plain,
      'Mendampingi praktikum Sistem Terdistribusi.',
    );
    expect(formattedContent).toBe(plain);
  });

  it('builds deterministic structured Indonesian logbook for mock mode', () => {
    const noIssue = buildDeterministicIndonesianLogbook(
      'Mendampingi praktikum pemrograman web sesi pagi.',
    );
    expect(noIssue.structured.kendala).toBe(NOT_MENTIONED_ID);
    expect(noIssue.structured.tindakan).toBe(NOT_MENTIONED_ID);

    const withIssue = buildDeterministicIndonesianLogbook(
      'Mendampingi praktikum jaringan, terdapat kendala kabel rusak dan sudah diperbaiki.',
    );
    expect(withIssue.structured.kendala).not.toBe(NOT_MENTIONED_ID);
    expect(withIssue.structured.tindakan).not.toBe(NOT_MENTIONED_ID);
  });
});
