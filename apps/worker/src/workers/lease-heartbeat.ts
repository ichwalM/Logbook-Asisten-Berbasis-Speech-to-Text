import type { Logger } from '../logger.js';

export interface LeaseHeartbeatHandle {
  readonly signal: AbortSignal;
  readonly leaseLost: () => boolean;
  stop(): void;
}

export function startLeaseHeartbeat(params: {
  jobId: string;
  jobKind: 'stt' | 'replication';
  intervalSec: number;
  renew: () => Promise<boolean>;
  logger: Logger;
  onLeaseLost?: () => void;
}): LeaseHeartbeatHandle {
  const controller = new AbortController();
  let stopped = false;
  let lost = false;

  const timer = setInterval(() => {
    if (stopped || lost) return;
    void params
      .renew()
      .then((renewed) => {
        if (stopped) return;
        if (!renewed) {
          lost = true;
          params.logger.warn('lease_heartbeat_lost', {
            job_id: params.jobId,
            job_kind: params.jobKind,
          });
          params.onLeaseLost?.();
          controller.abort();
          clearInterval(timer);
        }
      })
      .catch((err) => {
        if (stopped) return;
        params.logger.warn('lease_heartbeat_error', {
          job_id: params.jobId,
          job_kind: params.jobKind,
          error: err,
        });
      });
  }, params.intervalSec * 1000);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    signal: controller.signal,
    leaseLost: () => lost,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
