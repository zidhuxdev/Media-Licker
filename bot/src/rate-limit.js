/**
 * Sliding-window rate limiter with bounded memory (auto-pruning stale buckets).
 */
export function createRateLimiter({ windowMs = 60_000, max = 20 } = {}) {
  const buckets = new Map();
  let lastPrune = Date.now();

  function prune(now) {
    if (now - lastPrune < windowMs && buckets.size < 1000) return;
    lastPrune = now;
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) buckets.delete(key);
      else buckets.set(key, fresh);
    }
  }

  return {
    check(key) {
      const now = Date.now();
      prune(now);
      const cutoff = now - windowMs;
      const prev = buckets.get(key) || [];
      const hits = prev.filter((t) => t > cutoff);
      if (hits.length >= max) {
        const retryAfterMs = Math.max(1000, hits[0] + windowMs - now);
        buckets.set(key, hits);
        return { allowed: false, remaining: 0, retryAfterMs };
      }
      hits.push(now);
      buckets.set(key, hits);
      return { allowed: true, remaining: Math.max(0, max - hits.length), retryAfterMs: 0 };
    },
  };
}
