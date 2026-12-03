import { DEFAULT_HTTP_USER_AGENT } from '../config.js';
import type {
  AudioFilePayload,
  FormatLogbookResult,
  RouterEndpointConfig,
  RouterId,
  RouterProviderAdapter,
  TranscribeResult,
} from '../types.js';
import {
  INDONESIAN_LOGBOOK_SYSTEM_PROMPT,
  buildFormatterUserPrompt,
  parseAndValidateFormattedResponse,
} from './indonesian-formatter.js';

export type ProviderErrorKind =
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'NETWORK_ERROR'
  | 'CLIENT_ERROR'
  | 'INVALID_AUDIO'
  | 'INVALID_RESPONSE';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly statusCode?: number;
  readonly routerId: RouterId;

  constructor(params: {
    message: string;
    kind: ProviderErrorKind;
    retryable: boolean;
    routerId: RouterId;
    statusCode?: number;
    cause?: unknown;
  }) {
    super(params.message, { cause: params.cause });
    this.name = 'ProviderError';
    this.kind = params.kind;
    this.retryable = params.retryable;
    this.statusCode = params.statusCode;
    this.routerId = params.routerId;
  }
}

export function isFailoverEligibleError(err: unknown): boolean {
  if (err instanceof ProviderError) {
    return (
      err.retryable ||
      err.kind === 'TIMEOUT' ||
      err.kind === 'RATE_LIMITED' ||
      err.kind === 'SERVER_ERROR' ||
      err.kind === 'NETWORK_ERROR'
    );
  }
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return true;
  }
  return false;
}

export function normalizeAudioMetadata(audio: AudioFilePayload): {
  filename: string;
  mimeType: string;
} {
  const rawMime = (audio.contentType || 'audio/mp4').split(';')[0]!.trim().toLowerCase();
  const rawName = (audio.filename || 'logbook_audio.m4a').trim();

  if (rawMime === 'audio/m4a' || rawMime === 'audio/x-m4a' || rawMime === 'audio/mp4') {
    const filename = rawName.toLowerCase().endsWith('.m4a') ? rawName : `${rawName}.m4a`;
    return { filename, mimeType: 'audio/mp4' };
  }
  if (rawMime === 'audio/wav' || rawMime === 'audio/x-wav') {
    const filename = rawName.toLowerCase().endsWith('.wav') ? rawName : `${rawName}.wav`;
    return { filename, mimeType: 'audio/wav' };
  }
  if (rawMime === 'audio/webm') {
    const filename = rawName.toLowerCase().endsWith('.webm') ? rawName : `${rawName}.webm`;
    return { filename, mimeType: 'audio/webm' };
  }
  if (rawMime === 'audio/mpeg' || rawMime === 'audio/mp3') {
    const filename = rawName.toLowerCase().endsWith('.mp3') ? rawName : `${rawName}.mp3`;
    return { filename, mimeType: 'audio/mpeg' };
  }
  if (rawMime === 'audio/ogg') {
    const filename = rawName.toLowerCase().endsWith('.ogg') ? rawName : `${rawName}.ogg`;
    return { filename, mimeType: 'audio/ogg' };
  }

  return {
    filename: rawName || 'logbook_audio.m4a',
    mimeType: rawMime || 'audio/mp4',
  };
}

function extractMessageContentText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.join('');
  }
  return '';
}

export function extractChatCompletionContent(
  rawBody: string,
  contentType: string,
  routerId: RouterId,
): string {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    throw new ProviderError({
      message: `9Router ${routerId} formatter returned empty response body`,
      kind: 'INVALID_RESPONSE',
      retryable: true,
      routerId,
    });
  }

  const looksLikeSse =
    contentType.toLowerCase().includes('text/event-stream') ||
    trimmed.startsWith('data:') ||
    /\r?\ndata:\s*/.test(trimmed);

  if (looksLikeSse) {
    const chunks: string[] = [];
    let streamError: string | null = null;
    let parsedAnyChunk = false;

    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':') || !line.startsWith('data:')) {
        continue;
      }
      const dataStr = line.slice('data:'.length).trim();
      if (!dataStr || dataStr === '[DONE]') {
        continue;
      }

      let chunkJson: {
        error?: { message?: unknown };
        choices?: Array<{
          delta?: { content?: unknown };
          message?: { content?: unknown };
          text?: unknown;
        }>;
      };
      try {
        chunkJson = JSON.parse(dataStr) as typeof chunkJson;
      } catch {
        // Ignore truncated trailing SSE line if earlier chunks already succeeded; check at end.
        continue;
      }

      parsedAnyChunk = true;
      if (chunkJson.error) {
        streamError =
          typeof chunkJson.error.message === 'string'
            ? chunkJson.error.message
            : 'SSE upstream error chunk';
        continue;
      }

      const choice = chunkJson.choices?.[0];
      if (!choice) continue;

      const deltaText = extractMessageContentText(choice.delta?.content);
      const messageText = extractMessageContentText(choice.message?.content);
      const plainText = typeof choice.text === 'string' ? choice.text : '';
      const piece = deltaText || messageText || plainText;
      if (piece) {
        chunks.push(piece);
      }
    }

    const assembled = chunks.join('').trim();
    if (assembled.length > 0) {
      return assembled;
    }

    if (streamError) {
      throw new ProviderError({
        message: `9Router ${routerId} formatter SSE error: ${streamError}`,
        kind: 'SERVER_ERROR',
        retryable: true,
        routerId,
      });
    }

    throw new ProviderError({
      message: parsedAnyChunk
        ? `9Router ${routerId} formatter SSE stream contained no assistant content`
        : `9Router ${routerId} formatter returned unparseable SSE stream`,
      kind: 'INVALID_RESPONSE',
      retryable: true,
      routerId,
    });
  }

  let json: {
    error?: { message?: unknown };
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
  };
  try {
    json = JSON.parse(trimmed) as typeof json;
  } catch (err) {
    throw new ProviderError({
      message: `9Router ${routerId} formatter returned invalid JSON response`,
      kind: 'INVALID_RESPONSE',
      retryable: true,
      routerId,
      cause: err,
    });
  }

  if (json.error && (!json.choices || json.choices.length === 0)) {
    const errMsg =
      typeof json.error.message === 'string' ? json.error.message : 'Upstream error payload';
    throw new ProviderError({
      message: `9Router ${routerId} formatter upstream error: ${errMsg}`,
      kind: 'SERVER_ERROR',
      retryable: true,
      routerId,
    });
  }

  const choice = json.choices?.[0];
  const content =
    extractMessageContentText(choice?.message?.content) ||
    (typeof choice?.text === 'string' ? choice.text : '');

  if (content.trim().length === 0) {
    throw new ProviderError({
      message: `9Router ${routerId} formatter returned empty choice content`,
      kind: 'INVALID_RESPONSE',
      retryable: true,
      routerId,
    });
  }

  return content.trim();
}

export type FetchLike = typeof fetch;

export class NineRouterHttpAdapter implements RouterProviderAdapter {
  readonly id: RouterId;
  readonly mode = 'live' as const;
  readonly sttModel: string;
  readonly formatModel: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly sttTimeoutMs: number;
  private readonly formatTimeoutMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: RouterEndpointConfig, fetchImpl: FetchLike = fetch) {
    this.id = config.id;
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
    this.sttModel = config.sttModel;
    this.formatModel = config.formatModel;
    this.sttTimeoutMs = config.sttTimeoutMs;
    this.formatTimeoutMs = config.formatTimeoutMs;
    this.userAgent = (config.userAgent || DEFAULT_HTTP_USER_AGENT).trim() || DEFAULT_HTTP_USER_AGENT;
    this.fetchImpl = fetchImpl;
  }

  private get providerTag(): string {
    return this.id === 'A' ? 'router_a' : 'router_b';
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
    const { filename, mimeType } = normalizeAudioMetadata(audio);
    const form = new FormData();
    const blob = new Blob([new Uint8Array(audio.buffer)], { type: mimeType });
    form.append('file', blob, filename);
    form.append('model', this.sttModel);
    form.append('language', 'id');
    form.append('response_format', 'json');

    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const { response, rawBody } = await this.requestTextWithTimeout(
      `${this.baseUrl}/audio/transcriptions`,
      {
        method: 'POST',
        headers,
        body: form,
      },
      this.sttTimeoutMs,
      signal,
    );

    this.assertResponseOk(response, rawBody, 'STT');

    const contentType = response.headers.get('content-type') ?? '';
    const trimmed = rawBody.trim();
    let rawTranscript = '';

    if (contentType.toLowerCase().includes('application/json') || trimmed.startsWith('{')) {
      let json: { text?: unknown; error?: { message?: unknown } };
      try {
        json = JSON.parse(trimmed) as typeof json;
      } catch (err) {
        throw new ProviderError({
          message: `9Router ${this.id} STT returned invalid JSON`,
          kind: 'INVALID_RESPONSE',
          retryable: true,
          routerId: this.id,
          cause: err,
        });
      }

      if (json.error && json.text === undefined) {
        const errMsg = typeof json.error.message === 'string' ? json.error.message : 'STT error';
        throw new ProviderError({
          message: `9Router ${this.id} STT upstream error: ${errMsg}`,
          kind: 'SERVER_ERROR',
          retryable: true,
          routerId: this.id,
        });
      }

      if (typeof json.text !== 'string' || json.text.trim().length === 0) {
        throw new ProviderError({
          message: `9Router ${this.id} STT returned empty transcript JSON`,
          kind: 'INVALID_RESPONSE',
          retryable: true,
          routerId: this.id,
        });
      }
      rawTranscript = json.text.trim();
    } else {
      if (!trimmed) {
        throw new ProviderError({
          message: `9Router ${this.id} STT returned empty text response`,
          kind: 'INVALID_RESPONSE',
          retryable: true,
          routerId: this.id,
        });
      }
      rawTranscript = trimmed;
    }

    return {
      rawTranscript,
      provider: this.providerTag,
      routerId: this.id,
      mode: 'live',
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
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const body = JSON.stringify({
      model: this.formatModel,
      stream: false,
      temperature: 0.1,
      messages: [
        { role: 'system', content: INDONESIAN_LOGBOOK_SYSTEM_PROMPT },
        { role: 'user', content: buildFormatterUserPrompt(rawTranscript) },
      ],
    });

    const { response, rawBody } = await this.requestTextWithTimeout(
      `${this.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body,
      },
      this.formatTimeoutMs,
      signal,
    );

    this.assertResponseOk(response, rawBody, 'FORMAT');

    const contentType = response.headers.get('content-type') ?? '';
    const content = extractChatCompletionContent(rawBody, contentType, this.id);

    const { structured, formattedContent } = parseAndValidateFormattedResponse(
      content,
      rawTranscript,
    );

    return {
      formattedContent,
      structured,
      provider: this.providerTag,
      routerId: this.id,
      mode: 'live',
      model: this.formatModel,
      latencyMs: Date.now() - started,
    };
  }

  private async requestTextWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    parentSignal?: AbortSignal,
  ): Promise<{ response: Response; rawBody: string }> {
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onParentAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        clearTimeout(timer);
        throw new ProviderError({
          message: `9Router ${this.id} request cancelled`,
          kind: 'TIMEOUT',
          retryable: true,
          routerId: this.id,
        });
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      const response = await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
      const rawBody = await response.text();
      return { response, rawBody };
    } catch (err) {
      if (
        timedOut ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'))
      ) {
        throw new ProviderError({
          message: `9Router ${this.id} request timed out after ${timeoutMs}ms`,
          kind: 'TIMEOUT',
          retryable: true,
          routerId: this.id,
          cause: err,
        });
      }
      throw new ProviderError({
        message: `9Router ${this.id} network error: ${err instanceof Error ? err.message : String(err)}`,
        kind: 'NETWORK_ERROR',
        retryable: true,
        routerId: this.id,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    }
  }

  private assertResponseOk(
    response: Response,
    rawBody: string,
    stage: 'STT' | 'FORMAT',
  ): void {
    if (response.ok) return;

    const status = response.status;
    const bodySnippet = rawBody.slice(0, 200);

    if (status === 429) {
      throw new ProviderError({
        message: `9Router ${this.id} ${stage} rate limited (HTTP 429)`,
        kind: 'RATE_LIMITED',
        retryable: true,
        statusCode: status,
        routerId: this.id,
      });
    }

    if (status >= 500 || status === 408) {
      throw new ProviderError({
        message: `9Router ${this.id} ${stage} upstream error (HTTP ${status})`,
        kind: status === 408 ? 'TIMEOUT' : 'SERVER_ERROR',
        retryable: true,
        statusCode: status,
        routerId: this.id,
      });
    }

    throw new ProviderError({
      message: `9Router ${this.id} ${stage} rejected request (HTTP ${status}): ${bodySnippet}`,
      kind: status === 415 || status === 422 ? 'INVALID_AUDIO' : 'CLIENT_ERROR',
      retryable: false,
      statusCode: status,
      routerId: this.id,
    });
  }
}
