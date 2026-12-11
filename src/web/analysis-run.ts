import { IntervalsApiError } from '../errors/index.js';
import {
  isPermanentFireError,
  WorkoutAnalysisApiError,
  WorkoutAnalysisRoutineClient,
  type WorkoutAnalysisRoutineConfig,
} from '../clients/workout-analysis-routine.js';
import { logWarn } from '../utils/logger.js';
import { intervalsClientFor, isAccessDenied, withTimeout, type TokenSource } from './intervals-check.js';

/** What happened when the athlete ran their routine from /settings. */
export type AnalysisRunNow =
  | { status: 'started'; activityId: string }
  /** No activity ID given, and none in the last 90 days. */
  | { status: 'no_activities' }
  /** The activity doesn't exist or isn't the athlete's own. */
  | { status: 'not_found'; activityId: string }
  /** A Strava import: its data isn't in the API, so the routine couldn't read it. */
  | { status: 'strava'; activityId: string }
  /** Domestique can't read the athlete's Intervals.icu data anymore. */
  | { status: 'no_access' }
  | { status: 'unreachable' }
  /** The routine refused the request (bad token or URL). */
  | { status: 'rejected'; httpStatus: number }
  /** The routine didn't answer, or failed in a way worth trying again. */
  | { status: 'failed'; httpStatus?: number };

const ACTIVITY_URL = /^https?:\/\/(?:www\.)?intervals\.icu\/activities\/([^/?#]+)/i;

/**
 * An activity ID from what the athlete typed: the ID itself (`i12345678`)
 * or the activity's Intervals.icu URL.
 * @returns null when it's neither.
 */
export function parseActivityId(input: string): string | null {
  const trimmed = input.trim();
  const id = ACTIVITY_URL.exec(trimmed)?.[1] ?? trimmed;
  return /^i?\d+$/i.test(id) ? id.toLowerCase() : null;
}

/**
 * Start the athlete's analysis routine for one activity now, or their latest
 * when `activityId` is null. Unlike the webhook, this runs even when the
 * activity was analyzed before, and records nothing: it's for trying out
 * changes to the routine.
 */
export async function runAnalysisNow(
  directory: TokenSource,
  athleteId: string,
  routine: WorkoutAnalysisRoutineConfig,
  activityId: string | null
): Promise<AnalysisRunNow> {
  const intervals = await intervalsClientFor(directory, athleteId);
  if (!intervals) return { status: 'no_access' };

  let id: string;
  try {
    if (activityId) {
      const activity = await withTimeout(intervals.getOwnActivitySummary(activityId));
      if (!activity) return { status: 'not_found', activityId };
      if (activity.unavailable) return { status: 'strava', activityId };
      id = activityId;
    } else {
      const latest = await withTimeout(intervals.getLatestActivityId());
      if (!latest) return { status: 'no_activities' };
      id = latest;
    }
  } catch (error) {
    if (isAccessDenied(error)) return { status: 'no_access' };
    if (activityId && error instanceof IntervalsApiError && error.statusCode === 404) {
      return { status: 'not_found', activityId };
    }
    logWarn('Settings', `Couldn't look up the activity to analyze: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 'unreachable' };
  }

  try {
    await new WorkoutAnalysisRoutineClient(routine).fire(id);
    return { status: 'started', activityId: id };
  } catch (error) {
    if (isPermanentFireError(error)) return { status: 'rejected', httpStatus: error.statusCode };
    logWarn('Settings', `Routine didn't start for activity ${id}: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 'failed', httpStatus: error instanceof WorkoutAnalysisApiError ? error.statusCode : undefined };
  }
}
