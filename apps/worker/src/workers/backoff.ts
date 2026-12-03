export function computeBackoffDelaySec(
  attempts: number,
  baseBackoffSec: number,
  maxBackoffSec: number,
  randomFn: () => number = Math.random,
): number {
  const exponent = Math.max(0, attempts - 1);
  const exponential = Math.min(maxBackoffSec, baseBackoffSec * Math.pow(2, exponent));
  const jitter = Math.floor(exponential * 0.2 * randomFn());
  return Math.max(1, Math.min(maxBackoffSec, Math.floor(exponential + jitter)));
}
