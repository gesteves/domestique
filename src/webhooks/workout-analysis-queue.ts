import type { IntervalsClient } from '../clients/intervals.js';
import type { WhoopClient } from '../clients/whoop.js';
import {
  isPermanentFireError,
  type WorkoutAnalysisRoutineClient,
} from '../clients/workout-analysis-routine.js';
import { findMatchingIntervalsActivity } from '../utils/activity-matcher.js';
import { getRedisClient } from '../utils/redis.js';
import { addDaysToYMD } from '../utils/tz.js';
import { logInfo, logWarn } from '../utils/logger.js';
import type { ActivityType } from '../types/index.js';

const SCOPE = 'WorkoutAnalysis';

/** Sorted set of Whoop workout IDs waiting for an attempt; score = next attempt (ms). */
export const PENDING_KEY = 'workout_analysis:pending';
/** Per-workout `{ firstSeenAt, attempts }`. */
export const metaKey = (whoopId: string) => `workout_analysis:meta:${whoopId}`;
/** Once-only guard per Intervals.icu activity. */
export const firedKey = (activityId: string) => `workout_analysis:fired:${activityId}`;

/** Sports that get an analysis. */
const SPORTS: ReadonlySet<ActivityType> = new Set(['Cycling', 'Running', 'Swimming']);
/** Workouts that started longer ago than this never fire, so an edit to an old workout or a backfill starts nothing. */
const MAX_WORKOUT_AGE_MS = 2 * 24 * 60 * 60 * 1000;
/** How long the fired key blocks a second analysis of one activity. */
const FIRED_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Give up on a workout this long after its first webhook. */
const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;
/** Wait before each retry, in minutes; the last entry repeats. */
const BACKOFF_MINUTES = [1, 2, 5, 10, 15, 30, 30, 60];
/** How long a claimed entry stays hidden from other sweeps (and other machines). */
const LEASE_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;
const SWEEP_BATCH = 20;

/**
 * Moves a due member's score to the lease deadline, only if it is still due.
 * Returns 1 for the one caller that wins the claim.
 */
const CLAIM_SCRIPT = `
local score = redis.call("zscore", KEYS[1], ARGV[1])
if score and tonumber(score) <= tonumber(ARGV[2]) then
  redis.call("zadd", KEYS[1], ARGV[3], ARGV[1])
  return 1
end
return 0`;

interface PendingMeta {
  firstSeenAt: number;
  attempts: number;
}

type AttemptOutcome = 'fired' | 'drop' | 'retry';

export interface WorkoutAnalysisQueueDeps {
  whoop: WhoopClient;
  intervals: IntervalsClient;
  routine: WorkoutAnalysisRoutineClient;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Fires the workout analysis routine once per new swim, ride, or run, from
 * Whoop `workout.updated` webhooks.
 *
 * The webhook only enqueues the Whoop workout ID. A sweep, every minute and
 * on boot, matches it to an Intervals.icu activity and fires the routine.
 * Pending entries live in Redis, so a deploy or restart doesn't lose them,
 * and a Lua lease lets several machines sweep without doing the same entry
 * twice. Whoop sends `workout.updated` more than once per workout, so the
 * `fired:<activityId>` key, not the queue, makes the analysis once-only.
 */
export class WorkoutAnalysisQueue {
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;

  constructor(private readonly deps: WorkoutAnalysisQueueDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * Add a Whoop workout to the queue, due now. A workout already pending
   * keeps its backoff and first-seen time.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Whoop retries.
   */
  async enqueue(whoopId: string): Promise<void> {
    const redis = await requireRedis();
    const now = this.now();
    const added = await redis.zAdd(PENDING_KEY, { score: now, value: whoopId }, { condition: 'NX' });
    if (added === 1) {
      await this.writeMeta(whoopId, { firstSeenAt: now, attempts: 0 });
      logInfo(SCOPE, `Queued Whoop workout ${whoopId}`);
    }
  }

  /** Start the periodic sweep, with one sweep at once. */
  start(): void {
    if (this.timer) return;
    this.kick();
    this.timer = setInterval(() => this.kick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  /** Stop the periodic sweep. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Run a sweep in the background, unless one is already running. */
  kick(): void {
    void this.sweep().catch((error) => logWarn(SCOPE, 'Sweep failed', error));
  }

  /**
   * Attempt every due entry this process can claim. Concurrent calls share
   * one sweep.
   */
  sweep(): Promise<void> {
    if (!this.sweeping) {
      this.sweeping = this.runSweep().finally(() => {
        this.sweeping = null;
      });
    }
    return this.sweeping;
  }

  private async runSweep(): Promise<void> {
    const redis = await requireRedis();
    const now = this.now();
    const due = await redis.zRangeByScore(PENDING_KEY, 0, now, {
      LIMIT: { offset: 0, count: SWEEP_BATCH },
    });
    for (const whoopId of due) {
      const claimed = await redis.eval(CLAIM_SCRIPT, {
        keys: [PENDING_KEY],
        arguments: [whoopId, String(now), String(now + LEASE_MS)],
      });
      if (claimed !== 1) continue;
      await this.process(whoopId);
    }
  }

  /** Make one attempt for a claimed entry, then remove or reschedule it. */
  private async process(whoopId: string): Promise<void> {
    const redis = await requireRedis();
    let outcome: AttemptOutcome;
    try {
      outcome = await this.attempt(whoopId);
    } catch (error) {
      logWarn(SCOPE, `Attempt for Whoop workout ${whoopId} failed`, error);
      outcome = 'retry';
    }

    if (outcome !== 'retry') {
      await this.remove(whoopId);
      return;
    }

    const now = this.now();
    const meta = (await this.readMeta(whoopId)) ?? { firstSeenAt: now, attempts: 0 };
    const attempts = meta.attempts + 1;
    if (now - meta.firstSeenAt >= RETRY_WINDOW_MS) {
      logWarn(SCOPE, `Giving up on Whoop workout ${whoopId} after ${attempts} attempts`);
      await this.remove(whoopId);
      return;
    }
    const waitMinutes = BACKOFF_MINUTES[Math.min(attempts, BACKOFF_MINUTES.length) - 1];
    await redis.zAdd(PENDING_KEY, { score: now + waitMinutes * 60_000, value: whoopId });
    await this.writeMeta(whoopId, { firstSeenAt: meta.firstSeenAt, attempts });
  }

  private async attempt(whoopId: string): Promise<AttemptOutcome> {
    const lookup = await this.deps.whoop.getWorkoutById(whoopId);
    if (lookup.status === 'not_found') {
      logInfo(SCOPE, `Whoop workout ${whoopId} not found — dropping`);
      return 'drop';
    }
    if (lookup.status === 'unscored') {
      logInfo(SCOPE, `Whoop workout ${whoopId} not scored yet — retrying later`);
      return 'retry';
    }
    const workout = lookup.workout;

    if (this.now() - Date.parse(workout.start_time) > MAX_WORKOUT_AGE_MS) {
      logInfo(SCOPE, `Whoop workout ${whoopId} started ${workout.start_time}, too long ago — dropping`);
      return 'drop';
    }
    if (!SPORTS.has(workout.activity_type)) {
      logInfo(SCOPE, `Whoop workout ${whoopId} is ${workout.activity_type}, not a swim, ride, or run — dropping`);
      return 'drop';
    }

    // start_time is in the athlete's timezone, so its date is the local date.
    const date = workout.start_time.slice(0, 10);
    const candidates = await this.deps.intervals.getActivities(
      addDaysToYMD(date, -1),
      addDaysToYMD(date, 1),
      undefined,
      { skipExpensiveCalls: true }
    );
    const match = findMatchingIntervalsActivity(workout, candidates);
    if (!match) {
      logInfo(SCOPE, `No Intervals.icu activity matches Whoop workout ${whoopId} yet — retrying later`);
      return 'retry';
    }

    const redis = await requireRedis();
    const key = firedKey(match.id);
    const claimed = await redis.set(key, whoopId, {
      condition: 'NX',
      expiration: { type: 'EX', value: FIRED_TTL_SECONDS },
    });
    if (claimed !== 'OK') {
      logInfo(SCOPE, `Analysis already started for activity ${match.id} — dropping Whoop workout ${whoopId}`);
      return 'drop';
    }

    // The fire endpoint has no idempotency key, so a timeout after Anthropic
    // accepted the call starts a second analysis on the retry.
    try {
      await this.deps.routine.fire(match.id);
    } catch (error) {
      await redis.del(key);
      if (isPermanentFireError(error)) {
        // logApiError already reported it; a retry can't fix a bad token or URL.
        logWarn(SCOPE, `Routine rejected activity ${match.id} — dropping`, error);
        return 'drop';
      }
      throw error;
    }

    logInfo(SCOPE, `Workout analysis started for activity ${match.id} (Whoop workout ${whoopId})`);
    return 'fired';
  }

  private async remove(whoopId: string): Promise<void> {
    const redis = await requireRedis();
    await redis.zRem(PENDING_KEY, whoopId);
    await redis.del(metaKey(whoopId));
  }

  private async readMeta(whoopId: string): Promise<PendingMeta | null> {
    const redis = await requireRedis();
    const raw = await redis.get(metaKey(whoopId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as PendingMeta;
    } catch {
      return null;
    }
  }

  private async writeMeta(whoopId: string, meta: PendingMeta): Promise<void> {
    const redis = await requireRedis();
    // Outlives the retry window so the give-up check always has firstSeenAt.
    const ttlSeconds = Math.ceil((RETRY_WINDOW_MS + LEASE_MS) / 1000) + 24 * 60 * 60;
    await redis.set(metaKey(whoopId), JSON.stringify(meta), {
      expiration: { type: 'EX', value: ttlSeconds },
    });
  }
}

async function requireRedis() {
  const redis = await getRedisClient();
  if (!redis) throw new Error('Redis is not configured');
  return redis;
}
