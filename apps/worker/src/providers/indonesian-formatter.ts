import type { StructuredLogbook } from '../types.js';

export const NOT_MENTIONED_ID = 'tidak disebutkan';

export const INDONESIAN_LOGBOOK_SYSTEM_PROMPT = [
  'Anda adalah asisten perapi logbook kegiatan asisten laboratorium berbahasa Indonesia.',
  'Tugas Anda adalah merapikan transkrip suara bahasa Indonesia menjadi JSON terstruktur tanpa mengarang fakta baru.',
  'Aturan ketat:',
  '1. Ekstrak hanya informasi yang benar-benar disebutkan dalam transkrip: "kegiatan", "kendala", "tindakan", dan "ringkasan".',
  '2. Jika "kendala" atau "tindakan" tidak disebutkan di dalam transkrip, isi persis dengan "tidak disebutkan".',
  '3. DILARANG menambahkan fakta, nama laboratorium, tanggal, jam, jumlah mahasiswa, atau hasil yang tidak diucapkan di transkrip.',
  '4. Gunakan bahasa Indonesia baku, ringkas, dan jelas untuk kebutuhan logbook resmi.',
  '5. Kembalikan HANYA objek JSON valid tanpa markdown fence dengan format:',
  '{"kegiatan":"...","kendala":"...","tindakan":"...","ringkasan":"..."}',
].join('\n');

export function buildFormatterUserPrompt(rawTranscript: string): string {
  return [
    'Rapikan transkrip berikut menjadi JSON logbook asisten laboratorium sesuai aturan:',
    '---',
    rawTranscript.trim(),
    '---',
  ].join('\n');
}

function normalizeField(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  return cleaned.length > 0 ? cleaned : fallback;
}

function extractJsonBlock(rawResponse: string): string {
  const trimmed = rawResponse.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function renderFormattedLogbook(structured: StructuredLogbook): string {
  return [
    `Kegiatan: ${structured.kegiatan}`,
    `Kendala: ${structured.kendala}`,
    `Tindakan: ${structured.tindakan}`,
    `Ringkasan: ${structured.ringkasan}`,
  ].join('\n');
}

export function parseAndValidateFormattedResponse(
  rawLlmOutput: string,
  rawTranscript: string,
): { structured: StructuredLogbook; formattedContent: string } {
  const cleanedTranscript = rawTranscript.trim().replace(/\s+/g, ' ');
  const fallbackKegiatan = cleanedTranscript || NOT_MENTIONED_ID;

  try {
    const jsonText = extractJsonBlock(rawLlmOutput);
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Formatter output is not a JSON object');
    }

    const kegiatan = normalizeField(parsed.kegiatan, fallbackKegiatan);
    const kendala = normalizeField(parsed.kendala, NOT_MENTIONED_ID);
    const tindakan = normalizeField(parsed.tindakan, NOT_MENTIONED_ID);
    const ringkasan = normalizeField(parsed.ringkasan, kegiatan);

    const structured: StructuredLogbook = {
      kegiatan,
      kendala,
      tindakan,
      ringkasan,
    };

    return {
      structured,
      formattedContent: renderFormattedLogbook(structured),
    };
  } catch {
    // Graceful deterministic fallback if an LLM or mock router returns plain formatted text instead of JSON
    const plain = rawLlmOutput.trim();
    const structured: StructuredLogbook = {
      kegiatan: plain.length > 0 ? plain : fallbackKegiatan,
      kendala: NOT_MENTIONED_ID,
      tindakan: NOT_MENTIONED_ID,
      ringkasan: plain.length > 0 ? plain : fallbackKegiatan,
    };

    return {
      structured,
      formattedContent: plain.length > 0 ? plain : renderFormattedLogbook(structured),
    };
  }
}

export function buildDeterministicIndonesianLogbook(rawTranscript: string): {
  structured: StructuredLogbook;
  formattedContent: string;
} {
  const cleaned = rawTranscript.trim().replace(/\s+/g, ' ');
  const lower = cleaned.toLowerCase();

  const hasKendala = /(kendala|masalah|error|gagal|rusak|gangguan|putus|lambat)/i.test(lower);
  const hasTindakan = /(diperbaiki|diganti|restart|cek|dicek|konfigurasi|tindakan|solusi|selesai)/i.test(
    lower,
  );

  const structured: StructuredLogbook = {
    kegiatan: cleaned || NOT_MENTIONED_ID,
    kendala: hasKendala ? `Tercatat dalam transkrip: ${cleaned}` : NOT_MENTIONED_ID,
    tindakan: hasTindakan ? `Tindakan sesuai transkrip: ${cleaned}` : NOT_MENTIONED_ID,
    ringkasan: cleaned || NOT_MENTIONED_ID,
  };

  return {
    structured,
    formattedContent: renderFormattedLogbook(structured),
  };
}
