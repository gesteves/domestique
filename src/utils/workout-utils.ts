import { logWarn } from './logger.js';
import { findMatchingGarminActivity, findMatchingWhoopActivity } from './activity-matcher.js';
import type { IntervalsClient } from '../clients/intervals.js';
import type { WhoopClient } from '../clients/whoop.js';
import { garminActivityUrl, type GarminClient, type GarminActivityDetail } from '../clients/garmin.js';
import type { TrainerRoadClient } from '../clients/trainerroad.js';
import type {
  PlannedWorkout,
  PlannedWorkoutCopy,
  PlannedWorkoutSource,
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
 * The UID of the TrainerRoad run an Intervals.icu event mirrors, if it does:
 * a running workout tagged domestique with the TrainerRoad workout's ID. Other
 * apps set `external_id` on their own workouts, so it isn't enough by itself.
 */
export function mirroredTrainerRoadUid(event: {
  category?: string;
  type?: string;
  tags?: string[];
  external_id?: string;
}): string | undefined {
  const isTaggedRun =
    event.category === 'WORKOUT' && /Run$/.test(event.type ?? '') && event.tags?.includes(DOMESTIQUE_TAG);
  return isTaggedRun ? event.external_id || undefined : undefined;
}

/** A workout's name with only its letters and digits, for comparing names across apps. */
export function comparableName(name: string | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Whether one name contains the other, ignoring case and punctuation. */
export function workoutNamesOverlap(a: string | undefined, b: string | undefined): boolean {
  const x = comparableName(a);
  const y = comparableName(b);
  return x !== '' && y !== '' && (x.includes(y) || y.includes(x));
}

/** An `h:mm:ss` duration in seconds, or null. */
export function durationSeconds(duration: string | undefined): number | null {
  const match = /^(\d+):(\d{2}):(\d{2})$/.exec(duration ?? '');
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

/** How far apart two planned durations may be, as a share of the longer one, and still be the same workout. */
const DURATION_TOLERANCE = 0.1;

/** Whether two durations are about the same, or null when either is unknown. */
function similarDuration(a: PlannedWorkout, b: PlannedWorkout): boolean | null {
  const x = durationSeconds(a.expected_duration);
  const y = durationSeconds(b.expected_duration);
  if (!x || !y) return null;
  return Math.abs(x - y) <= Math.max(x, y) * DURATION_TOLERANCE;
}

/**
 * How sure it is that two planned workouts are the same one in two apps:
 * 3 when one links to the other, 2 when their names overlap, 1 when their
 * load or duration agrees, and 0 when they're different workouts.
 */
function workoutSimilarity(a: PlannedWorkout, b: PlannedWorkout): 0 | 1 | 2 | 3 {
  if (a.scheduled_for.split('T')[0] !== b.scheduled_for.split('T')[0]) return 0;

  // A TrainerRoad workout's ID is its Intervals.icu copy's external_id.
  if (a.external_id && b.external_id && a.external_id === b.external_id) return 3;
  if (a.id && b.external_id === a.id) return 3;
  if (b.id && a.external_id === b.id) return 3;

  if (a.sport && b.sport && a.sport !== b.sport) return 0;
  if (workoutNamesOverlap(a.name, b.name)) return 2;

  const sameDuration = similarDuration(a, b);
  if (a.expected_tss && b.expected_tss) {
    return Math.abs(a.expected_tss - b.expected_tss) < 5 && sameDuration !== false ? 1 : 0;
  }
  // TrainerRoad's runs have no load, and their structured copies in other
  // apps often get another name: the sport and duration are all they share.
  return a.sport && a.sport === b.sport && sameDuration ? 1 : 0;
}

/**
 * Check if two workouts are likely the same (for deduplication): the same
 * day and sport, with linked IDs, overlapping names, or a similar load or
 * duration.
 */
export function areWorkoutsSimilar(a: PlannedWorkout, b: PlannedWorkout): boolean {
  return workoutSimilarity(a, b) > 0;
}

/** The copy of a workout in another app, as its `also_planned_in` entry. */
function copyOf(workout: PlannedWorkout, kept: PlannedWorkout): PlannedWorkoutCopy {
  return {
    source: workout.source,
    id: workout.id,
    name: workout.name,
    ...(workout.trainerroad_uid ? { trainerroad_uid: workout.trainerroad_uid } : {}),
    ...(workout.description && workout.description !== kept.description ? { description: workout.description } : {}),
  };
}

/**
 * Merge planned workouts from several sources, most authoritative first,
 * avoiding duplicates. A workout that's already in an earlier source is
 * folded into that one's `also_planned_in`. Each workout pairs with at most
 * one from each other source, the surest match first, so two sessions on
 * one day never collapse into one.
 */
export function mergePlannedWorkoutSources(sources: PlannedWorkout[][]): PlannedWorkout[] {
  const groups: PlannedWorkout[][] = [];
  for (const source of sources) {
    const pairs = groups.flatMap((group) =>
      source.map((workout) => ({
        group,
        workout,
        score: Math.max(...group.map((member) => workoutSimilarity(member, workout))),
      }))
    );
    const taken = new Set<PlannedWorkout | PlannedWorkout[]>();
    for (const { group, workout, score } of pairs.sort((a, b) => b.score - a.score)) {
      if (score === 0 || taken.has(group) || taken.has(workout)) continue;
      taken.add(group).add(workout);
      group.push(workout);
    }
    for (const workout of source) if (!taken.has(workout)) groups.push([workout]);
  }
  return groups.map(([kept, ...copies]) =>
    copies.length > 0 ? { ...kept, also_planned_in: copies.map((copy) => copyOf(copy, kept)) } : kept
  );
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

/**
 * What a list of workouts leaves out unless it's asked for: zone times, links,
 * and figures that matter when looking into one workout. All of it comes back
 * with get_workout_details.
 */
const DETAIL_ONLY_FIELDS = [
  'end_time',
  'hr_zones', 'power_zones', 'pace_zones', 'heat_zones', 'sweet_spot_time',
  'garmin_connect_url', 'zwift_url', 'strava_url',
  'trimp', 'session_rpe', 'icu_strain_score', 'power_load', 'hr_load', 'pace_load',
  'activity_eftp', 'activity_cp', 'w_prime', 'pmax', 'rolling_ftp', 'rolling_ftp_delta', 'lthr',
  'polarization_index', 'work_above_ftp', 'max_wbal_depletion',
  'power_hr_z2', 'power_hr_z2_time', 'cadence_z2',
  'max_speed', 'max_cadence', 'coasting_time', 'coasting_percentage',
  'elevation_loss', 'average_altitude', 'min_altitude', 'max_altitude',
  'carbs_used', 'weight', 'resting_hr',
] as const satisfies ReadonlyArray<keyof NormalizedWorkout>;

/**
 * A workout as get_activity_history and search_activities list it. A long
 * list in full is more than clients take in, so without `details` it keeps
 * what tells workouts apart and compares them.
 */
export function toListedWorkout<T extends NormalizedWorkout & Partial<Pick<WorkoutWithWhoop, 'whoop' | 'garmin'>>>(
  workout: T,
  details = false
): T {
  if (details) return withZoneTimesOnly(workout);
  const listed: T = { ...workout };
  for (const field of DETAIL_ONLY_FIELDS) delete listed[field];
  if (workout.whoop) listed.whoop = { strain_score: workout.whoop.strain_score };
  if (workout.garmin) {
    const effect = workout.garmin.training_effect;
    listed.garmin = {
      activity_id: workout.garmin.activity_id,
      ...(effect ? { training_effect: { aerobic: effect.aerobic, anaerobic: effect.anaerobic, label: effect.label } } : {}),
    };
  }
  return listed;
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
 * Fetch planned workouts from TrainerRoad and Intervals.icu in parallel,
 * then merge and deduplicate them: TrainerRoad's win, since they have more
 * detail than their Intervals.icu copies. A source that fails is left out
 * and named in `unavailable_sources`.
 */
export async function fetchAndMergePlannedWorkouts(
  intervals: IntervalsClient,
  trainerroad: TrainerRoadClient | null,
  startDate: string,
  endDate: string,
  timezone: string
): Promise<PlannedWorkoutsResult> {
  const unavailable: PlannedWorkoutSource[] = [];
  const orEmpty = (source: PlannedWorkoutSource, what: string) => (e: unknown): PlannedWorkout[] => {
    logWarn('WorkoutUtils', `Error fetching ${what}`, e);
    unavailable.push(source);
    return [];
  };
  const [trWorkouts, icuWorkouts] = await Promise.all([
    trainerroad?.getPlannedWorkouts(startDate, endDate, timezone).catch(orEmpty('trainerroad', 'TrainerRoad workouts')) ??
      Promise.resolve([]),
    intervals.getPlannedEvents(startDate, endDate).catch(orEmpty('intervals.icu', 'Intervals.icu events')),
  ]);
  return {
    workouts: mergePlannedWorkoutSources([trWorkouts, icuWorkouts]),
    unavailable_sources: unavailable,
  };
}

/**
 * Merged planned workouts, and the sources that failed to load: when any did,
 * the list is incomplete, and an empty list doesn't mean nothing is planned.
 */
export interface PlannedWorkoutsResult {
  workouts: PlannedWorkout[];
  unavailable_sources: PlannedWorkoutSource[];
}
