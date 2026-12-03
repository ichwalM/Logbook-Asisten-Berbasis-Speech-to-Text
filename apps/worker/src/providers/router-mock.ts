import { createHash } from 'node:crypto';
import type {
  AudioFilePayload,
  FormatLogbookResult,
  RouterEndpointConfig,
  RouterId,
  RouterProviderAdapter,
  TranscribeResult,
} from '../types.js';
import { buildDeterministicIndonesianLogbook } from './indonesian-formatter.js';
import { ProviderError, normalizeAudioMetadata } from './router-provider.js';

export interface MockRouterOptions {
  simulatedLatencyMs?: number;
  customTranscript?: string;
}

/**
 * Deterministic mock adapter for 9Router A or 9Router B.
 * Especially required for 9Router B while its real Indonesian STT model is pending staging confirmation,
 * and for deterministic local/CI tests.
 */
export class NineRouterMockAdapter implements RouterProviderAdapter {
  readonly id: RouterId;
  readonly mode = 'mock' as const;
  readonly sttModel: string;
  readonly formatModel: string;
  private readonly simulatedLatencyMs: number;
  private readonly customTranscript?: string;

  constructor(config: RouterEndpointConfig, options: MockRouterOptions = {}) {
    this.id = config.id;
    this.sttModel = `${config.sttModel || 'mock-stt-id'}`;
    this.formatModel = `${config.formatModel || 'mock-formatter-id'}`;
    this.simulatedLatencyMs = options.simulatedLatencyMs ?? 15;
    this.customTranscript = options.customTranscript;
  }

  private get providerTag(): string {
    return this.id === 'A' ? 'router_a_mock' : 'router_b_mock';
  }

  async transcribe(audio: AudioFilePayload, signal?: AbortSignal): Promise<TranscribeResult> {
    if (!audio.buffer || audio.buffer.byteLength === 0) {
      throw new ProviderError({
        message: 'Audio payload is empty',
        kind: 'INVALID_AUDIO',
        retryable: false,
        routerId: this.id,
      });
    }

    const started = Date.now();
    await this.delay(this.simulatedLatencyMs, signal);

    const { filename, mimeType } = normalizeAudioMetadata(audio);
    const shortHash = createHash('sha256').update(audio.buffer).digest('hex').slice(0, 8);

    const rawTranscript =
      this.customTranscript ??
      `Hari ini saya mendampingi praktikum jaringan komputer di laboratorium, memeriksa koneksi switch dan konfigurasi VLAN mahasiswa (${filename}, ${mimeType}, ref:${shortHash}). Terdapat kendala kabel UTP pada satu meja yang longgar dan sudah diperbaiki dengan mengganti konektor.`;

    return {
      rawTranscript,
      provider: this.providerTag,
      routerId: this.id,
      mode: 'mock',
      model: this.sttModel,
      language: 'id',
      latencyMs: Date.now() - started,
    };
  }

  async formatLogbook(rawTranscript: string, signal?: AbortSignal): Promise<FormatLogbookResult> {
    if (!rawTranscript || rawTranscript.trim().length === 0) {
      throw new ProviderError({
        message: 'Cannot format empty transcript',
        kind: 'CLIENT_ERROR',
        retryable: false,
        routerId: this.id,
      });
    }

    const started = Date.now();
    await this.delay(this.simulatedLatencyMs, signal);

    const { structured, formattedContent } = buildDeterministicIndonesianLogbook(rawTranscript);

    return {
      formattedContent,
      structured,
      provider: this.providerTag,
      routerId: this.id,
      mode: 'mock',
      model: this.formatModel,
      latencyMs: Date.now() - started,
    };
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(
          new ProviderError({
            message: `9Router ${this.id} mock request aborted`,
            kind: 'TIMEOUT',
            retryable: true,
            routerId: this.id,
          }),
        );
        return;
      }
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(
            new ProviderError({
              message: `9Router ${this.id} mock request aborted`,
              kind: 'TIMEOUT',
              retryable: true,
              routerId: this.id,
            }),
          );
        },
        { once: true },
      );
    });
  }
}
