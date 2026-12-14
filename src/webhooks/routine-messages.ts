import type { NormalizedWorkout } from '../types/index.js';
import { formatToISO8601WithTimezone } from '../utils/date-formatting.js';

/**
 * When a routine fires, in the athlete's timezone. A routine's session clock
 * runs in UTC, so without this the routine can't tell "just now" from "last
 * night" for anything after midnight UTC.
 */
export interface RoutineClock {
  /** The moment the routine fires, as epoch milliseconds. */
  now: number;
  /** The athlete's IANA timezone (their Intervals.icu one). */
  timezone: string;
}

/**
 * The message a routine starts with: one plain sentence saying what happened,
 * then the details as JSON on their own line, for the routine to parse. The
 * routine reads everything else through Domestique.
 */
function message(sentence: string, details: Record<string, unknown>, clock: RoutineClock): string {
  const all = {
    ...details,
    current_time: formatToISO8601WithTimezone(clock.now, clock.timezone),
    timezone: clock.timezone,
  };
  const defined = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined && value !== null));
  return `${sentence}\n\n${JSON.stringify(defined)}`;
}

/** For an activity uploaded to Intervals.icu. */
export function activityUploadedMessage(
  activity: Pick<NormalizedWorkout, 'id' | 'name' | 'activity_type' | 'start_time' | 'end_time'>,
  clock: RoutineClock
): string {
  return message(`Intervals.icu activity ${activity.id} was uploaded.`, {
    trigger: 'activity_uploaded',
    activity_id: activity.id,
    name: activity.name,
    sport: activity.activity_type,
    start_time: activity.start_time,
    end_time: activity.end_time,
  }, clock);
}

/** What identifies a main sleep and the day it starts. */
export interface ScoredSleep {
  /** The local date the sleep ended, as YYYY-MM-DD. */
  date: string;
  sleepId: string;
  cycleId: string;
}

/** For a recovery Whoop scored. */
export function whoopRecoveryMessage(sleep: ScoredSleep, clock: RoutineClock): string {
  return message(`Whoop scored your recovery for ${sleep.date}.`, {
    trigger: 'whoop_recovery',
    date: sleep.date,
    sleep_id: sleep.sleepId,
    cycle_id: sleep.cycleId,
  }, clock);
}

/** For a main sleep Whoop scored. */
export function whoopSleepMessage(sleep: ScoredSleep, clock: RoutineClock): string {
  return message(`Whoop scored your sleep that ended on ${sleep.date}.`, {
    trigger: 'whoop_sleep',
    date: sleep.date,
    sleep_id: sleep.sleepId,
    cycle_id: sleep.cycleId,
  }, clock);
}
