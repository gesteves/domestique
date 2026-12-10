import type { IntervalsClient } from '../clients/intervals.js';
import type { WhoopClient } from '../clients/whoop.js';
import { IntervalsApiError } from '../errors/index.js';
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

/**
 * Sorted set of entries waiting for an attempt; score = next attempt (ms).
 * A member is a Whoop workout ID (the owner's, from the Whoop webhook) or
 * `icu:<principal>:<activity ID>` (from the Intervals.icu webhook).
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

/** What an analysis needs for one athlete. */
export interface AnalysisTarget {
  intervals: IntervalsClient;
  routine: Pick<WorkoutAnalysisRoutineClient, 'fire'>;
  /** Needed only for Whoop-triggered entries. */
  whoop?: WhoopClient | null;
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
 * Intervals.icu `ACTIVITY_UPLOADED` webhooks or (the owner's legacy setup)
 * Whoop `workout.updated` webhooks.
 *
 * Webhooks only enqueue. A sweep, every minute and on boot, looks the
 * activity up (for a Whoop workout, matches it to an Intervals.icu activity
 * once Whoop has scored it) and fires the athlete's routine.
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

  /**
   * Add an Intervals.icu activity to the queue, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Intervals.icu retries.
   */
  async enqueueActivity(principalKey: string, activityId: string): Promise<void> {
    const redis = await requireRedis();
    const now = this.now();
    const member = activityMember(principalKey, activityId);
    const added = await redis.zAdd(PENDING_KEY, { score: now, value: member }, { condition: 'NX' });
    if (added === 1) {
      await this.writeMeta(member, { firstSeenAt: now, attempts: 0 });
      logInfo(SCOPE, `Queued activity ${activityId}`);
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
    for (const member of due) {
      const claimed = await redis.eval(CLAIM_SCRIPT, {
        keys: [PENDING_KEY],
        arguments: [member, String(now), String(now + LEASE_MS)],
      });
      if (claimed !== 1) continue;
      await this.process(parseMember(member));
    }
  }

  /** Make one attempt for a claimed entry, then remove or reschedule it. */
  private async process(entry: Entry): Promise<void> {
    const redis = await requireRedis();
    const { member } = entry;
    let outcome: AttemptOutcome;
    try {
      outcome = entry.kind === 'whoop' ? await this.attemptWhoop(entry.whoopId) : await this.attemptActivity(entry);
    } catch (error) {
      logWarn(SCOPE, `Attempt for ${describe(entry)} failed`, error);
      outcome = 'retry';
    }

    if (outcome !== 'retry') {
      await this.remove(member);
      return;
    }

    const now = this.now();
    const meta = (await this.readMeta(member)) ?? { firstSeenAt: now, attempts: 0 };
    const attempts = meta.attempts + 1;
    if (now - meta.firstSeenAt >= RETRY_WINDOW_MS) {
      logWarn(SCOPE, `Giving up on ${describe(entry)} after ${attempts} attempts`);
      await this.remove(member);
      return;
    }
    const waitMinutes = BACKOFF_MINUTES[Math.min(attempts, BACKOFF_MINUTES.length) - 1];
    await redis.zAdd(PENDING_KEY, { score: now + waitMinutes * 60_000, value: member });
    await this.writeMeta(member, { firstSeenAt: meta.firstSeenAt, attempts });
  }

  /** An Intervals.icu activity: check it, then fire. */
  private async attemptActivity(entry: Extract<Entry, { kind: 'activity' }>): Promise<AttemptOutcome> {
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

  /** The owner's Whoop workout: wait for scoring, match it to an Intervals.icu activity, then fire. */
  private async attemptWhoop(whoopId: string): Promise<AttemptOutcome> {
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

    return this.fire(target, match.id, whoopId, ` (Whoop workout ${whoopId})`);
  }

  /** Claim the activity's once-only key and fire the routine. */
  private async fire(target: AnalysisTarget, activityId: string, claimedBy: string, note = ''): Promise<AttemptOutcome> {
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
        return 'drop';
      }
      throw error;
    }

    logInfo(SCOPE, `Workout analysis started for activity ${activityId}${note}`);
    return 'fired';
  }

  private async remove(member: string): Promise<void> {
    const redis = await requireRedis();
    await redis.zRem(PENDING_KEY, member);
    await redis.del(metaKey(member));
  }

  private async readMeta(member: string): Promise<PendingMeta | null> {
    const redis = await requireRedis();
    const raw = await redis.get(metaKey(member));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as PendingMeta;
    } catch {
      return null;
    }
  }

  private async writeMeta(member: string, meta: PendingMeta): Promise<void> {
    const redis = await requireRedis();
    // Outlives the retry window so the give-up check always has firstSeenAt.
    const ttlSeconds = Math.ceil((RETRY_WINDOW_MS + LEASE_MS) / 1000) + 24 * 60 * 60;
    await redis.set(metaKey(member), JSON.stringify(meta), {
      expiration: { type: 'EX', value: ttlSeconds },
    });
  }
}

async function requireRedis() {
  const redis = await getRedisClient();
  if (!redis) throw new Error('Redis is not configured');
  return redis;
}
