import type { NormalizedWorkout } from '../types/index.js';

/**
 * The message a routine starts with: one plain sentence saying what happened,
 * then the details as JSON on their own line, for the routine to parse. The
 * routine reads everything else through Domestique.
 */
function message(sentence: string, details: Record<string, unknown>): string {
  const defined = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined && value !== null));
  return `${sentence}\n\n${JSON.stringify(defined)}`;
}

/** For an activity uploaded to Intervals.icu. */
export function activityUploadedMessage(activity: Pick<NormalizedWorkout, 'id' | 'name' | 'activity_type' | 'start_time'>): string {
  return message(`Intervals.icu activity ${activity.id} was uploaded.`, {
    trigger: 'activity_uploaded',
    activity_id: activity.id,
    name: activity.name,
    sport: activity.activity_type,
    start_time: activity.start_time,
  });
}

/** What identifies a main sleep and the day it starts. */
export interface ScoredSleep {
  /** The local date the sleep ended, as YYYY-MM-DD. */
  date: string;
  sleepId: string;
  cycleId: string;
}

/** For a recovery Whoop scored. */
export function whoopRecoveryMessage(sleep: ScoredSleep): string {
  return message(`Whoop scored your recovery for ${sleep.date}.`, {
    trigger: 'whoop_recovery',
    date: sleep.date,
    sleep_id: sleep.sleepId,
    cycle_id: sleep.cycleId,
  });
}

/** For a main sleep Whoop scored. */
export function whoopSleepMessage(sleep: ScoredSleep): string {
  return message(`Whoop scored your sleep that ended on ${sleep.date}.`, {
    trigger: 'whoop_sleep',
    date: sleep.date,
    sleep_id: sleep.sleepId,
    cycle_id: sleep.cycleId,
  });
}
