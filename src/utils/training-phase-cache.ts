/**
 * Persist TrainerRoad training-phase markers (Base, Build, Specialty,
 * Recovery Week) seen on the iCal feed so they survive the feed's ~3-4 week
 * lookback window. Without this, once an active phase's start marker rolls
 * out of the feed we lose the anchor needed to compute "you are currently in
 * week N of <phase>".
 *
 * Markers are stored as a single JSON array under a fixed key. The data is
 * tiny (a handful of entries per year), so the read-modify-write cost is
 * negligible. When Redis is unavailable, loadMarkers returns an empty list
 * and rememberMarkers is a no-op — callers fall back to live-feed-only
 * behavior.
 */

import { isRedisAvailable, redisGetJson, redisSetJson } from './redis.js';

export const TRAINING_PHASE_NAMES = [
  'Base',
  'Build',
  'Specialty',
  'Recovery Week',
] as const;

export type TrainingPhaseName = (typeof TRAINING_PHASE_NAMES)[number];

export interface CachedPhaseMarker {
  /** Local YYYY-MM-DD date the phase starts */
  date: string;
  name: TrainingPhaseName;
}

const KEY = 'domestique:training-phase-markers:v1';

/**
 * The cache key for one athlete's markers. Without a scope (the owner) it's
 * the original key, so the owner's cached history is kept.
 */
export function markersKey(scope?: string): string {
  return scope ? `${KEY}:${scope}` : KEY;
}
const TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year

/**
 * Read all cached markers, sorted ascending by date. Returns an empty array
 * when Redis is not configured or unreachable.
 */
export async function loadMarkers(scope?: string): Promise<CachedPhaseMarker[]> {
  if (!(await isRedisAvailable())) return [];
  const cached = await redisGetJson<CachedPhaseMarker[]>(markersKey(scope));
  if (!Array.isArray(cached)) return [];
  return [...cached].sort((a, b) => a.date.localeCompare(b.date));
}

/** Inclusive YYYY-MM-DD span of dates the live iCal feed currently covers. */
export interface FeedWindow {
  start: string;
  end: string;
}

/**
 * True when `date` falls inside the live feed's window. A cached marker in
 * that span that the feed no longer contains was moved or deleted in
 * TrainerRoad and must be dropped.
 */
export function isWithinFeedWindow(date: string, window: FeedWindow | null): boolean {
  return window !== null && date >= window.start && date <= window.end;
}

/**
 * Merge `seen` markers into the cache, deduping by date (later writes win
 * on conflict so a marker edited in TR can overwrite the cached entry), and
 * refresh the TTL. When `window` is given, cached markers inside it are
 * replaced wholesale by `seen` — the live feed is authoritative there, so a
 * marker moved or deleted in TR stops being reported. No-op when Redis is not
 * configured or unreachable.
 */
export async function rememberMarkers(
  seen: CachedPhaseMarker[],
  window: FeedWindow | null = null,
  scope?: string
): Promise<void> {
  if (seen.length === 0 && window === null) return;
  if (!(await isRedisAvailable())) return;

  const existing = (await redisGetJson<CachedPhaseMarker[]>(markersKey(scope))) ?? [];
  const byDate = new Map<string, CachedPhaseMarker>();
  for (const m of existing) {
    if (!isWithinFeedWindow(m.date, window)) byDate.set(m.date, m);
  }
  for (const m of seen) byDate.set(m.date, m);
  if (byDate.size === 0 && existing.length === 0) return;

  const merged = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  await redisSetJson(markersKey(scope), merged, TTL_SECONDS);
}

/**
 * Test-only: Redis key for the cache. Exposed so tests can clear it.
 * @internal
 */
export const _CACHE_KEY_FOR_TESTING = KEY;
