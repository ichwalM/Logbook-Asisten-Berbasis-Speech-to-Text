import type { Logger } from '../logger.js';
import type {
  AudioFilePayload,
  RouterEndpointConfig,
  RouterId,
  RouterMode,
  RouterProviderAdapter,
  SttPipelineResult,
} from '../types.js';
import { NineRouterMockAdapter } from './router-mock.js';
import { NineRouterHttpAdapter, isFailoverEligibleError } from './router-provider.js';

export function createRouterAdapter(
  config: RouterEndpointConfig,
): RouterProviderAdapter | null {
  if (config.mode === 'disabled') {
    return null;
  }
  if (config.mode === 'mock') {
    return new NineRouterMockAdapter(config);
  }
  return new NineRouterHttpAdapter(config);
}

export class DualRouterPipeline {
  private readonly primary: RouterProviderAdapter;
  private readonly secondary: RouterProviderAdapter | null;
  private readonly secondaryId: RouterId;

  constructor(
    private readonly primaryRouterId: RouterId,
    routerA: RouterProviderAdapter | null,
    routerB: RouterProviderAdapter | null,
    private readonly logger: Logger,
  ) {
    const preferred = primaryRouterId === 'A' ? routerA : routerB;
    const alternate = primaryRouterId === 'A' ? routerB : routerA;

    if (preferred) {
      this.primary = preferred;
      this.secondary = alternate;
      this.secondaryId = preferred.id === 'A' ? 'B' : 'A';
    } else if (alternate) {
      this.primary = alternate;
      this.secondary = null;
      this.secondaryId = alternate.id === 'A' ? 'B' : 'A';
    } else {
      throw new Error('Cannot initialize DualRouterPipeline: both Router A and Router B are disabled');
    }
  }

  getRouterSummary(): {
    primaryRouter: RouterId;
    primaryMode: RouterMode;
    secondaryRouter: RouterId;
    secondaryMode: RouterMode;
  } {
    return {
      primaryRouter: this.primary.id,
      primaryMode: this.primary.mode,
      secondaryRouter: this.secondaryId,
      secondaryMode: this.secondary ? this.secondary.mode : 'disabled',
    };
  }

  async processAudio(
    audio: AudioFilePayload,
    context: { jobId: string; logbookId: string },
    signal?: AbortSignal,
  ): Promise<SttPipelineResult> {
    let failoverUsed = false;

    const sttOutcome = await this.executeWithFailover(
      'STT',
      (adapter) => adapter.transcribe(audio, signal),
      context,
    );
    if (sttOutcome.failedOver) {
      failoverUsed = true;
    }

    const formatOutcome = await this.executeWithFailover(
      'FORMAT',
      (adapter) => adapter.formatLogbook(sttOutcome.result.rawTranscript, signal),
      context,
    );
    if (formatOutcome.failedOver) {
      failoverUsed = true;
    }

    return {
      rawTranscript: sttOutcome.result.rawTranscript,
      formattedContent: formatOutcome.result.formattedContent,
      structured: formatOutcome.result.structured,
      sttProvider: sttOutcome.result.provider,
      formatterProvider: formatOutcome.result.provider,
      failoverUsed,
      sttFailoverUsed: sttOutcome.failedOver,
      formatterFailoverUsed: formatOutcome.failedOver,
      sttLatencyMs: sttOutcome.result.latencyMs,
      formatLatencyMs: formatOutcome.result.latencyMs,
    };
  }

  private async executeWithFailover<T>(
    stage: 'STT' | 'FORMAT',
    fn: (adapter: RouterProviderAdapter) => Promise<T>,
    context: { jobId: string; logbookId: string },
  ): Promise<{ result: T; failedOver: boolean }> {
    try {
      const result = await fn(this.primary);
      return { result, failedOver: false };
    } catch (primaryErr) {
      if (!isFailoverEligibleError(primaryErr)) {
        this.logger.warn('router_non_retryable_error', {
          job_id: context.jobId,
          logbook_id: context.logbookId,
          stage,
          router_id: this.primary.id,
          router_mode: this.primary.mode,
          error: primaryErr,
        });
        throw primaryErr;
      }

      if (!this.secondary) {
        this.logger.warn('router_failover_skipped_secondary_disabled', {
          job_id: context.jobId,
          logbook_id: context.logbookId,
          stage,
          from_router: this.primary.id,
          from_mode: this.primary.mode,
          disabled_router: this.secondaryId,
          reason: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        });
        throw primaryErr;
      }

      this.logger.warn('router_failover_triggered', {
        job_id: context.jobId,
        logbook_id: context.logbookId,
        stage,
        from_router: this.primary.id,
        from_mode: this.primary.mode,
        to_router: this.secondary.id,
        to_mode: this.secondary.mode,
        reason: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
      });

      const result = await fn(this.secondary);
      this.logger.info('router_failover_succeeded', {
        job_id: context.jobId,
        logbook_id: context.logbookId,
        stage,
        active_router: this.secondary.id,
        active_mode: this.secondary.mode,
      });

      return { result, failedOver: true };
    }
  }
}
