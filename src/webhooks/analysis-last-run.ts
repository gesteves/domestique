import { getRedisClient } from '../utils/redis.js';
import { logWarn } from '../utils/logger.js';

/** The latest attempt to start an athlete's workout analysis routine, shown on their settings page. */
export interface AnalysisRun {
  /** The Intervals.icu activity the routine was fired for. */
  activityId: string;
  /** When, as an ISO 8601 timestamp. */
  at: string;
  /**
   * `started`: the routine accepted the run. `rejected`: it refused it for
   * good (bad token, routine gone). `failed`: it didn't answer, or answered
   * with an error a retry might fix; Domestique retries until `retryUntil`.
   */
  outcome: 'started' | 'rejected' | 'failed';
  /** The HTTP status of a rejection or failure; none for a timeout or network error. */
  status?: number;
  /** For `failed`: when Domestique stops retrying, as an ISO 8601 timestamp. */
  retryUntil?: string;
}

const OUTCOMES: ReadonlySet<string> = new Set(['started', 'rejected', 'failed']);

/** Kept long enough to cover a long break from training. */
const TTL_SECONDS = 90 * 24 * 60 * 60;

/**
 * Redis key of an athlete's latest analysis run, namespaced by
 * `redisScope(principal)`: none for the owner.
 */
export function analysisRunKey(scope?: string): string {
  return scope ? `workout_analysis:last:${scope}` : 'workout_analysis:last';
}

/** Record an athlete's latest analysis run. Best-effort: a failure is logged, never thrown. */
export async function recordAnalysisRun(scope: string | undefined, run: AnalysisRun): Promise<void> {
  try {
    const redis = await getRedisClient();
    await redis?.set(analysisRunKey(scope), JSON.stringify(run), { expiration: { type: 'EX', value: TTL_SECONDS } });
  } catch (error) {
    logWarn('WorkoutAnalysis', 'Failed to record the latest analysis run', error);
  }
}

/** An athlete's latest analysis run, or null when there's none (or no Redis). */
export async function lastAnalysisRun(scope: string | undefined): Promise<AnalysisRun | null> {
  try {
    const redis = await getRedisClient();
    const raw = await redis?.get(analysisRunKey(scope));
    if (!raw) return null;
    const run = JSON.parse(raw) as Partial<AnalysisRun>;
    if (typeof run.activityId !== 'string' || typeof run.at !== 'string') return null;
    if (typeof run.outcome !== 'string' || !OUTCOMES.has(run.outcome)) return null;
    return run as AnalysisRun;
  } catch (error) {
    logWarn('WorkoutAnalysis', 'Failed to read the latest analysis run', error);
    return null;
  }
}

/** Forget an athlete's latest analysis run, e.g. after they change their routine. */
export async function clearAnalysisRun(scope: string | undefined): Promise<void> {
  try {
    const redis = await getRedisClient();
    await redis?.del(analysisRunKey(scope));
  } catch (error) {
    logWarn('WorkoutAnalysis', 'Failed to clear the latest analysis run', error);
  }
}
