import { logWarn } from './logger.js';
import { findMatchingGarminActivity, findMatchingWhoopActivity } from './activity-matcher.js';
import type { IntervalsClient } from '../clients/intervals.js';
import type { WhoopClient } from '../clients/whoop.js';
import { garminActivityUrl, type GarminClient, type GarminActivityDetail } from '../clients/garmin.js';
import type { TrainerRoadClient } from '../clients/trainerroad.js';
import type { StrideClient } from '../clients/stride.js';
import type {
  PlannedWorkout,
  NormalizedWorkout,
  StrainActivity,
  WhoopMatchedData,
  WorkoutWithWhoop,
  GarminMatchedData,
  ActivityType,
} from '../types/index.js';

/** Tag used to identify Domestique-created workouts */
export const DOMESTIQUE_TAG = 'domestique';

/**
 * Check if two workouts are likely the same (for deduplication).
 * Compares by date, external_id, name similarity, and TSS.
 */
export function areWorkoutsSimilar(a: PlannedWorkout, b: PlannedWorkout): boolean {
  // Same day check
  const dateA = a.scheduled_for.split('T')[0];
  const dateB = b.scheduled_for.split('T')[0];
  if (dateA !== dateB) return false;

  // External ID match (highest confidence) - check if TR id matches ICU external_id
  if (a.external_id && b.external_id && a.external_id === b.external_id) return true;
  if (a.id && b.external_id === a.id) return true;
  if (b.id && a.external_id === b.id) return true;

  // Similar name check (fuzzy)
  const nameA = a.name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const nameB = b.name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (nameA.includes(nameB) || nameB.includes(nameA)) return true;

  // Similar TSS check
  if (a.expected_tss && b.expected_tss) {
    const tssDiff = Math.abs(a.expected_tss - b.expected_tss);
    if (tssDiff < 5) return true;
  }

  return false;
}

/**
 * Merge planned workouts from several sources, most authoritative first,
 * avoiding duplicates: a workout is kept unless it matches one already kept
 * from an earlier source.
 */
export function mergePlannedWorkoutSources(sources: PlannedWorkout[][]): PlannedWorkout[] {
  const merged: PlannedWorkout[] = [];
  for (const source of sources) {
    const earlier = [...merged];
    for (const workout of source) {
      if (!earlier.some((kept) => areWorkoutsSimilar(kept, workout))) merged.push(workout);
    }
  }
  return merged;
}

/**
 * Merge workouts from TrainerRoad and Intervals.icu, avoiding duplicates.
 * Prefers TrainerRoad workouts when duplicates are detected (has more detail).
 */
export function mergeWorkouts(
  trainerroad: PlannedWorkout[],
  intervals: PlannedWorkout[]
): PlannedWorkout[] {
  return mergePlannedWorkoutSources([trainerroad, intervals]);
}

/**
 * Find and match a Whoop activity to an Intervals.icu workout.
 * Returns the matched Whoop data or null if no match found.
 */
export function matchWhoopActivity(
  workout: NormalizedWorkout,
  whoopActivities: StrainActivity[]
): WhoopMatchedData | null {
  const match = findMatchingWhoopActivity(workout, whoopActivities);
  if (!match) return null;

  return {
    id: match.id,
    strain_score: match.strain_score,
    average_heart_rate: match.average_heart_rate,
    max_heart_rate: match.max_heart_rate,
    calories: match.calories,
    distance: match.distance,
    elevation_gain: match.elevation_gain,
    zone_durations: match.zone_durations,
  };
}

/**
 * Enrich workouts with matched Whoop activity data.
 * Fetches Whoop activities for the date range and matches them to workouts.
 *
 * On Whoop fetch failure, each returned workout is marked with `whoop_unavailable: true`
 * so consumers (and the LLM) can distinguish "no Whoop match" from "Whoop fetch errored" —
 * the latter is otherwise indistinguishable from a user with no Whoop activity.
 */
export async function enrichWorkoutsWithWhoop(
  workouts: NormalizedWorkout[],
  whoop: WhoopClient | null,
  startDate: string,
  endDate: string
): Promise<WorkoutWithWhoop[]> {
  if (!whoop) {
    return workouts.map((w) => attachWhoop(w, { whoop: null }));
  }
  try {
    const whoopActivities = await whoop.getWorkouts(startDate, endDate);
    return workouts.map((w) => attachWhoop(w, { whoop: matchWhoopActivity(w, whoopActivities) }));
  } catch (error) {
    logWarn('WorkoutUtils', 'Error fetching Whoop activities for matching', error);
    return workouts.map((w) => attachWhoop(w, { whoop: null, whoop_unavailable: true }));
  }
}

/**
 * Enrich completed workouts with everything matched from other platforms:
 * Whoop strain and, when the athlete set up Garmin, Garmin's Training Effect.
 * The two fetches run in parallel. `garminDetail` adds Garmin's per-activity
 * extras (stamina, step speed loss, impact load), one request per matched
 * activity, so only single-workout views ask for it.
 */
export async function enrichCompletedWorkouts(
  workouts: NormalizedWorkout[],
  sources: { whoop: WhoopClient | null; garmin?: GarminClient | null },
  startDate: string,
  endDate: string,
  opts: { garminDetail?: boolean } = {}
): Promise<WorkoutWithWhoop[]> {
  const [withWhoop, garminFields] = await Promise.all([
    enrichWorkoutsWithWhoop(workouts, sources.whoop, startDate, endDate),
    sources.garmin
      ? matchGarminActivities(workouts, sources.garmin, startDate, endDate, opts.garminDetail ?? false)
      : Promise.resolve(null),
  ]);
  if (!garminFields) return withWhoop;
  return withWhoop.map((w, i) => attachMatched(w, garminFields[i]));
}

/**
 * Garmin fields for each workout, in order. On a Garmin fetch failure every
 * workout gets `garmin_unavailable: true`, so "no match" and "couldn't check"
 * stay distinguishable, the same as Whoop.
 */
async function matchGarminActivities(
  workouts: NormalizedWorkout[],
  garmin: GarminClient,
  startDate: string,
  endDate: string,
  detail: boolean
): Promise<Pick<WorkoutWithWhoop, 'garmin' | 'garmin_unavailable'>[]> {
  if (workouts.length === 0) return [];
  let activities;
  try {
    activities = await garmin.getActivities(startDate, endDate);
  } catch (error) {
    logWarn('WorkoutUtils', 'Error fetching Garmin activities for matching', error);
    return workouts.map(() => ({ garmin: null, garmin_unavailable: true }));
  }

  const matches = workouts.map((w) => findMatchingGarminActivity(w, activities));
  const details = await Promise.all(
    matches.map(async (match): Promise<GarminActivityDetail | null> => {
      if (!detail || !match) return null;
      try {
        return await garmin.getActivityDetail(match.id);
      } catch (error) {
        logWarn('WorkoutUtils', `Error fetching Garmin activity ${match.id} detail`, error);
        return null;
      }
    })
  );

  return matches.map((match, i) => {
    if (!match) return { garmin: null };
    const data: GarminMatchedData = {
      activity_id: match.id,
      ...(match.training_effect ? { training_effect: match.training_effect } : {}),
      ...(details[i] ?? {}),
      url: garminActivityUrl(match.id),
    };
    return { garmin: data };
  });
}

/** Provenance/link fields that should stay at the end of a workout object. */
const TRAILING_WORKOUT_KEYS = ['source', 'intervals_icu_url', 'garmin_connect_url', 'zwift_url', 'strava_url'] as const;

/**
 * Add the Whoop match to a workout while keeping provenance and links as the
 * last keys, so the model reads the matched strain alongside the metrics
 * rather than after a block of URLs.
 */
function attachWhoop(
  workout: NormalizedWorkout,
  whoopFields: Pick<WorkoutWithWhoop, 'whoop' | 'whoop_unavailable'>
): WorkoutWithWhoop {
  return attachMatched(workout, whoopFields);
}

/** Insert matched-platform fields just before a workout's provenance and links. */
function attachMatched<W extends NormalizedWorkout, F extends object>(workout: W, fields: F): W & F {
  const body: Record<string, unknown> = { ...(workout as object) };
  const trailing: Record<string, unknown> = {};
  for (const key of TRAILING_WORKOUT_KEYS) {
    if (key in body) {
      trailing[key] = body[key];
      delete body[key];
    }
  }
  return { ...body, ...fields, ...trailing } as W & F;
}

/**
 * List views keep only each zone's name and time; the zone bounds are the
 * same on every activity and come back with get_workout_details.
 */
export function withZoneTimesOnly<T extends Pick<NormalizedWorkout, 'hr_zones' | 'power_zones' | 'pace_zones' | 'heat_zones'>>(
  workout: T
): T {
  const strip = <Z extends { name: string; time_in_zone?: string }>(zones?: Z[]) =>
    zones?.map((z) => ({ name: z.name, time_in_zone: z.time_in_zone })) as Z[] | undefined;
  return {
    ...workout,
    hr_zones: strip(workout.hr_zones),
    power_zones: strip(workout.power_zones),
    pace_zones: strip(workout.pace_zones),
    heat_zones: strip(workout.heat_zones),
  };
}

// ============================================
// Sport Type Normalization
// ============================================

const SPORT_MAP: Record<string, string> = {
  Cycling: 'cycling',
  Running: 'running',
  Swimming: 'swimming',
  Skiing: 'skiing',
  Hiking: 'hiking',
  Rowing: 'rowing',
  Strength: 'strength',
};

/**
 * Normalize an ActivityType to a lowercase sport string.
 */
export function normalizeActivityTypeToSport(activityType: string): string {
  return SPORT_MAP[activityType] ?? 'other';
}

/**
 * Convert a lowercase sport string to its ActivityType.
 * Returns undefined if no match found.
 */
export function sportToActivityType(sport: string): ActivityType | undefined {
  const entry = Object.entries(SPORT_MAP).find(([, v]) => v === sport);
  return entry?.[0] as ActivityType | undefined;
}

// ============================================
// Planned Workout Fetching
// ============================================

/**
 * Fetch planned workouts from Stride, TrainerRoad and Intervals.icu in
 * parallel, then merge and deduplicate them: Stride's sessions win, then
 * TrainerRoad's (both have more detail than their Intervals.icu copies).
 * Gracefully handles fetch failures from any source.
 */
export async function fetchAndMergePlannedWorkouts(
  intervals: IntervalsClient,
  trainerroad: TrainerRoadClient | null,
  startDate: string,
  endDate: string,
  timezone: string,
  stride: StrideClient | null = null
): Promise<PlannedWorkout[]> {
  const [strideWorkouts, trWorkouts, icuWorkouts] = await Promise.all([
    stride?.getPlannedWorkouts(startDate, endDate, timezone).catch((e) => {
      logWarn('WorkoutUtils', 'Error fetching Stride sessions', e);
      return [];
    }) ?? Promise.resolve([]),
    trainerroad?.getPlannedWorkouts(startDate, endDate, timezone).catch((e) => {
      logWarn('WorkoutUtils', 'Error fetching TrainerRoad workouts', e);
      return [];
    }) ?? Promise.resolve([]),
    intervals.getPlannedEvents(startDate, endDate).catch((e) => {
      logWarn('WorkoutUtils', 'Error fetching Intervals.icu events', e);
      return [];
    }),
  ]);
  return mergePlannedWorkoutSources([strideWorkouts, trWorkouts, icuWorkouts]);
}
