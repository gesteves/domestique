import type { IntervalsClient } from '../clients/intervals.js';
import { IntervalsApiError } from '../errors/index.js';
import {
  isPermanentFireError,
  type WorkoutAnalysisRoutineClient,
} from '../clients/workout-analysis-routine.js';
import { RedisRetryQueue, requireRedis, type RetryOutcome } from './redis-retry-queue.js';
import { logInfo, logWarn } from '../utils/logger.js';
import type { ActivityType } from '../types/index.js';

const SCOPE = 'WorkoutAnalysis';

/**
 * Sorted set of entries waiting for an attempt; score = next attempt (ms).
 * A member is `icu:<principal>:<activity ID>`, from the Intervals.icu webhook.
 * A bare Whoop workout ID, left over from when the Whoop webhook started the
 * analysis, is dropped on its first attempt.
 */
export const PENDING_KEY = 'workout_analysis:pending';
/** Per-entry `{ firstSeenAt, attempts }`. */
export const metaKey = (member: string) => `workout_analysis:meta:${member}`;
/** Once-only guard per Intervals.icu activity. */
export const firedKey = (activityId: string) => `workout_analysis:fired:${activityId}`;

/** Queue member for an Intervals.icu activity. */
export const activityMember = (principalKey: string, activityId: string) => `icu:${principalKey}:${activityId}`;

/** Principal key of the owner, whatever their user ID. */
export const OWNER_PRINCIPAL_KEY = 'owner';

/** Sports that get an analysis. */
const SPORTS: ReadonlySet<ActivityType> = new Set(['Cycling', 'Running', 'Swimming']);
/** Workouts that started longer ago than this never fire, so an edit to an old workout or a backfill starts nothing. */
const MAX_WORKOUT_AGE_MS = 2 * 24 * 60 * 60 * 1000;
/** How long the fired key blocks a second analysis of one activity. */
const FIRED_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Give up on a workout this long after its first webhook. */
const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;

/** What an analysis needs for one athlete. */
export interface AnalysisTarget {
  intervals: IntervalsClient;
  routine: Pick<WorkoutAnalysisRoutineClient, 'fire'>;
}

export interface WorkoutAnalysisQueueDeps {
  /**
   * The clients for a principal (`owner`, or a signed-in user's ID), or null
   * when that athlete has no analysis routine. Resolved at attempt time, so a
   * change of token or settings applies to entries already queued.
   */
  resolveTarget: (principalKey: string) => Promise<AnalysisTarget | null>;
  /** Clock, for tests. */
  now?: () => number;
}

type Entry =
  | { kind: 'legacy'; member: string }
  | { kind: 'activity'; member: string; principalKey: string; activityId: string };

function parseMember(member: string): Entry {
  if (member.startsWith('icu:')) {
    const rest = member.slice(4);
    const split = rest.lastIndexOf(':');
    return { kind: 'activity', member, principalKey: rest.slice(0, split), activityId: rest.slice(split + 1) };
  }
  return { kind: 'legacy', member };
}

function describe(entry: Entry): string {
  return entry.kind === 'legacy' ? `Whoop workout ${entry.member}` : `activity ${entry.activityId}`;
}

/**
 * Fires the workout analysis routine once per new swim, ride, or run, from
 * Intervals.icu `ACTIVITY_UPLOADED` webhooks.
 *
 * Webhooks only enqueue. A sweep, every minute and on boot, looks the
 * activity up and fires the athlete's routine. Pending entries live in
 * Redis, so a deploy or restart doesn't lose them, and a Lua lease lets
 * several machines sweep without doing the same entry twice. The
 * `fired:<activityId>` key, not the queue, makes the analysis once-only,
 * since a webhook can be delivered more than once.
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
      attempt: (member) => this.attempt(parseMember(member)),
      describe: (member) => describe(parseMember(member)),
      now: this.now,
    });
  }

  /**
   * Add an Intervals.icu activity to the queue, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Intervals.icu retries.
   */
  async enqueueActivity(principalKey: string, activityId: string): Promise<void> {
    await this.queue.enqueue(activityMember(principalKey, activityId));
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

  private attempt(entry: Entry): Promise<RetryOutcome> {
    if (entry.kind === 'legacy') {
      logInfo(SCOPE, `Whoop workout ${entry.member} was queued by the retired Whoop trigger — dropping`);
      return Promise.resolve('drop');
    }
    return this.attemptActivity(entry);
  }

  /** An Intervals.icu activity: check it, then fire. */
  private async attemptActivity(entry: Extract<Entry, { kind: 'activity' }>): Promise<RetryOutcome> {
    const { principalKey, activityId } = entry;
    const target = await this.deps.resolveTarget(principalKey);
    if (!target) {
      logInfo(SCOPE, `No analysis routine for activity ${activityId}'s athlete — dropping`);
      return 'drop';
    }

    let activity;
    try {
      activity = await target.intervals.getActivitySummary(activityId);
    } catch (error) {
      if (error instanceof IntervalsApiError && [401, 403, 404].includes(error.statusCode ?? 0)) {
        logInfo(SCOPE, `Activity ${activityId} unavailable (HTTP ${error.statusCode}) — dropping`);
        return 'drop';
      }
      throw error;
    }

    if (this.now() - Date.parse(activity.start_time) > MAX_WORKOUT_AGE_MS) {
      logInfo(SCOPE, `Activity ${activityId} started ${activity.start_time}, too long ago — dropping`);
      return 'drop';
    }
    if (!activity.activity_type || !SPORTS.has(activity.activity_type)) {
      logInfo(SCOPE, `Activity ${activityId} is ${activity.activity_type ?? 'unknown'}, not a swim, ride, or run — dropping`);
      return 'drop';
    }

    return this.fire(target, activityId, entry.member);
  }

  /** Claim the activity's once-only key and fire the routine. */
  private async fire(target: AnalysisTarget, activityId: string, claimedBy: string): Promise<RetryOutcome> {
    const redis = await requireRedis();
    const key = firedKey(activityId);
    const claimed = await redis.set(key, claimedBy, {
      condition: 'NX',
      expiration: { type: 'EX', value: FIRED_TTL_SECONDS },
    });
    if (claimed !== 'OK') {
      logInfo(SCOPE, `Analysis already started for activity ${activityId} — dropping`);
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
        return 'drop';
      }
      throw error;
    }

    logInfo(SCOPE, `Workout analysis started for activity ${activityId}`);
    return 'done';
  }
}
