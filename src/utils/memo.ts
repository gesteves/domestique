import { runDetached } from './cancellation.js';

/**
 * Wrap an async fetcher with a cache plus single-flight.
 *
 * - First caller triggers the fetch.
 * - Concurrent callers share the in-flight promise (no thundering herd), so
 *   it runs to the end even if the call that started it is cancelled.
 * - Once resolved, subsequent calls return the cached value until `ttlMs`
 *   elapses (or forever when `ttlMs` is omitted); the next call after expiry
 *   refetches.
 * - If the fetch rejects, the cache is NOT populated; the next call retries.
 *
 * Note that clients holding these caches outlive a request (each athlete's
 * ToolRegistry is cached across requests, see users/registry-cache.ts), so
 * anything the athlete can edit — FTP, zones, timezone, unit preferences —
 * should pass a TTL so edits are picked up without a restart.
 */
export function memoize<T>(fetcher: () => Promise<T>, ttlMs?: number): () => Promise<T> {
  let cached: { value: T; expiresAt: number } | null = null;
  let inFlight: Promise<T> | null = null;

  return async () => {
    if (cached && Date.now() < cached.expiresAt) return cached.value;
    if (inFlight) return inFlight;
    inFlight = runDetached(fetcher)
      .then((value) => {
        cached = { value, expiresAt: ttlMs === undefined ? Infinity : Date.now() + ttlMs };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
}

/** Most entries a keyed cache holds; the oldest goes first. */
const MAX_KEYS = 200;

/**
 * {@link memoize} for a fetcher that takes arguments: one cached value per
 * distinct arguments, with the same single-flight and error handling.
 */
export function memoizeByArgs<A extends Array<string | number | undefined>, T>(
  fetcher: (...args: A) => Promise<T>,
  ttlMs: number
): (...args: A) => Promise<T> {
  const byKey = new Map<string, () => Promise<T>>();
  return (...args) => {
    const key = JSON.stringify(args);
    let read = byKey.get(key);
    if (!read) {
      read = memoize(() => fetcher(...args), ttlMs);
      byKey.set(key, read);
      if (byKey.size > MAX_KEYS) byKey.delete(byKey.keys().next().value!);
    }
    return read();
  };
}
