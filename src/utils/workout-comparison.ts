/**
 * Rows and deltas for `compare_workouts`: one executed workout against
 * earlier executions of the same one. Works on unformatted
 * {@link ActivityMetrics} and formats for the response.
 */
import type {
  ActivityMetrics,
  ComparedWorkInterval,
  ComparedWorkout,
  WorkIntervalMetrics,
  WorkoutDeltas,
} from '../types/index.js';
import { runningEfficiencyFactor } from './efficiency.js';
import {
  formatDuration,
  formatFeel,
  formatHR,
  formatPace,
  formatPaceChange,
  formatPercent,
  formatPower,
  formatRpe,
  formatSignedChange,
  roundTo,
} from './format-units.js';

export const COMPARE_DEFAULT_LOOKBACK_DAYS = 365;
export const COMPARE_DEFAULT_LIMIT = 8;
export const COMPARE_MAX_LIMIT = 15;
/** Per-interval lists are left out above this many WORK intervals. */
export const COMPARE_MAX_LISTED_INTERVALS = 30;

/** What the workout is measured by: power for rides, pace for runs and swims. */
export type ComparisonKind = 'ride' | 'run' | 'swim' | 'other';

export function comparisonKind(m: ActivityMetrics): ComparisonKind {
  switch (m.activity_type) {
    case 'Cycling': return 'ride';
    case 'Running': return 'run';
    case 'Swimming': return 'swim';
    default: return 'other';
  }
}

/** The numbers a comparison's deltas are taken from. */
export interface ComparisonNumbers {
  average_power?: number;
  normalized_power?: number;
  /** Gradient-adjusted speed when known, else average speed (m/s) */
  speed?: number;
  average_hr?: number;
  efficiency_factor?: number;
  rpe?: number;
  work_power?: number;
  work_speed?: number;
  work_hr?: number;
}

type WorkField = 'average_power' | 'average_hr' | 'average_speed';

/** Mean of one field across WORK intervals, weighted by each interval's time. */
export function timeWeightedMean(work: WorkIntervalMetrics[], field: WorkField): number | undefined {
  let sum = 0;
  let time = 0;
  for (const interval of work) {
    const value = interval[field];
    if (value == null || !(interval.moving_time > 0)) continue;
    sum += value * interval.moving_time;
    time += interval.moving_time;
  }
  return time > 0 ? sum / time : undefined;
}

function efficiencyFor(m: ActivityMetrics, kind: ComparisonKind): number | undefined {
  return kind === 'run' ? runningEfficiencyFactor(m) : m.efficiency_factor;
}

function paceOf(speed: number | undefined, kind: ComparisonKind): string | undefined {
  return speed ? formatPace(1000 / speed, kind === 'swim') : undefined;
}

const usesPace = (kind: ComparisonKind) => kind === 'run' || kind === 'swim';

export function comparisonNumbers(
  m: ActivityMetrics,
  kind: ComparisonKind,
  work: WorkIntervalMetrics[] | null
): ComparisonNumbers {
  return {
    average_power: m.average_power,
    normalized_power: m.normalized_power,
    speed: m.gap || m.average_speed,
    average_hr: m.average_hr,
    efficiency_factor: efficiencyFor(m, kind),
    rpe: m.rpe,
    work_power: work ? timeWeightedMean(work, 'average_power') : undefined,
    work_speed: work ? timeWeightedMean(work, 'average_speed') : undefined,
    work_hr: work ? timeWeightedMean(work, 'average_hr') : undefined,
  };
}

/** The mean of each number across executions, over those that have it. */
export function averageNumbers(list: ComparisonNumbers[]): ComparisonNumbers {
  const keys: Array<keyof ComparisonNumbers> = [
    'average_power', 'normalized_power', 'speed', 'average_hr', 'efficiency_factor', 'rpe',
    'work_power', 'work_speed', 'work_hr',
  ];
  const result: ComparisonNumbers = {};
  for (const key of keys) {
    const values = list.map((n) => n[key]).filter((v): v is number => v != null);
    if (values.length) result[key] = values.reduce((a, b) => a + b, 0) / values.length;
  }
  return result;
}

/** The target minus a reference, for every number both have. */
export function formatDeltas(
  target: ComparisonNumbers,
  reference: ComparisonNumbers,
  kind: ComparisonKind
): WorkoutDeltas {
  const diff = (key: keyof ComparisonNumbers): number | undefined =>
    target[key] != null && reference[key] != null ? target[key]! - reference[key]! : undefined;
  const paceDiff = (key: 'speed' | 'work_speed'): string | undefined =>
    kind === 'run' && target[key] && reference[key]
      ? formatPaceChange(1000 / target[key]! - 1000 / reference[key]!)
      : undefined;
  const signed = (value: number | undefined, unit: string, decimals = 0) =>
    value !== undefined ? formatSignedChange(value, unit, decimals) : undefined;

  return {
    average_power: signed(diff('average_power'), 'W'),
    normalized_power: signed(diff('normalized_power'), 'W'),
    pace: paceDiff('speed'),
    average_heart_rate: signed(diff('average_hr'), 'bpm'),
    efficiency_factor: signed(diff('efficiency_factor'), '', 2),
    rpe: signed(diff('rpe'), '', 1),
    work_interval_power: signed(diff('work_power'), 'W'),
    work_interval_pace: paceDiff('work_speed'),
    work_interval_heart_rate: signed(diff('work_hr'), 'bpm'),
  };
}

export function buildComparedWorkout(
  m: ActivityMetrics,
  kind: ComparisonKind,
  work: WorkIntervalMetrics[] | null,
  whoopStrain: number | undefined,
  listIntervals: boolean
): ComparedWorkout {
  const ef = efficiencyFor(m, kind);
  return {
    id: m.id,
    start_time: m.start_time,
    name: m.name,
    is_indoor: m.is_indoor,
    duration: m.moving_time != null ? formatDuration(m.moving_time) : undefined,
    tss: m.tss,
    intensity_factor: roundTo(m.intensity, 2),
    average_power: m.average_power != null ? formatPower(m.average_power) : undefined,
    normalized_power: m.normalized_power != null ? formatPower(m.normalized_power) : undefined,
    pace: usesPace(kind) ? paceOf(m.average_speed, kind) : undefined,
    gap: kind === 'run' ? paceOf(m.gap, kind) : undefined,
    average_heart_rate: m.average_hr != null ? formatHR(m.average_hr) : undefined,
    efficiency_factor: roundTo(ef, 2),
    hr_decoupling: m.decoupling != null ? formatPercent(m.decoupling, 1) : undefined,
    rpe: m.rpe != null ? formatRpe(m.rpe) : undefined,
    feel: m.feel != null ? formatFeel(m.feel) : undefined,
    whoop_strain: roundTo(whoopStrain, 1),
    work_intervals: work && work.length > 0 ? summarizeWork(work, kind, listIntervals) : undefined,
    intervals_icu_url: `https://intervals.icu/activities/${m.id}`,
  };
}

function summarizeWork(
  work: WorkIntervalMetrics[],
  kind: ComparisonKind,
  listIntervals: boolean
): NonNullable<ComparedWorkout['work_intervals']> {
  const power = timeWeightedMean(work, 'average_power');
  const hr = timeWeightedMean(work, 'average_hr');
  const speed = timeWeightedMean(work, 'average_speed');
  return {
    count: work.length,
    average_power: !usesPace(kind) && power != null ? formatPower(power) : undefined,
    average_pace: usesPace(kind) ? paceOf(speed, kind) : undefined,
    average_heart_rate: hr != null ? formatHR(hr) : undefined,
    intervals: listIntervals
      ? work.map((i): ComparedWorkInterval => ({
          duration: formatDuration(i.moving_time),
          average_power: !usesPace(kind) && i.average_power != null ? formatPower(i.average_power) : undefined,
          average_pace: usesPace(kind) ? paceOf(i.average_speed, kind) : undefined,
          average_heart_rate: i.average_hr != null ? formatHR(i.average_hr) : undefined,
        }))
      : undefined,
  };
}
