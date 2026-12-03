import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApiBaseUrl } from '../api/client';
import { fetchPublicStatus, type PublicStatusSnapshot } from '../api/statusClient';
import {
  buildOperationalSummary,
  isSnapshotExpired,
  STATUS_POLL_INTERVAL_MS,
  type OperationalSummary,
} from '../utils/statusSummary';

export interface UseLiveStatusOptions {
  fetcher?: () => Promise<PublicStatusSnapshot>;
  pollIntervalMs?: number;
  initialSnapshot?: PublicStatusSnapshot | null;
  initialStale?: boolean;
  initialConsecutiveFailures?: number;
}

export interface LiveStatusState {
  snapshot: PublicStatusSnapshot | null;
  summary: OperationalSummary;
  isLoading: boolean;
  isRefreshing: boolean;
  isStale: boolean;
  staleReason: 'http_error' | 'expired' | null;
  consecutiveFailures: number;
  lastError: string | null;
  refreshNow: () => Promise<void>;
}

export function useLiveStatus(options: UseLiveStatusOptions = {}): LiveStatusState {
  const {
    fetcher,
    pollIntervalMs = STATUS_POLL_INTERVAL_MS,
    initialSnapshot = null,
    initialStale = false,
    initialConsecutiveFailures = initialStale ? 2 : 0,
  } = options;

  const [snapshot, setSnapshot] = useState<PublicStatusSnapshot | null>(initialSnapshot);
  const [isLoading, setIsLoading] = useState<boolean>(initialSnapshot === null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastFetchFailed, setLastFetchFailed] = useState<boolean>(initialStale);
  const [consecutiveFailures, setConsecutiveFailures] = useState<number>(initialConsecutiveFailures);
  const [lastError, setLastError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  const loadStatus = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setIsRefreshing(true);

    try {
      const next = fetcher ? await fetcher() : await fetchPublicStatus(getApiBaseUrl());
      if (!mountedRef.current) return;
      setSnapshot(next);
      setLastFetchFailed(false);
      setConsecutiveFailures(0);
      setLastError(null);
      setNowMs(Date.now());
    } catch (err) {
      if (!mountedRef.current) return;
      setLastFetchFailed(true);
      setConsecutiveFailures((prev) => prev + 1);
      setLastError(err instanceof Error ? err.message : 'Gagal menghubungi /status/v1');
      setNowMs(Date.now());
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [fetcher]);

  useEffect(() => {
    mountedRef.current = true;
    if (initialSnapshot === null) {
      void loadStatus();
    }

    if (pollIntervalMs <= 0) {
      return () => {
        mountedRef.current = false;
      };
    }

    const pollTimer = window.setInterval(() => {
      void loadStatus();
    }, pollIntervalMs);

    const clockTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 5_000);

    return () => {
      mountedRef.current = false;
      window.clearInterval(pollTimer);
      window.clearInterval(clockTimer);
    };
  }, [loadStatus, pollIntervalMs, initialSnapshot]);

  const expired = useMemo(
    () => isSnapshotExpired(snapshot?.updatedAt, nowMs),
    [snapshot?.updatedAt, nowMs],
  );

  const isStale = snapshot !== null && (lastFetchFailed || expired);
  const staleReason: 'http_error' | 'expired' | null = !isStale
    ? null
    : lastFetchFailed
      ? 'http_error'
      : 'expired';

  const summary = useMemo(() => buildOperationalSummary(snapshot), [snapshot]);

  return {
    snapshot,
    summary,
    isLoading,
    isRefreshing,
    isStale,
    staleReason,
    consecutiveFailures,
    lastError,
    refreshNow: loadStatus,
  };
}
