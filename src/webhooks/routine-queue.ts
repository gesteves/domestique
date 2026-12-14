import type { IntervalsClient, OwnActivitySummary } from '../clients/intervals.js';
import type { WhoopClient } from '../clients/whoop.js';
import { IntervalsApiError } from '../errors/index.js';
import { isPermanentFireError, RoutineApiError, type RoutineClient } from '../clients/routine.js';
import type { RoutineTrigger } from '../users/routines.js';
import { isQuietTime, type QuietHours } from '../users/quiet-hours.js';
import { sportGroupOf } from '../users/activity-types.js';
import { findMatchingIntervalsActivity, findMatchingWhoopActivity } from '../utils/activity-matcher.js';
import { RedisRetryQueue, requireRedis, type RetryMeta, type RetryOutcome } from './redis-retry-queue.js';
import { recordRoutineRun, type RoutineRun } from './routine-last-run.js';
import { activityUploadedMessage, whoopRecoveryMessage, whoopSleepMessage, type RoutineClock, type ScoredSleep } from './routine-messages.js';
import { addDaysToYMD, formatYMDFromOffset } from '../utils/tz.js';
import { logInfo, logWarn } from '../utils/logger.js';
import type { ActivityType, NormalizedWorkout } from '../types/index.js';

const SCOPE = 'Routines';

/**
 * Sorted set of entries waiting for an attempt; score = next attempt (ms).
 * A member is a Whoop workout ID (the owner's, from the Whoop webhook in
 * single-user mode), `icu:<principal>:<activity ID>` (from the Intervals.icu
 * webhook) or `whoop:<principal>:<recovery|sleep>:<sleep ID>` (from the Whoop
 * webhook, in sign-in mode). The prefix predates routines other than the
 * workout analysis; it's kept so entries pending across a deploy survive.
 */
export const PENDING_KEY = 'workout_analysis:pending';
/** Per-entry `{ firstSeenAt, attempts }`. */
export const metaKey = (member: string) => `workout_analysis:meta:${member}`;
/**
 * Once-only guard per routine and activity (or date). The single-user env
 * routine, which has no ID, keeps the key it always had.
 */
export const firedKey = (routineId: string | null, subject: string) =>
  routineId === null ? `workout_analysis:fired:${subject}` : `routine:fired:${routineId}:${subject}`;

/** Queue member for an Intervals.icu activity. */
export const activityMember = (principalKey: string, activityId: string) => `icu:${principalKey}:${activityId}`;

/** Once-only key for taking an activity's intervals from its Stride plan. */
export const planStampedKey = (principalKey: string, activityId: string) => `stride:stamped:${principalKey}:${activityId}`;

/** What a Whoop entry is for. */
export type WhoopDailyKind = 'recovery' | 'sleep';

/** Queue member for a Whoop recovery or sleep; both carry the sleep's UUID. */
export const whoopMember = (principalKey: string, kind: WhoopDailyKind, sleepId: string) => `whoop:${principalKey}:${kind}:${sleepId}`;

/** Principal key of the owner, whose Whoop workouts the Whoop webhook queues. */
export const OWNER_PRINCIPAL_KEY = 'owner';

/** Activities and sleeps that started (or ended) longer ago than this never fire, so an edit or a backfill starts nothing. */
const MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
/** How long the fired key blocks a second run for one activity or date. */
const FIRED_TTL_SECONDS = 30 * 24 * 60 * 60;
/**
 * A fired key still `pending` this long after it was set belongs to an
 * attempt that died between setting it and firing (a crash, a lost Redis
 * call): the routine may never have started, so the key can be taken over.
 * Far longer than a fire takes, and shorter than the queue's lease, after
 * which a crashed entry comes back.
 */
const STALE_PENDING_MS = 5 * 60 * 1000;

/**
 * The fired key's value: `pending:<ms>:<member>` while the routine is being
 * started, `done:<member>` once it has. Keys from before this format hold
 * the bare member and count as done.
 */
const pendingMarker = (now: number, member: string) => `pending:${now}:${member}`;
const doneMarker = (member: string) => `done:${member}`;

/** Whether a fired key's value is a pending marker old enough to take over. */
function isStalePending(value: string | null, now: number): boolean {
  const match = value?.match(/^pending:(\d+):/);
  return match !== null && match !== undefined && now - Number(match[1]) > STALE_PENDING_MS;
}
/** Give up on an entry this long after its first webhook. */
export const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;
/**
 * For an athlete with Whoop, how long after the upload to wait for Whoop to
 * score the workout, so the routine can use its strain. Past this, it starts
 * anyway: maybe they didn't wear the strap.
 */
export const WHOOP_SCORE_WAIT_MS = 60 * 60 * 1000;

const DAILY_TRIGGER: Record<WhoopDailyKind, RoutineTrigger> = { recovery: 'whoop_recovery', sleep: 'whoop_sleep' };

/** One routine the queue can start. */
export interface QueuedRoutine {
  /** The routine's ID, or null for the single-user env routine. */
  id: string | null;
  /** Its name, for logs. */
  name: string;
  trigger: RoutineTrigger;
  /** For `activity_uploaded`: the Intervals.icu activity types it runs for (e.g. "VirtualRide"). */
  sports: readonly string[];
  /**
   * For `activity_uploaded`: whether it waits, for an athlete with Whoop,
   * until Whoop scores the workout (up to an hour), so it sees the strain.
   */
  waitForWhoop: boolean;
  /**
   * When its trigger doesn't start it, in the athlete's Intervals.icu
   * timezone, or null for never. Judged by when Domestique first heard of
   * the activity or sleep.
   */
  quietHours: QuietHours | null;
  client: Pick<RoutineClient, 'fire'>;
}

/** What taking an activity's intervals from its Stride plan did. */
export type PlanStampResult = { ok: true; intervals: unknown[]; method: string; session: { id: string } } | { ok: false; reason: string };

/** What the routines of one athlete need. */
export interface RoutineTarget {
  intervals: IntervalsClient;
  /**
   * The athlete's Whoop, if they linked one. Whoop entries need it; for an
   * Intervals.icu activity, the routines wait for Whoop to score the workout.
   */
  whoop?: Pick<WhoopClient, 'getWorkoutById' | 'getWorkouts' | 'getSleepById' | 'getRecoveryForCycle'> | null;
  /**
   * For an athlete with Stride: replaces an uploaded activity's intervals
   * with the steps of the planned Stride session it carried out, before its
   * routines start. Says what it did, or why it didn't.
   */
  stampPlan?: ((activityId: string) => Promise<PlanStampResult>) | null;
  /** Their active routines; may be empty when they have Stride. */
  routines: QueuedRoutine[];
}

export interface RoutineQueueDeps {
  /**
   * The clients and routines of a principal (`owner`, or a signed-in user's
   * ID), or null when that athlete is gone or has no routine. Resolved at
   * attempt time, so a change of token or settings applies to entries
   * already queued.
   */
  resolveTarget: (principalKey: string) => Promise<RoutineTarget | null>;
  /**
   * Whether bare Whoop workout IDs are handled: true in single-user mode,
   * where Whoop's webhook starts the analysis. False in sign-in mode, which
   * drops any left over.
   */
  whoopWorkouts: boolean;
  /** Clock, for tests. */
  now?: () => number;
}

type Entry =
  | { kind: 'whoop'; member: string; whoopId: string }
  | { kind: 'activity'; member: string; principalKey: string; activityId: string }
  | { kind: 'daily'; member: string; principalKey: string; daily: WhoopDailyKind; sleepId: string };

/** The part before and after the last `:`. */
function splitLast(value: string): [string, string] {
  const split = value.lastIndexOf(':');
  return [value.slice(0, split), value.slice(split + 1)];
}

function parseMember(member: string): Entry {
  if (member.startsWith('icu:')) {
    const [principalKey, activityId] = splitLast(member.slice(4));
    return { kind: 'activity', member, principalKey, activityId };
  }
  if (member.startsWith('whoop:')) {
    const [rest, sleepId] = splitLast(member.slice(6));
    const [principalKey, daily] = splitLast(rest);
    if (daily === 'recovery' || daily === 'sleep') return { kind: 'daily', member, principalKey, daily, sleepId };
  }
  return { kind: 'whoop', member, whoopId: member };
}

function describe(entry: Entry): string {
  switch (entry.kind) {
    case 'whoop':
      return `Whoop workout ${entry.whoopId}`;
    case 'activity':
      return `activity ${entry.activityId}`;
    case 'daily':
      return `Whoop ${entry.daily} ${entry.sleepId}`;
  }
}

/** What a run is for: an activity, or a day. */
type Subject = { activityId: string } | { date: string };

/**
 * Starts athletes' Claude Code routines when something happens:
 *
 * - **An activity uploaded** (`activity_uploaded`), from Intervals.icu
 *   `ACTIVITY_UPLOADED` webhooks (sign-in mode) or the owner's Whoop
 *   `workout.updated` webhooks (single-user mode): once per activity and
 *   routine, for the sports the routine runs for. For an athlete with Whoop,
 *   a routine that waits for Whoop Strain (most do) waits up to an hour for
 *   Whoop to score the workout; Whoop's `workout.updated` nudges it along
 *   ({@link nudgeAthlete}). The others start at once.
 * - **A recovery or main sleep Whoop scored** (`whoop_recovery`,
 *   `whoop_sleep`), from Whoop webhooks in sign-in mode: once per day and
 *   routine, the day being the local date the sleep ended.
 *
 * Webhooks only enqueue. A sweep, every minute and on boot, looks the
 * activity or sleep up and fires each matching routine. Pending entries live
 * in Redis, so a deploy or restart doesn't lose them, and a Lua lease lets
 * several machines sweep without doing the same entry twice. Webhooks repeat,
 * so the `fired` keys, not the queue, make each run once-only.
 */
export class RoutineQueue {
  private readonly now: () => number;
  private readonly queue: RedisRetryQueue;

  constructor(private readonly deps: RoutineQueueDeps) {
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
   * Add the owner's Whoop workout to the queue, due now (single-user mode).
   * A workout already pending keeps its backoff and first-seen time.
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
   * Add a Whoop recovery or sleep to the queue, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Whoop retries.
   */
  async enqueueWhoop(principalKey: string, kind: WhoopDailyKind, sleepId: string): Promise<void> {
    await this.queue.enqueue(whoopMember(principalKey, kind, sleepId));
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
    switch (entry.kind) {
      case 'whoop':
        return this.attemptWhoopWorkout(entry.whoopId, meta);
      case 'activity':
        return this.attemptActivity(entry, meta);
      case 'daily':
        return this.attemptDaily(entry, meta);
    }
  }

  /**
   * Now, in the athlete's timezone, for the routine's message. Falls back to
   * UTC like the tools do, rather than holding the routine on a profile error.
   */
  private async clock(target: Pick<RoutineTarget, 'intervals'>): Promise<RoutineClock> {
    return { now: this.now(), timezone: await target.intervals.getAthleteTimezone() };
  }

  /** The athlete's target and their routines for a trigger, or null when there are none. */
  private async routinesFor(
    principalKey: string,
    trigger: RoutineTrigger
  ): Promise<{ target: RoutineTarget; routines: QueuedRoutine[] } | null> {
    const target = await this.deps.resolveTarget(principalKey);
    const routines = target?.routines.filter((r) => r.trigger === trigger) ?? [];
    return target && routines.length > 0 ? { target, routines } : null;
  }

  /**
   * An Intervals.icu activity: check it, take its intervals from its Stride
   * plan, fire the routines that don't wait, wait for Whoop to score it,
   * then fire the rest.
   */
  private async attemptActivity(entry: Extract<Entry, { kind: 'activity' }>, meta: RetryMeta): Promise<RetryOutcome> {
    const { principalKey, activityId } = entry;
    const target = await this.deps.resolveTarget(principalKey);
    const activityRoutines = target?.routines.filter((r) => r.trigger === 'activity_uploaded') ?? [];
    if (!target || (activityRoutines.length === 0 && !target.stampPlan)) {
      logInfo(SCOPE, `No activity routine or Stride for activity ${activityId}'s athlete — dropping`);
      return 'drop';
    }

    let activity: OwnActivitySummary | null;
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

    if (this.now() - Date.parse(activity.start_time) > MAX_AGE_MS) {
      logInfo(SCOPE, `Activity ${activityId} started ${activity.start_time}, too long ago — dropping`);
      return 'drop';
    }

    if (target.stampPlan) await this.stampFromPlan(target.stampPlan, principalKey, activityId);
    if (activityRoutines.length === 0) {
      logInfo(SCOPE, `No activity routine for activity ${activityId}'s athlete — done`);
      return 'drop';
    }

    // Matched on Intervals.icu's own type, so a task can take Zwift rides but not gravel rides.
    const sport = activity.intervalsType;
    const routines = sport ? activityRoutines.filter((r) => r.sports.includes(sport)) : [];
    if (routines.length === 0) {
      logInfo(SCOPE, `Activity ${activityId} is ${sport ?? 'unknown'}, a sport no routine runs for — dropping`);
      return 'drop';
    }

    const message = activityUploadedMessage(activity, await this.clock(target));
    const waiting = routines.filter((r) => r.waitForWhoop);
    if (
      target.whoop &&
      waiting.length > 0 &&
      this.now() - meta.firstSeenAt < WHOOP_SCORE_WAIT_MS &&
      !(await this.whoopHasScored(target.whoop, activity))
    ) {
      // The routines that don't wait start now; the entry comes back for the
      // rest. Their once-only keys keep them from running again, and one
      // that failed is tried again on the next attempt.
      const now = routines.filter((r) => !r.waitForWhoop);
      if (now.length > 0) {
        await this.fireAll(now, { activityId }, message, entry.member, meta.firstSeenAt, target).catch((error: unknown) => {
          logWarn(SCOPE, `A routine didn't start for activity ${activityId} — retrying later`, error);
        });
      }
      logInfo(SCOPE, `Waiting for Whoop to score activity ${activityId} — retrying later`);
      return 'retry';
    }

    return this.fireAll(routines, { activityId }, message, entry.member, meta.firstSeenAt, target);
  }

  /**
   * Replace the activity's intervals with the steps of its planned Stride
   * session, once: before the routines start, so the analysis reads them.
   * Best effort: a failure is logged and the routines start anyway.
   */
  private async stampFromPlan(
    stampPlan: (activityId: string) => Promise<PlanStampResult>,
    principalKey: string,
    activityId: string
  ): Promise<void> {
    try {
      const redis = await requireRedis();
      const claimed = await redis.set(planStampedKey(principalKey, activityId), String(this.now()), {
        condition: 'NX',
        expiration: { type: 'EX', value: FIRED_TTL_SECONDS },
      });
      if (claimed === null) return;
      const result = await stampPlan(activityId);
      if (result.ok) {
        logInfo(SCOPE, `Activity ${activityId}: set ${result.intervals.length} intervals from Stride session ${result.session.id} (by ${result.method})`);
      } else {
        logInfo(SCOPE, `Activity ${activityId}: no intervals from a Stride plan — ${result.reason}`);
      }
    } catch (error) {
      logWarn(SCOPE, `Activity ${activityId}: couldn't take its intervals from the Stride plan`, error);
    }
  }

  /**
   * Whether Whoop has scored a workout matching the activity. A Whoop error
   * counts as scored: the routines shouldn't wait on a broken Whoop link.
   */
  private async whoopHasScored(whoop: NonNullable<RoutineTarget['whoop']>, activity: NormalizedWorkout): Promise<boolean> {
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

  /** A Whoop recovery or main sleep: wait for Whoop to score it, then fire once for its day. */
  private async attemptDaily(entry: Extract<Entry, { kind: 'daily' }>, meta: RetryMeta): Promise<RetryOutcome> {
    const { principalKey, daily, sleepId } = entry;
    const label = describe(entry);
    const found = await this.routinesFor(principalKey, DAILY_TRIGGER[daily]);
    if (!found?.target.whoop) {
      logInfo(SCOPE, `No ${daily} routine or Whoop link for ${label}'s athlete — dropping`);
      return 'drop';
    }
    const whoop = found.target.whoop;

    const sleep = await whoop.getSleepById(sleepId);
    if (!sleep) {
      logInfo(SCOPE, `${label}: sleep not scored yet — retrying later`);
      return 'retry';
    }
    if (sleep.nap) {
      logInfo(SCOPE, `${label}: a nap — dropping`);
      return 'drop';
    }
    if (this.now() - Date.parse(sleep.end) > MAX_AGE_MS) {
      logInfo(SCOPE, `${label}: sleep ended ${sleep.end}, too long ago — dropping`);
      return 'drop';
    }
    let date: string;
    try {
      date = formatYMDFromOffset(sleep.end, sleep.timezone_offset);
    } catch (error) {
      logWarn(SCOPE, `${label}: unreadable timezone offset — dropping`, error);
      return 'drop';
    }
    if (daily === 'recovery' && !(await whoop.getRecoveryForCycle(sleep.cycle_id))) {
      logInfo(SCOPE, `${label}: recovery not scored yet — retrying later`);
      return 'retry';
    }

    const scored: ScoredSleep = { date, sleepId: String(sleep.id), cycleId: String(sleep.cycle_id) };
    const clock = await this.clock(found.target);
    const text = daily === 'recovery' ? whoopRecoveryMessage(scored, clock) : whoopSleepMessage(scored, clock);
    return this.fireAll(found.routines, { date }, text, entry.member, meta.firstSeenAt, found.target);
  }

  /** The owner's Whoop workout: wait for scoring, match it to an Intervals.icu activity, then fire. */
  private async attemptWhoopWorkout(whoopId: string, meta: RetryMeta): Promise<RetryOutcome> {
    if (!this.deps.whoopWorkouts) {
      logInfo(SCOPE, `Whoop workout ${whoopId} left over from single-user mode — dropping`);
      return 'drop';
    }
    const found = await this.routinesFor(OWNER_PRINCIPAL_KEY, 'activity_uploaded');
    const whoop = found?.target.whoop;
    if (!found || !whoop) {
      logInfo(SCOPE, `Whoop workout ${whoopId} has no routine or Whoop client — dropping`);
      return 'drop';
    }
    const lookup = await whoop.getWorkoutById(whoopId);
    if (lookup.status === 'not_found') {
      logInfo(SCOPE, `Whoop workout ${whoopId} not found — dropping`);
      return 'drop';
    }
    if (lookup.status === 'unscored') {
      logInfo(SCOPE, `Whoop workout ${whoopId} not scored yet — retrying later`);
      return 'retry';
    }
    const workout = lookup.workout;

    if (this.now() - Date.parse(workout.start_time) > MAX_AGE_MS) {
      logInfo(SCOPE, `Whoop workout ${whoopId} started ${workout.start_time}, too long ago — dropping`);
      return 'drop';
    }
    // A Whoop workout has only a broad sport: the routine takes it if it takes any type of that family.
    const routines = found.routines.filter((r) => r.sports.some((type) => sportGroupOf(type)?.category === workout.activity_type));
    if (routines.length === 0) {
      logInfo(SCOPE, `Whoop workout ${whoopId} is ${workout.activity_type}, a sport no routine runs for — dropping`);
      return 'drop';
    }

    // start_time is in the athlete's timezone, so its date is the local date.
    const date = workout.start_time.slice(0, 10);
    const candidates = await found.target.intervals.getActivities(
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

    return this.fireAll(
      routines,
      { activityId: match.id },
      activityUploadedMessage(match, await this.clock(found.target)),
      whoopId,
      meta.firstSeenAt,
      found.target,
      ` (Whoop workout ${whoopId})`
    );
  }

  /**
   * Fire each routine that hasn't run for this activity or day yet, claiming
   * its once-only key first. Each outcome is recorded for the athlete's
   * settings page, including a failure that will be retried, so the page can
   * say the routine isn't answering. A routine that refuses the run for good
   * doesn't hold up the others; a failure worth retrying throws once the rest
   * have run, so the entry comes back for that routine only.
   *
   * A routine whose quiet hours `firstSeenAt` falls in is skipped, and its
   * once-only key left unclaimed: the same trigger after quiet hours (Whoop
   * scoring the recovery again, say) still starts it.
   */
  private async fireAll(
    routines: QueuedRoutine[],
    subject: Subject,
    text: string,
    claimedBy: string,
    firstSeenAt: number,
    target: Pick<RoutineTarget, 'intervals'>,
    note = ''
  ): Promise<RetryOutcome> {
    const redis = await requireRedis();
    // Read only when a routine has quiet hours; an error retries the entry.
    let timezone: Promise<string> | null = null;
    const zone = () => (timezone ??= target.intervals.getAthleteTimezoneStrict());
    const subjectKey = 'activityId' in subject ? subject.activityId : subject.date;
    const resource = 'activityId' in subject ? `activity ${subject.activityId}` : `${subject.date}`;
    const at = () => new Date(this.now()).toISOString();
    let retryable: unknown = null;
    let fired = 0;

    for (const routine of routines) {
      const key = firedKey(routine.id, subjectKey);
      const expiration = { type: 'EX', value: FIRED_TTL_SECONDS } as const;
      if (routine.quietHours && isQuietTime(routine.quietHours, await zone(), firstSeenAt)) {
        const value = await redis.get(key);
        if (value !== null && !isStalePending(value, this.now())) {
          logInfo(SCOPE, `${routine.name} already started for ${resource} — skipping${note}`);
        } else {
          logInfo(SCOPE, `${routine.name} skipped for ${resource}: it came up during the routine's quiet hours${note}`);
          await this.record(routine, { ...subject, at: at(), outcome: 'skipped' });
        }
        continue;
      }
      const claimed = await redis.set(key, pendingMarker(this.now(), claimedBy), { condition: 'NX', expiration });
      if (claimed !== 'OK') {
        // Only this entry's lease holder gets here, so taking over a stale key can't race another attempt.
        if (!isStalePending(await redis.get(key), this.now())) {
          logInfo(SCOPE, `${routine.name} already started for ${resource} — skipping${note}`);
          continue;
        }
        logWarn(SCOPE, `${routine.name} was left half-started for ${resource}; starting it again${note}`);
        await redis.set(key, pendingMarker(this.now(), claimedBy), { expiration });
      }

      // The fire endpoint has no idempotency key, so a timeout after Anthropic
      // accepted the call starts a second run on the retry.
      try {
        await routine.client.fire(text, resource);
      } catch (error) {
        await redis.del(key);
        if (isPermanentFireError(error)) {
          // logApiError already reported it; a retry can't fix a bad token or URL.
          logWarn(SCOPE, `${routine.name} rejected ${resource}${note}`, error);
          await this.record(routine, { ...subject, at: at(), outcome: 'rejected', status: error.statusCode });
          continue;
        }
        logWarn(SCOPE, `${routine.name} didn't start for ${resource}${note} — retrying later`, error);
        await this.record(routine, {
          ...subject,
          at: at(),
          outcome: 'failed',
          ...(error instanceof RoutineApiError && error.statusCode !== undefined ? { status: error.statusCode } : {}),
          retryUntil: new Date(firstSeenAt + RETRY_WINDOW_MS).toISOString(),
        });
        retryable ??= error;
        continue;
      }

      // It started: a failure to say so mustn't make the entry retry and start it twice.
      await redis.set(key, doneMarker(claimedBy), { expiration }).catch((error) => {
        logWarn(SCOPE, `Couldn't mark ${routine.name} as started for ${resource}`, error);
      });
      fired++;
      logInfo(SCOPE, `${routine.name} started for ${resource}${note}`);
      await this.record(routine, { ...subject, at: at(), outcome: 'started' });
    }

    if (retryable) throw retryable;
    return fired > 0 ? 'done' : 'drop';
  }

  /** Record a run for the settings page; the single-user env routine has none. */
  private async record(routine: QueuedRoutine, run: RoutineRun): Promise<void> {
    if (routine.id !== null) await recordRoutineRun(routine.id, run);
  }
}
