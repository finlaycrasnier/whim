// D1's free plan allows 100,000 rows written a day for the whole Cloudflare account: the connector, the collector and
// every load share it. Once it is used, every write throws until 00:00 UTC, with
// "D1_ERROR: Your account has exceeded D1's free tier daily row write limit". Reads still work.
// Paying is not an option, so the connector and the collector treat this error as "nothing can be saved today", not as
// a fault: the connector still answers from reads, and the collector stops early.

export const WRITE_LIMIT_RE = /daily row write limit/i;

// True when err is D1's error for the daily limit of rows written.
export function isWriteLimitError(err) {
  const message = err && typeof err.message === 'string' ? err.message : String(err ?? '');
  return WRITE_LIMIT_RE.test(message);
}
