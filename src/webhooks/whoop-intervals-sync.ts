import type { IntervalsClient } from '../clients/intervals.js';
import type { WhoopClient, WhoopCycle } from '../clients/whoop.js';
import { isMissingCustomFieldError } from '../errors/index.js';
import { findMatchingIntervalsActivity } from '../utils/activity-matcher.js';
import { addDaysToYMD, formatYMDFromOffset, formatYMDInTimezone } from '../utils/tz.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import type { RetryOutcome } from './redis-retry-queue.js';

const SCOPE = 'WhoopSync';

/** Workouts that started longer ago than this aren't retried when no Intervals.icu activity matches. */
const MAX_MATCH_RETRY_AGE_MS = 2 * 24 * 60 * 60 * 1000;

/** The athlete's clients the sync uses. */
export interface WhoopSyncTarget {
  intervals: Pick<
    IntervalsClient,
    'getAthleteTimezoneStrict' | 'getActivities' | 'hasCustomField' | 'updateWellness' | 'updateActivity'
  >;
  whoop: Pick<WhoopClient, 'getWorkoutById' | 'getSleepById' | 'getRecoveryForCycle' | 'getRawCycles'>;
}

/** One queued Whoop webhook event. */
export interface WhoopSyncEvent {
  /** Whose event it is, for logs. */
  principalKey: string;
  type: string;
  /** The resource UUID: a sleep UUID for sleep and recovery events. */
  id: string;
  /** When the event was first queued (ms). "Today" is the athlete's date at this time. */
  firstSeenAt: number;
}

/**
 * Copy the Whoop data an event changed into the athlete's Intervals.icu custom
 * fields. Each write is a PUT of an absolute value, so a retry is safe.
 *
 * - `workout.updated`: `WhoopStrain` for the workout's date, and
 *   `WhoopWorkoutStrain` on the matching activity.
 * - `sleep.updated`: `WhoopStrain` for today and yesterday (a sleep's end
 *   closes the previous day's cycle), and `WhoopSleepPerformance`.
 * - `recovery.updated`: `WhoopStrain` for today, and `WhoopRecovery`.
 * - Any other event: `WhoopStrain` for today.
 *
 * A field the athlete hasn't created in Intervals.icu is skipped.
 * ⚠️ Activity descriptions are written by another app: never write one here.
 *
 * @returns `retry` while a recent workout has no matching Intervals.icu activity, else `done` or `drop`.
 * @throws on any other failure, so the queue retries.
 */
export async function syncWhoopEvent(event: WhoopSyncEvent, target: WhoopSyncTarget, now: number = Date.now()): Promise<RetryOutcome> {
  const timezone = await target.intervals.getAthleteTimezoneStrict();
  const today = formatYMDInTimezone(event.firstSeenAt, timezone);
  const sync = new EventSync(event, target, timezone, today);

  switch (event.type) {
    case 'workout.updated':
      return sync.workoutUpdated(now);
    case 'sleep.updated':
      await sync.dailyStrain(addDaysToYMD(today, -1), today);
      await sync.sleepPerformance();
      return 'done';
    case 'recovery.updated':
      await sync.dailyStrain(today);
      await sync.recovery();
      return 'done';
    default:
      // TODO: a deleted Whoop workout leaves its WhoopWorkoutStrain on the
      // Intervals.icu activity. Decide what should happen before removing it.
      await sync.dailyStrain(today);
      return 'done';
  }
}

class EventSync {
  private readonly label: string;

  constructor(
    private readonly event: WhoopSyncEvent,
    private readonly target: WhoopSyncTarget,
    private readonly timezone: string,
    private readonly today: string
  ) {
    this.label = `${event.type} ${event.id} (${event.principalKey})`;
  }

  async workoutUpdated(now: number): Promise<RetryOutcome> {
    const lookup = await this.target.whoop.getWorkoutById(this.event.id);
    if (lookup.status !== 'scored') {
      // Whoop sends another workout.updated once it scores the workout.
      logInfo(SCOPE, `${this.label}: workout ${lookup.status === 'not_found' ? 'not found' : 'not scored yet'} — skipping`);
      return 'drop';
    }
    const { workout, strain } = lookup;

    // start_time is in the athlete's timezone, so its date is the local date.
    // A late score or an edit changes that day's strain, not today's.
    const date = workout.start_time.slice(0, 10);
    await this.dailyStrain(date);

    const candidates = await this.target.intervals.getActivities(addDaysToYMD(date, -1), addDaysToYMD(date, 1), undefined, {
      skipExpensiveCalls: true,
    });
    const match = findMatchingIntervalsActivity(workout, candidates);
    if (!match) {
      if (now - Date.parse(workout.start_time) > MAX_MATCH_RETRY_AGE_MS) {
        logInfo(SCOPE, `${this.label}: no matching Intervals.icu activity on ${date} — skipping`);
        return 'drop';
      }
      logInfo(SCOPE, `${this.label}: no matching Intervals.icu activity on ${date} yet — retrying later`);
      return 'retry';
    }

    await this.writeField('activity', 'WhoopWorkoutStrain', `activity ${match.id}`, strain, () =>
      this.target.intervals.updateActivity(match.id, { WhoopWorkoutStrain: strain })
    );
    return 'done';
  }

  /**
   * Write each date's raw cycle strain to its wellness record. Cycles are
   * fetched once, with a day's margin on each side, and grouped by the local
   * date of their end; the cycle still in progress counts as today.
   */
  async dailyStrain(...dates: string[]): Promise<void> {
    const sorted = [...dates].sort();
    const cycles = await this.target.whoop.getRawCycles(
      addDaysToYMD(sorted[0], -1),
      addDaysToYMD(sorted[sorted.length - 1], 1)
    );
    for (const date of dates) {
      const cycle = cycles.find((c) => c.score_state === 'SCORED' && this.cycleDate(c) === date);
      if (!cycle) {
        logInfo(SCOPE, `${this.label}: no Whoop strain for ${date} — leaving wellness as is`);
        continue;
      }
      await this.writeWellness(date, 'WhoopStrain', cycle.score.strain);
    }
  }

  /** Write a main sleep's performance to the wellness record of the local date it ended. */
  async sleepPerformance(): Promise<void> {
    const sleep = await this.target.whoop.getSleepById(this.event.id);
    if (!sleep) {
      logInfo(SCOPE, `${this.label}: sleep not found or not scored — skipping WhoopSleepPerformance`);
      return;
    }
    if (sleep.nap) {
      logInfo(SCOPE, `${this.label}: nap — skipping WhoopSleepPerformance`);
      return;
    }
    const performance = sleep.score.sleep_performance_percentage;
    if (performance === undefined || performance === null) {
      logInfo(SCOPE, `${this.label}: no sleep performance — skipping WhoopSleepPerformance`);
      return;
    }
    const date = this.offsetDate(sleep.end, sleep.timezone_offset);
    if (date) await this.writeWellness(date, 'WhoopSleepPerformance', performance);
  }

  /**
   * Write the recovery score to the wellness record of the local date its
   * sleep ended. A recovery event carries the sleep's UUID, not the recovery's.
   */
  async recovery(): Promise<void> {
    const sleep = await this.target.whoop.getSleepById(this.event.id);
    if (!sleep) {
      logInfo(SCOPE, `${this.label}: sleep not found or not scored — skipping WhoopRecovery`);
      return;
    }
    const recovery = await this.target.whoop.getRecoveryForCycle(sleep.cycle_id);
    if (!recovery) {
      logInfo(SCOPE, `${this.label}: no scored recovery for cycle ${sleep.cycle_id} — skipping WhoopRecovery`);
      return;
    }
    const date = this.offsetDate(sleep.end, sleep.timezone_offset);
    if (date) await this.writeWellness(date, 'WhoopRecovery', recovery.score.recovery_score);
  }

  private cycleDate(cycle: WhoopCycle): string {
    return cycle.end ? formatYMDInTimezone(new Date(cycle.end), this.timezone) : this.today;
  }

  /** The local date under Whoop's offset, or null (reported) when the offset can't be read: a retry can't fix it. */
  private offsetDate(timestamp: string, offset: string): string | null {
    try {
      return formatYMDFromOffset(timestamp, offset);
    } catch (error) {
      logError(SCOPE, `${this.label}: unreadable timezone offset ${JSON.stringify(offset)} — skipping`, error);
      return null;
    }
  }

  private writeWellness(date: string, code: string, value: number): Promise<void> {
    return this.writeField('wellness', code, `wellness ${date}`, value, () =>
      this.target.intervals.updateWellness(date, { [code]: value })
    );
  }

  /**
   * Write one custom field, unless the athlete hasn't created it. A 422 also
   * means a missing field, so it's logged and skipped; any other error throws.
   */
  private async writeField(
    kind: 'wellness' | 'activity',
    code: string,
    targetName: string,
    value: number,
    write: () => Promise<unknown>
  ): Promise<void> {
    if (!(await this.target.intervals.hasCustomField(kind, code))) {
      logInfo(SCOPE, `${this.label}: no ${code} custom field in Intervals.icu — skipping ${targetName}`);
      return;
    }
    try {
      await write();
    } catch (error) {
      if (!isMissingCustomFieldError(error)) throw error;
      logWarn(SCOPE, `${this.label}: Intervals.icu rejected ${code} on ${targetName} (422)`, error);
      return;
    }
    logInfo(SCOPE, `${this.label}: updated ${targetName} ${code}=${value}`);
  }
}
