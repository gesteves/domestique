/**
 * Hint generators for workout-related tools.
 * These hints guide the LLM on what other tools to call for deeper analysis.
 */

import type { HintGenerator } from '../hints.js';
import type {
  PlannedWorkout,
  TodaysPlannedWorkoutsResponse,
  TodaysActivitiesResponse,
  TodaysWorkouts,
  DailySummary,
  DataStatus,
  WorkoutWithWhoop,
} from '../../types/index.js';

/** Response type for upcoming activities (subset used by hints) */
interface UpcomingActivitiesResponse {
  workouts: PlannedWorkout[];
  unavailable_sources?: string[];
}

/**
 * Find TR runs that aren't in any other calendar. The lists are merged: a
 * run that's also in Intervals.icu carries that copy, and one that's also in
 * Stride is listed as the Stride session.
 */
function findUnsyncedTRRuns(workouts: PlannedWorkout[]): PlannedWorkout[] {
  return workouts.filter(
    (w) =>
      w.source === 'trainerroad' &&
      w.sport === 'Running' &&
      !w.also_planned_in?.some((copy) => copy.source === 'intervals.icu')
  );
}

/**
 * Shared message for TrainerRoad runs that have no Intervals.icu or Stride
 * copy yet. Returns undefined when every TR run has one.
 */
function unsyncedRunsHint(workouts: PlannedWorkout[]): string | undefined {
  const unsyncedRuns = findUnsyncedTRRuns(workouts);
  if (unsyncedRuns.length === 0) return undefined;

  return (
    `Found ${unsyncedRuns.length} TrainerRoad running workout(s) that could be synced to Intervals.icu ` +
    `for structured execution on Zwift/Garmin. You can offer to sync these using the sync_trainerroad_runs ` +
    `or create_workout (sport: "running") tools. First fetch the user's running pace zones via get_sports_settings.`
  );
}

/**
 * Hint for syncing TR runs to ICU.
 * Guides LLM to offer syncing unsynced TrainerRoad runs.
 */
export const trainerroadSyncHint: HintGenerator<TodaysPlannedWorkoutsResponse | UpcomingActivitiesResponse> = (
  data
) => {
  // Without Intervals.icu's calendar every TrainerRoad run looks unsynced.
  if (data.unavailable_sources?.includes('intervals.icu')) return undefined;
  return unsyncedRunsHint(data.workouts);
};

/** The workout lists both today tools share. */
interface TodaysWorkoutsResponse {
  workouts: TodaysWorkouts;
  data_status?: DataStatus;
}

/**
 * Hint for syncing TR runs to ICU from either today tool (both carry
 * `workouts.planned`).
 */
export const todaysSyncHint: HintGenerator<TodaysWorkoutsResponse> = (data) => {
  // A calendar failed to load, possibly Intervals.icu's: every run could look unsynced.
  if (data.data_status?.planned_workouts === 'fetch_failed') return undefined;
  return unsyncedRunsHint(data.workouts.planned);
};

/**
 * The daily summary returns completed workouts in the list shape; point at
 * the detail tool only when there's something completed to drill into.
 */
export const dailySummaryWorkoutDetailHint: HintGenerator<DailySummary> = (data) => {
  if (data.workouts.completed.length === 0) return undefined;
  return `For intervals, notes, and weather on today's completed workouts, call get_workout_details with its id.`;
};

/** Hint generators for the daily summary. */
export const dailySummaryHints: HintGenerator<DailySummary>[] = [
  todaysSyncHint,
  dailySummaryWorkoutDetailHint,
];

/** Response type for activity history */
interface ActivityHistoryResponse {
  workouts: WorkoutWithWhoop[];
}

/**
 * Hint for drilling into activity history details.
 * Guides LLM on which tools to call for deeper workout analysis.
 */
export const activityHistoryHint: HintGenerator<ActivityHistoryResponse | WorkoutWithWhoop[]> = (data) => {
  const workouts = Array.isArray(data) ? data : data.workouts;
  if (workouts.length === 0) return undefined;

  return `For intervals, notes, and weather on any of these workouts, call get_workout_details with its id.`;
};

/**
 * Combined hint generators for activity history.
 */
export const activityHistoryHints: HintGenerator<ActivityHistoryResponse | WorkoutWithWhoop[]>[] = [
  activityHistoryHint,
];

/**
 * Combined hint generators for today's activities.
 */
export const todaysActivitiesHints: HintGenerator<TodaysActivitiesResponse>[] = [
  todaysSyncHint,
];
