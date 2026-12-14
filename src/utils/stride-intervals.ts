import type { StrideLap, StrideSegment } from '../clients/stride.js';
import type { ActivityIntervalInput } from '../types/index.js';
import { targetKind, type StrideThresholds } from './stride-steps.js';

/**
 * How short of the plan a recording may fall and still get the plan's
 * intervals: a step cut a little short at the end is fine, a session
 * abandoned halfway isn't.
 */
export const PLAN_SHORTFALL = 0.05;

/** Where on the recording each step fell, or why that couldn't be told. */
export type PlanIntervalsResult =
  | { ok: true; intervals: ActivityIntervalInput[]; method: 'laps' | 'durations' }
  | { ok: false; reason: string };

/** The recorded samples the timing reads when a step is a distance. */
export interface RecordingSamples {
  /** Elapsed seconds of each sample. */
  time: number[];
  /** Distance covered at each sample, in meters. */
  distance: number[];
}

/** Share of the step's threshold at which a step is work, not recovery, by what the target is relative to. */
const WORK_FROM: Record<string, number> = { ftp: 76, cp: 76, pace_pct: 76, threshold_hr: 90, max_hr: 80 };

function midpoint(segment: StrideSegment): number {
  if (segment.ramp_start != null && segment.ramp_end != null) return (segment.ramp_start + segment.ramp_end) / 2;
  return (segment.low_target + (segment.high_target ?? segment.low_target)) / 2;
}

/**
 * Each step's interval type. A step at or above roughly the top of zone 2
 * is WORK; easier steps and rests are RECOVERY. Targets in watts, bpm or
 * absolute pace are read against the athlete's threshold, or, without one,
 * against the workout's hardest step.
 */
export function stepTypes(
  steps: StrideSegment[],
  base: string | undefined,
  thresholds: StrideThresholds
): Array<'WORK' | 'RECOVERY'> {
  const kinds = steps.map((s) => targetKind(base, s.target_unit));
  // Pace runs backwards (lower is harder), so it's compared as speed.
  const effort = (segment: StrideSegment, kind: string | null): number => {
    const mid = midpoint(segment);
    return kind === 'pace' && mid > 0 ? 1 / mid : mid;
  };
  const hardest = Math.max(...steps.map((s, i) => effort(s, kinds[i])));

  return steps.map((step, i) => {
    const kind = kinds[i];
    const mid = midpoint(step);
    if (mid <= 0) return 'RECOVERY';
    let percent: number;
    let workFrom = 76;
    if (kind && kind in WORK_FROM) {
      percent = mid;
      workFrom = WORK_FROM[kind];
    } else if (kind === 'watts' && thresholds.ftp) {
      percent = (mid / thresholds.ftp) * 100;
    } else if (kind === 'pace' && thresholds.thresholdPace) {
      percent = (thresholds.thresholdPace / mid) * 100;
    } else if (kind === 'bpm' && thresholds.thresholdHr) {
      percent = (mid / thresholds.thresholdHr) * 100;
      workFrom = WORK_FROM.threshold_hr;
    } else {
      percent = hardest > 0 ? (effort(step, kind) / hardest) * 100 : 0;
      workFrom = 80;
    }
    return percent >= workFrom ? 'WORK' : 'RECOVERY';
  });
}

function toIntervals(
  steps: StrideSegment[],
  bounds: Array<[number, number]>,
  types: Array<'WORK' | 'RECOVERY'>
): ActivityIntervalInput[] {
  return bounds.flatMap(([start, end], i) =>
    end > start
      ? [{ start_time: Math.round(start), end_time: Math.round(end), type: types[i], label: steps[i].name || `Step ${i + 1}` }]
      : []
  );
}

/**
 * Step boundaries from the recording's laps, when the device started a lap
 * at each step: laps tagged with the step they belong to, or exactly one lap
 * per step (Zwift adds one more lap for riding on after the workout, which
 * is left out). Null when the laps don't line up with the steps.
 */
export function boundsFromLaps(steps: StrideSegment[], laps: StrideLap[]): Array<[number, number]> | null {
  const ordered = [...laps].sort((a, b) => a.start_offset_seconds - b.start_offset_seconds);
  const tagged = ordered.filter((lap) => lap.wkt_step_index != null);
  if (tagged.length > 0) {
    const byStep = new Map<number, [number, number]>();
    for (const lap of tagged) {
      const step = lap.wkt_step_index!;
      const seen = byStep.get(step);
      byStep.set(step, seen ? [seen[0], lap.end_offset_seconds] : [lap.start_offset_seconds, lap.end_offset_seconds]);
    }
    if (byStep.size === steps.length) return [...byStep.entries()].sort(([a], [b]) => a - b).map(([, bound]) => bound);
  }
  const perStep = ordered.length === steps.length + 1 ? ordered.slice(0, steps.length) : ordered;
  if (perStep.length !== steps.length) return null;
  return perStep.map((lap) => [lap.start_offset_seconds, lap.end_offset_seconds]);
}

/** Elapsed seconds at which the recording had covered a distance, or null if it never did. */
function timeAtDistance(samples: RecordingSamples, meters: number): number | null {
  for (let i = 0; i < samples.distance.length; i++) {
    if (samples.distance[i] >= meters) return samples.time[i];
  }
  return null;
}

/** Distance covered by an elapsed time. */
function distanceAtTime(samples: RecordingSamples, seconds: number): number {
  let covered = 0;
  for (let i = 0; i < samples.time.length && samples.time[i] <= seconds; i++) covered = samples.distance[i];
  return covered;
}

/**
 * Step boundaries from the steps' own durations and distances, laid end to
 * end from the start of the recording. A step that runs past the end of the
 * recording is cut at the end; if too much of the plan is missing, the
 * result says so.
 */
export function boundsFromPlan(
  steps: StrideSegment[],
  elapsedSeconds: number,
  samples: RecordingSamples | null
): { bounds: Array<[number, number]> } | { reason: string } {
  if (steps.some((s) => s.until_lap_press)) {
    return { reason: 'a step lasts until the lap button, and the recording has no laps to show when it was pressed' };
  }
  const isDistance = (s: StrideSegment) => s.duration_unit === 'meters';
  if (steps.some(isDistance) && !samples) {
    return { reason: 'the plan has distance steps and the recording has no distance data' };
  }

  const planned = { seconds: 0, meters: 0 };
  const missing = { seconds: 0, meters: 0 };
  const bounds: Array<[number, number]> = [];
  let cursor = 0;
  for (const step of steps) {
    let end: number;
    if (isDistance(step)) {
      planned.meters += step.duration;
      const target = distanceAtTime(samples!, cursor) + step.duration;
      const reached = timeAtDistance(samples!, target);
      if (reached === null) {
        missing.meters += target - distanceAtTime(samples!, elapsedSeconds);
        end = elapsedSeconds;
      } else {
        end = reached;
      }
    } else {
      planned.seconds += step.duration;
      end = cursor + step.duration;
      if (end > elapsedSeconds) {
        missing.seconds += end - Math.max(cursor, elapsedSeconds);
        end = elapsedSeconds;
      }
    }
    bounds.push([cursor, Math.max(cursor, end)]);
    cursor = Math.max(cursor, end);
  }

  const short =
    (planned.seconds > 0 && missing.seconds / planned.seconds > PLAN_SHORTFALL) ||
    (planned.meters > 0 && missing.meters / planned.meters > PLAN_SHORTFALL);
  if (short) return { reason: 'the recording is shorter than the plan' };
  return { bounds };
}

/**
 * The plan's steps as intervals on the recording: from the laps when they
 * line up with the steps, otherwise from the steps' durations and distances.
 */
export function planIntervals(options: {
  steps: StrideSegment[];
  base: string | undefined;
  thresholds: StrideThresholds;
  elapsedSeconds: number;
  laps: StrideLap[] | null;
  samples: RecordingSamples | null;
}): PlanIntervalsResult {
  const { steps, base, thresholds, elapsedSeconds, laps, samples } = options;
  if (steps.length === 0) return { ok: false, reason: 'the planned workout has no steps' };
  const types = stepTypes(steps, base, thresholds);

  const fromLaps = laps && laps.length > 0 ? boundsFromLaps(steps, laps) : null;
  if (fromLaps) return { ok: true, intervals: toIntervals(steps, fromLaps, types), method: 'laps' };

  const fromPlan = boundsFromPlan(steps, elapsedSeconds, samples);
  if ('reason' in fromPlan) return { ok: false, reason: fromPlan.reason };
  return { ok: true, intervals: toIntervals(steps, fromPlan.bounds, types), method: 'durations' };
}
