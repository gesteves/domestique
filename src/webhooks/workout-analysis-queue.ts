import type { IntervalsClient } from '../clients/intervals.js';
import type { WhoopClient } from '../clients/whoop.js';
import { IntervalsApiError } from '../errors/index.js';
import {
  isPermanentFireError,
  WorkoutAnalysisApiError,
  type WorkoutAnalysisRoutineClient,
} from '../clients/workout-analysis-routine.js';
import { findMatchingIntervalsActivity, findMatchingWhoopActivity } from '../utils/activity-matcher.js';
import { RedisRetryQueue, requireRedis, type RetryMeta, type RetryOutcome } from './redis-retry-queue.js';
import { recordAnalysisRun } from './analysis-last-run.js';
import { addDaysToYMD } from '../utils/tz.js';
import { logInfo, logWarn } from '../utils/logger.js';
import type { ActivityType, NormalizedWorkout } from '../types/index.js';

const SCOPE = 'WorkoutAnalysis';

/**
 * Sorted set of entries waiting for an attempt; score = next attempt (ms).
 * A member is a Whoop workout ID (the owner's, from the Whoop webhook in
 * single-user mode) or `icu:<principal>:<activity ID>` (from the Intervals.icu
 * webhook in sign-in mode).
 */
export const PENDING_KEY = 'workout_analysis:pending';
/** Per-entry `{ firstSeenAt, attempts }`. */
export const metaKey = (member: string) => `workout_analysis:meta:${member}`;
/** Once-only guard per Intervals.icu activity. */
export const firedKey = (activityId: string) => `workout_analysis:fired:${activityId}`;

/** Queue member for an Intervals.icu activity. */
export const activityMember = (principalKey: string, activityId: string) => `icu:${principalKey}:${activityId}`;

/** Principal key of the owner, whose Whoop workouts the Whoop webhook queues. */
export const OWNER_PRINCIPAL_KEY = 'owner';

/** Sports that get an analysis. */
const SPORTS: ReadonlySet<ActivityType> = new Set(['Cycling', 'Running', 'Swimming']);
/** Workouts that started longer ago than this never fire, so an edit to an old workout or a backfill starts nothing. */
const MAX_WORKOUT_AGE_MS = 2 * 24 * 60 * 60 * 1000;
/** How long the fired key blocks a second analysis of one activity. */
const FIRED_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Give up on a workout this long after its first webhook. */
export const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;
/**
 * For an athlete with Whoop, how long after the upload to wait for Whoop to
 * score the workout, so the analysis can use its strain. Past this, the
 * analysis starts anyway: maybe they didn't wear the strap.
 */
export const WHOOP_SCORE_WAIT_MS = 60 * 60 * 1000;

/** What an analysis needs for one athlete. */
export interface AnalysisTarget {
  intervals: IntervalsClient;
  routine: Pick<WorkoutAnalysisRoutineClient, 'fire'>;
  /**
   * The athlete's Whoop, if they linked one. Whoop-triggered entries
   * (single-user mode) need it; for an Intervals.icu activity, the analysis
   * waits for Whoop to score the workout first.
   */
  whoop?: Pick<WhoopClient, 'getWorkoutById' | 'getWorkouts'> | null;
}

export interface WorkoutAnalysisQueueDeps {
  /**
   * The clients for a principal (`owner`, or a signed-in user's ID), or null
   * when that athlete has no analysis routine. Resolved at attempt time, so a
   * change of token or settings applies to entries already queued.
   */
  resolveTarget: (principalKey: string) => Promise<AnalysisTarget | null>;
  /**
   * Whether bare Whoop workout IDs are analyzed: true in single-user mode,
   * where Whoop's webhook starts the analysis. False in sign-in mode, which
   * drops any left over.
   */
  whoopWorkouts: boolean;
  /** Clock, for tests. */
  now?: () => number;
}

type Entry =
  | { kind: 'whoop'; member: string; whoopId: string }
  | { kind: 'activity'; member: string; principalKey: string; activityId: string };

function parseMember(member: string): Entry {
  if (member.startsWith('icu:')) {
    const rest = member.slice(4);
    const split = rest.lastIndexOf(':');
    return { kind: 'activity', member, principalKey: rest.slice(0, split), activityId: rest.slice(split + 1) };
  }
  return { kind: 'whoop', member, whoopId: member };
}

function describe(entry: Entry): string {
  return entry.kind === 'whoop' ? `Whoop workout ${entry.whoopId}` : `activity ${entry.activityId}`;
}

/**
 * Fires the workout analysis routine once per new swim, ride, or run, from
 * Intervals.icu `ACTIVITY_UPLOADED` webhooks (sign-in mode) or the owner's
 * Whoop `workout.updated` webhooks (single-user mode).
 *
 * Webhooks only enqueue. A sweep, every minute and on boot, looks the
 * activity up (for a Whoop workout, matches it to an Intervals.icu activity
 * once Whoop has scored it) and fires the athlete's routine. An uploaded
 * activity of an athlete with Whoop waits up to an hour for Whoop to score
 * the workout, so the analysis sees its strain; Whoop's `workout.updated`
 * nudges it along ({@link nudgeAthlete}).
 * Pending entries live in Redis, so a deploy or restart doesn't lose them,
 * and a Lua lease lets several machines sweep without doing the same entry
 * twice. Whoop sends `workout.updated` more than once per workout, so the
 * `fired:<activityId>` key, not the queue, makes the analysis once-only.
 */
export class WorkoutAnalysisQueue {
  private readonly now: () => number;
  private readonly queue: RedisRetryQueue;

  constructor(private readonly deps: WorkoutAnalysisQueueDeps) {
    this.now = deps.now ?? Date.now;
    this.queue = new RedisRetryQueue({
      keyPrefix: 'workout_analysis',
      scope: SCOPE,
      retryWindowMs: RETRY_WINDOW_MS,
      attempt: (member, meta) => this.attempt(parseMember(member), meta),
      describe: (member) => describe(parseMember(member)),
      now: this.now,
    });
  }

  /**
   * Add a Whoop workout to the queue, due now. A workout already pending
   * keeps its backoff and first-seen time.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Whoop retries.
   */
  async enqueue(whoopId: string): Promise<void> {
    await this.queue.enqueue(whoopId);
  }

  /**
   * Add an Intervals.icu activity to the queue, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Intervals.icu retries.
   */
  async enqueueActivity(principalKey: string, activityId: string): Promise<void> {
    await this.queue.enqueue(activityMember(principalKey, activityId));
  }

  /**
   * Make an athlete's pending activities due now, e.g. when Whoop has just
   * scored a workout one of them may be waiting for, then sweep.
   */
  async nudgeAthlete(principalKey: string): Promise<void> {
    const prefix = activityMember(principalKey, '');
    if ((await this.queue.nudge((member) => member.startsWith(prefix))) > 0) this.kick();
  }

  /** Start the periodic sweep, with one sweep at once. */
  start(): void {
    this.queue.start();
  }

  /** Stop the periodic sweep. */
  stop(): void {
    this.queue.stop();
  }

  /** Run a sweep in the background, unless one is already running. */
  kick(): void {
    this.queue.kick();
  }

  /** Attempt every due entry this process can claim. Concurrent calls share one sweep. */
  sweep(): Promise<void> {
    return this.queue.sweep();
  }

  private attempt(entry: Entry, meta: RetryMeta): Promise<RetryOutcome> {
    return entry.kind === 'whoop' ? this.attemptWhoop(entry.whoopId, meta) : this.attemptActivity(entry, meta);
  }

  /** An Intervals.icu activity: check it, wait for Whoop to score it, then fire. */
  private async attemptActivity(entry: Extract<Entry, { kind: 'activity' }>, meta: RetryMeta): Promise<RetryOutcome> {
    const { principalKey, activityId } = entry;
    const target = await this.deps.resolveTarget(principalKey);
    if (!target) {
      logInfo(SCOPE, `No analysis routine for activity ${activityId}'s athlete — dropping`);
      return 'drop';
    }

    let activity: NormalizedWorkout | null;
    try {
      activity = await target.intervals.getOwnActivitySummary(activityId);
    } catch (error) {
      if (error instanceof IntervalsApiError && [401, 403, 404].includes(error.statusCode ?? 0)) {
        logInfo(SCOPE, `Activity ${activityId} unavailable (HTTP ${error.statusCode}) — dropping`);
        return 'drop';
      }
      throw error;
    }
    if (!activity) {
      logWarn(SCOPE, `Activity ${activityId} belongs to another athlete than the webhook's — dropping`);
      return 'drop';
    }
    if (activity.unavailable) {
      // Strava keeps imported activities' data out of the API, so the routine couldn't read it.
      logInfo(SCOPE, `Activity ${activityId} came from Strava, which keeps its data from the API — dropping`);
      return 'drop';
    }

    if (this.now() - Date.parse(activity.start_time) > MAX_WORKOUT_AGE_MS) {
      logInfo(SCOPE, `Activity ${activityId} started ${activity.start_time}, too long ago — dropping`);
      return 'drop';
    }
    if (!activity.activity_type || !SPORTS.has(activity.activity_type)) {
      logInfo(SCOPE, `Activity ${activityId} is ${activity.activity_type ?? 'unknown'}, not a swim, ride, or run — dropping`);
      return 'drop';
    }

    if (target.whoop && this.now() - meta.firstSeenAt < WHOOP_SCORE_WAIT_MS && !(await this.whoopHasScored(target.whoop, activity))) {
      logInfo(SCOPE, `Waiting for Whoop to score activity ${activityId} — retrying later`);
      return 'retry';
    }

    return this.fire(target, principalKey, activityId, entry.member, meta.firstSeenAt);
  }

  /**
   * Whether Whoop has scored a workout matching the activity. A Whoop error
   * counts as scored: the analysis shouldn't wait on a broken Whoop link.
   */
  private async whoopHasScored(whoop: NonNullable<AnalysisTarget['whoop']>, activity: NormalizedWorkout): Promise<boolean> {
    // start_time is in the athlete's timezone, so its date is the local date.
    const date = activity.start_time.slice(0, 10);
    try {
      const scored = await whoop.getWorkouts(addDaysToYMD(date, -1), addDaysToYMD(date, 1));
      return findMatchingWhoopActivity(activity, scored) !== null;
    } catch (error) {
      logWarn(SCOPE, `Couldn't check Whoop for activity ${activity.id}; not waiting for it`, error);
      return true;
    }
  }

  /** The owner's Whoop workout: wait for scoring, match it to an Intervals.icu activity, then fire. */
  private async attemptWhoop(whoopId: string, meta: RetryMeta): Promise<RetryOutcome> {
    if (!this.deps.whoopWorkouts) {
      logInfo(SCOPE, `Whoop workout ${whoopId} left over from single-user mode — dropping`);
      return 'drop';
    }
    const target = await this.deps.resolveTarget(OWNER_PRINCIPAL_KEY);
    if (!target?.whoop) {
      logInfo(SCOPE, `Whoop workout ${whoopId} has no analysis routine or Whoop client — dropping`);
      return 'drop';
    }
    const lookup = await target.whoop.getWorkoutById(whoopId);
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
    const candidates = await target.intervals.getActivities(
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

    return this.fire(target, OWNER_PRINCIPAL_KEY, match.id, whoopId, meta.firstSeenAt, ` (Whoop workout ${whoopId})`);
  }

  /**
   * Claim the activity's once-only key and fire the routine. The outcome is
   * recorded for the athlete's settings page, including a failure that will
   * be retried, so the page can say the routine isn't answering.
   */
  private async fire(
    target: AnalysisTarget,
    principalKey: string,
    activityId: string,
    claimedBy: string,
    firstSeenAt: number,
    note = ''
  ): Promise<RetryOutcome> {
    // The owner's Redis keys have no namespace (see redisScope).
    const scope = principalKey === OWNER_PRINCIPAL_KEY ? undefined : principalKey;
    const redis = await requireRedis();
    const key = firedKey(activityId);
    const claimed = await redis.set(key, claimedBy, {
      condition: 'NX',
      expiration: { type: 'EX', value: FIRED_TTL_SECONDS },
    });
    if (claimed !== 'OK') {
      logInfo(SCOPE, `Analysis already started for activity ${activityId} — dropping${note}`);
      return 'drop';
    }

    // The fire endpoint has no idempotency key, so a timeout after Anthropic
    // accepted the call starts a second analysis on the retry.
    try {
      await target.routine.fire(activityId);
    } catch (error) {
      await redis.del(key);
      if (isPermanentFireError(error)) {
        // logApiError already reported it; a retry can't fix a bad token or URL.
        logWarn(SCOPE, `Routine rejected activity ${activityId} — dropping`, error);
        await recordAnalysisRun(scope, {
          activityId,
          at: new Date(this.now()).toISOString(),
          outcome: 'rejected',
          status: error.statusCode,
        });
        return 'drop';
      }
      await recordAnalysisRun(scope, {
        activityId,
        at: new Date(this.now()).toISOString(),
        outcome: 'failed',
        ...(error instanceof WorkoutAnalysisApiError && error.statusCode !== undefined ? { status: error.statusCode } : {}),
        retryUntil: new Date(firstSeenAt + RETRY_WINDOW_MS).toISOString(),
      });
      throw error;
    }

    logInfo(SCOPE, `Workout analysis started for activity ${activityId}${note}`);
    await recordAnalysisRun(scope, { activityId, at: new Date(this.now()).toISOString(), outcome: 'started' });
    return 'done';
  }
}
