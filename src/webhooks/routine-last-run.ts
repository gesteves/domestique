import { getRedisClient } from '../utils/redis.js';
import { logWarn } from '../utils/logger.js';

/** The latest attempt to start one of an athlete's routines, shown on their settings page. */
export interface RoutineRun {
  /** For an activity routine: the Intervals.icu activity it was fired for. */
  activityId?: string;
  /** For a daily routine (Whoop recovery or sleep): the date, as YYYY-MM-DD. */
  date?: string;
  /** When, as an ISO 8601 timestamp. */
  at: string;
  /**
   * `started`: the routine accepted the run. `rejected`: it refused it for
   * good (bad token, routine gone). `failed`: it didn't answer, or answered
   * with an error a retry might fix; Domestique retries until `retryUntil`.
   * `skipped`: its trigger came during the routine's quiet hours.
   */
  outcome: 'started' | 'rejected' | 'failed' | 'skipped';
  /** The HTTP status of a rejection or failure; none for a timeout or network error. */
  status?: number;
  /** For `failed`: when Domestique stops retrying, as an ISO 8601 timestamp. */
  retryUntil?: string;
}

const OUTCOMES: ReadonlySet<string> = new Set(['started', 'rejected', 'failed', 'skipped']);

/** Kept long enough to cover a long break from training. */
const TTL_SECONDS = 90 * 24 * 60 * 60;

const SCOPE = 'Routines';

/**
 * Redis key of a routine's latest run. A routine's ID is a UUID that belongs
 * to one athlete, so the key needs no `redisScope`.
 */
export function routineRunKey(routineId: string): string {
  return `routine:last:${routineId}`;
}

/** Record a routine's latest run. Best-effort: a failure is logged, never thrown. */
export async function recordRoutineRun(routineId: string, run: RoutineRun): Promise<void> {
  try {
    const redis = await getRedisClient();
    await redis?.set(routineRunKey(routineId), JSON.stringify(run), { expiration: { type: 'EX', value: TTL_SECONDS } });
  } catch (error) {
    logWarn(SCOPE, 'Failed to record the latest routine run', error);
  }
}

/** The latest run of each routine, by ID; a routine with none (or without Redis) is left out. */
export async function lastRoutineRuns(routineIds: readonly string[]): Promise<Map<string, RoutineRun>> {
  const runs = new Map<string, RoutineRun>();
  if (routineIds.length === 0) return runs;
  try {
    const redis = await getRedisClient();
    if (!redis) return runs;
    const raws = await Promise.all(routineIds.map((id) => redis.get(routineRunKey(id))));
    routineIds.forEach((id, i) => {
      const run = parseRun(raws[i]);
      if (run) runs.set(id, run);
    });
  } catch (error) {
    logWarn(SCOPE, 'Failed to read the latest routine runs', error);
  }
  return runs;
}

function parseRun(raw: string | null | undefined): RoutineRun | null {
  if (!raw) return null;
  try {
    const run = JSON.parse(raw) as Partial<RoutineRun>;
    if (typeof run.activityId !== 'string' && typeof run.date !== 'string') return null;
    if (typeof run.at !== 'string' || typeof run.outcome !== 'string' || !OUTCOMES.has(run.outcome)) return null;
    return run as RoutineRun;
  } catch {
    return null;
  }
}

/** Forget a routine's latest run, e.g. after its token changes or it's deleted. */
export async function clearRoutineRun(routineId: string): Promise<void> {
  try {
    const redis = await getRedisClient();
    await redis?.del(routineRunKey(routineId));
  } catch (error) {
    logWarn(SCOPE, 'Failed to clear the latest routine run', error);
  }
}
