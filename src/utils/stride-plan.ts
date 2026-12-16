import type { IntervalsClient } from '../clients/intervals.js';
import type { StrideActivity, StrideClient, StrideSessionReview } from '../clients/stride.js';
import type { NormalizedWorkout, PlannedWorkout } from '../types/index.js';
import type { TrainerRoadClient } from '../clients/trainerroad.js';
import { logWarn } from './logger.js';
import { findPlannedSession } from './stride-match.js';
import { boundsFromLaps, planIntervals, type PlanIntervalsResult, type RecordingSamples } from './stride-intervals.js';
import { orderedSegments, type StrideThresholds } from './stride-steps.js';
import { durationSeconds, mergePlannedWorkoutSources, workoutNamesOverlap } from './workout-utils.js';

const SCOPE = 'StridePlan';

type CompletedActivity = Pick<NormalizedWorkout, 'start_time' | 'end_time' | 'activity_type' | 'name'>;

/** The athlete's TrainerRoad calendar, for athletes who plan in both apps. */
export interface TrainerRoadPlan {
  trainerroad: Pick<TrainerRoadClient, 'getPlannedWorkouts'> | null;
  timezone: string;
}

/**
 * The planned Stride session a completed activity carried out, or null.
 * With a TrainerRoad calendar too, an activity that carried out a workout
 * planned only there has none, even when Stride has another session of the
 * same sport that day.
 */
export async function plannedSessionFor(
  stride: StrideClient,
  activity: CompletedActivity,
  plan: TrainerRoadPlan | null = null
): Promise<StrideActivity | null> {
  const date = activity.start_time.slice(0, 10);
  const sessions = await stride.listActivities(date, date);
  const session = findPlannedSession(activity, sessions);
  if (!session || !plan?.trainerroad) return session;

  const trWorkouts = await plan.trainerroad.getPlannedWorkouts(date, date, plan.timezone).catch((error) => {
    logWarn(SCOPE, "Couldn't read the TrainerRoad workouts to tell the two plans apart", error);
    return [] as PlannedWorkout[];
  });
  const strideWorkouts = sessions
    .map((s) => stride.toPlannedWorkout(s, plan.timezone))
    .filter((w): w is PlannedWorkout => w !== null);
  const merged = mergePlannedWorkoutSources([strideWorkouts, trWorkouts]);

  const isNamed = (w: PlannedWorkout) =>
    [w, ...(w.also_planned_in ?? [])].some((copy) => workoutNamesOverlap(copy.name, activity.name));
  // Zwift names the app a workout came from: "Zwift - TrainerRoad: Parker".
  // A workout played from TrainerRoad is a Stride session only if it's in both.
  const named = merged.find((w) => w.id === session.id && isNamed(w));
  if (named) return session;
  if (/trainerroad/i.test(activity.name ?? '')) return null;

  const onlyInTrainerRoad = merged.filter((w) => w.source === 'trainerroad' && w.sport === activity.activity_type);
  if (onlyInTrainerRoad.some(isNamed)) return null;
  // Stride paired the recording with the session itself.
  if (session.started_at) return session;
  // Nothing names the workout: it's the one whose planned duration is closest.
  const elapsed = activity.end_time ? (Date.parse(activity.end_time) - Date.parse(activity.start_time)) / 1000 : null;
  const planned = session.planned_duration_seconds;
  if (!elapsed || !planned) return session;
  const closer = onlyInTrainerRoad.some((w) => {
    const seconds = durationSeconds(w.expected_duration);
    return seconds !== null && Math.abs(seconds - elapsed) < Math.abs(planned - elapsed);
  });
  return closer ? null : session;
}

/** Whether Stride has a recording of the session it may share (not Garmin's). */
function hasSharedRecording(session: StrideActivity): boolean {
  return Boolean(session.started_at) && session.recording_withheld !== true;
}

/** A planned session with how the athlete carried it out, for the workout analysis. */
export type PlannedSessionDetails = PlannedWorkout & StrideSessionReview;

/**
 * The plan behind a completed activity, for the analysis: the planned
 * session with its steps, plus Stride's compliance and insight when Stride
 * has the recording. Null when no planned Stride session matches.
 */
export async function plannedDetailsFor(
  stride: StrideClient,
  activity: CompletedActivity,
  timezone: string,
  trainerroad: TrainerRoadPlan['trainerroad'] = null
): Promise<PlannedSessionDetails | null> {
  const session = await plannedSessionFor(stride, activity, { trainerroad, timezone });
  const planned = session ? stride.toPlannedWorkout(session, timezone) : null;
  if (!session || !planned) return null;

  const [steps, review] = await Promise.all([
    stride.getPlannedSteps(session.id).catch((error) => {
      logWarn(SCOPE, `Couldn't read the steps of Stride session ${session.id}`, error);
      return null;
    }),
    hasSharedRecording(session)
      ? stride.getSessionReview(session.id).catch((error) => {
          logWarn(SCOPE, `Couldn't read Stride's review of session ${session.id}`, error);
          return null;
        })
      : Promise.resolve(null),
  ]);
  return { ...planned, ...(steps ? { steps } : {}), ...(review ?? {}) };
}

/** The recording's elapsed time and distance per sample, gaps filled with the last value. */
async function recordingSamples(intervals: IntervalsClient, activityId: string): Promise<RecordingSamples | null> {
  const streams = await intervals.getActivityStreams(activityId, ['distance']);
  const time = streams.find((s) => s.type === 'time')?.data;
  const distance = streams.find((s) => s.type === 'distance')?.data;
  if (!time?.length || !distance?.length || time.length !== distance.length) return null;
  const samples: RecordingSamples = { time: [], distance: [] };
  let lastDistance = 0;
  for (let i = 0; i < time.length; i++) {
    const t = time[i];
    if (typeof t !== 'number') continue;
    const d = distance[i];
    if (typeof d === 'number') lastDistance = d;
    samples.time.push(t);
    samples.distance.push(lastDistance);
  }
  return samples;
}

/** Intervals for a completed activity from its planned Stride session, with the session they came from. */
export type PlanIntervalsForActivity = (PlanIntervalsResult & { ok: true; session: StrideActivity }) | { ok: false; reason: string };

/**
 * Where each step of the planned Stride session fell on a completed
 * activity: from Stride's laps of the recording when they line up with the
 * steps, otherwise from the steps' durations and distances.
 */
export async function intervalsFromPlan(
  intervals: IntervalsClient,
  stride: StrideClient,
  activityId: string,
  trainerroad: TrainerRoadPlan['trainerroad'] = null
): Promise<PlanIntervalsForActivity> {
  const activity = await intervals.getOwnActivitySummary(activityId);
  if (!activity) return { ok: false, reason: 'the activity belongs to another athlete' };
  if (activity.unavailable) return { ok: false, reason: "the activity's data isn't available from Intervals.icu" };
  if (!activity.end_time) return { ok: false, reason: 'the activity has no elapsed time' };

  const plan = trainerroad ? { trainerroad, timezone: await intervals.getAthleteTimezone() } : null;
  const session = await plannedSessionFor(stride, activity, plan);
  if (!session) return { ok: false, reason: 'no planned Stride session matches this activity' };
  const workout = await stride.getActivityWorkout(session.id);
  const steps = orderedSegments(workout?.segments ?? []);
  if (!workout || steps.length === 0) return { ok: false, reason: 'the planned Stride session has no structured workout' };

  const laps = hasSharedRecording(session)
    ? await stride.getActivityLaps(session.id).catch((error) => {
        logWarn(SCOPE, `Couldn't read the laps of Stride session ${session.id}`, error);
        return null;
      })
    : null;
  const lapsFit = laps !== null && laps.length > 0 && boundsFromLaps(steps, laps) !== null;
  const samples =
    !lapsFit && steps.some((s) => s.duration_unit === 'meters') ? await recordingSamples(intervals, activityId) : null;
  const thresholds = await stride.getThresholds(workout.type ?? '').catch((error) => {
    logWarn(SCOPE, "Couldn't read Stride thresholds to type the intervals", error);
    return {} as StrideThresholds;
  });

  const result = planIntervals({
    steps,
    base: workout.base,
    thresholds,
    elapsedSeconds: (Date.parse(activity.end_time) - Date.parse(activity.start_time)) / 1000,
    laps,
    samples,
  });
  return result.ok ? { ...result, session } : result;
}

/**
 * Replace a completed activity's intervals in Intervals.icu with the steps
 * of its planned Stride session. Returns what was done, or why not.
 */
export async function stampPlanIntervals(
  intervals: IntervalsClient,
  stride: StrideClient,
  activityId: string,
  trainerroad: TrainerRoadPlan['trainerroad'] = null
): Promise<PlanIntervalsForActivity> {
  const result = await intervalsFromPlan(intervals, stride, activityId, trainerroad);
  if (result.ok) await intervals.updateActivityIntervals(activityId, result.intervals, true);
  return result;
}
