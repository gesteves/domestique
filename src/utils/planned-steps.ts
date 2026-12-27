/**
 * Turns the steps Intervals.icu parsed from a planned workout into what the
 * planned workout view draws (src/views/planned-workout/). Sent as view data,
 * so the model never sees it.
 *
 * Targets keep the unit they were written in: Intervals.icu only resolves
 * percentages and zones to watts and paces when listing events, not for the
 * one just saved.
 */

import type { IntervalsParsedWorkoutDoc, IntervalsParsedWorkoutStep } from '../clients/intervals.js';
import { formatDistance } from './format-units.js';
import type { PlannedWorkoutSummary } from './workout-check.js';

export type PlannedMetric = 'power' | 'pace' | 'heart_rate';

/** What a chart's y axis counts. Pace is in seconds, so smaller is faster. */
export type PlannedScale = 'pace' | 'watts' | 'bpm' | 'percent' | 'zone';

export interface PlannedAxis {
  metric: PlannedMetric;
  scale: PlannedScale;
  /** As written after a value: "/km", " W", "% FTP". Empty for zones. */
  unit: string;
}

export interface PlannedTarget {
  /** The two ends as numbers, in the axis's unit; for a ramp, where it starts and ends. */
  from: number;
  to: number;
  text: string;
}

export interface PlannedStep {
  name?: string;
  /** Seconds. */
  duration?: number;
  /** For a step set by distance; its duration is then Intervals.icu's estimate. */
  distance?: string;
  target?: PlannedTarget;
  ramp?: boolean;
}

export interface PlannedRepeat {
  name?: string;
  reps: number;
  steps: PlannedStep[];
}

export interface PlannedWorkoutViewData {
  sport?: string;
  indoor?: boolean;
  planned?: PlannedWorkoutSummary;
  /** Left out when the steps can't share one axis, or one has no duration. */
  axis?: PlannedAxis;
  steps?: Array<PlannedStep | PlannedRepeat>;
}

interface RawTarget {
  units?: unknown;
  value?: unknown;
  start?: unknown;
  end?: unknown;
}

/** The axis for a target's unit, or null for one this doesn't know. */
function axisFor(metric: PlannedMetric, units: string): PlannedAxis | null {
  const unit = units.toLowerCase();
  if (/^(?:power|pace|hr)_zone$/.test(unit)) return { metric, scale: 'zone', unit: '' };
  if (metric === 'power') {
    if (unit === 'w' || unit === 'watts') return { metric, scale: 'watts', unit: ' W' };
    if (unit === '%ftp') return { metric, scale: 'percent', unit: '% FTP' };
  }
  if (metric === 'pace') {
    if (unit === 'secs/km') return { metric, scale: 'pace', unit: '/km' };
    if (/^secs\/mi(?:les?)?$/.test(unit)) return { metric, scale: 'pace', unit: '/mi' };
    if (unit === '%pace') return { metric, scale: 'percent', unit: '% of threshold pace' };
  }
  if (metric === 'heart_rate') {
    if (unit === 'bpm') return { metric, scale: 'bpm', unit: ' bpm' };
    if (unit === '%lthr') return { metric, scale: 'percent', unit: '% of threshold HR' };
    if (unit === '%hr') return { metric, scale: 'percent', unit: '% of max HR' };
  }
  return null;
}

function formatValue(value: number, axis: PlannedAxis): string {
  if (axis.scale !== 'pace') return String(Math.round(value * 10) / 10);
  const seconds = Math.round(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function targetText(from: number, to: number, axis: PlannedAxis, ramp: boolean): string {
  const prefix = axis.scale === 'zone' ? 'Zone ' : '';
  const write = (value: number) => formatValue(value, axis);
  if (from === to) return `${prefix}${write(from)}${axis.unit}`;
  if (ramp) return `${prefix}${write(from)} to ${write(to)}${axis.unit}`;
  const [low, high] = [Math.min(from, to), Math.max(from, to)];
  // "0–72%" is how a recovery with no lower limit is written.
  if (low === 0) return `Up to ${prefix}${write(high)}${axis.unit}`;
  return `${prefix}${write(low)}–${write(high)}${axis.unit}`;
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Thrown for a target this can't read, so the view shows the workout's text instead of a wrong chart. */
class UnreadableTarget extends Error {}

function readTarget(step: IntervalsParsedWorkoutStep & { ramp?: boolean }): { axis: PlannedAxis; target: PlannedTarget } | null {
  const candidates: Array<[PlannedMetric, unknown]> = [
    ['pace', step.pace],
    ['power', step.power],
    ['heart_rate', step.hr],
  ];
  const found = candidates.find(([, raw]) => raw != null);
  if (!found) return null;
  const [metric, raw] = found;
  const { units, value, start, end } = raw as RawTarget;
  const axis = typeof units === 'string' ? axisFor(metric, units) : null;
  const from = finite(start) ? start : value;
  const to = finite(end) ? end : value;
  if (!axis || !finite(from) || !finite(to)) throw new UnreadableTarget();
  return { axis, target: { from, to, text: targetText(from, to, axis, step.ramp === true) } };
}

/** "Main Set 3x" → "Main Set": the view writes the count itself. */
function repeatName(text: string | undefined): string | undefined {
  return text?.replace(/\s*\b\d+\s*x\s*$/i, '').trim() || undefined;
}

/**
 * The steps and the axis they share. Undefined when there are no steps, or
 * one has a target in a unit this doesn't know.
 */
export function plannedSteps(doc: IntervalsParsedWorkoutDoc | null | undefined): Pick<PlannedWorkoutViewData, 'axis' | 'steps'> | undefined {
  const axes = new Map<string, PlannedAxis>();
  let timed = true;

  const readStep = (step: IntervalsParsedWorkoutStep & { warmup?: boolean; cooldown?: boolean; ramp?: boolean }): PlannedStep => {
    const read = readTarget(step);
    if (read) axes.set(`${read.axis.metric} ${read.axis.scale} ${read.axis.unit}`, read.axis);
    if (!step.duration) timed = false;
    const name = step.text?.trim() || (step.warmup ? 'Warm-up' : step.cooldown ? 'Cool-down' : undefined);
    return {
      ...(name ? { name } : {}),
      ...(step.duration ? { duration: step.duration } : {}),
      ...(step.distance ? { distance: formatDistance(step.distance / 1000, false) } : {}),
      ...(read ? { target: read.target } : {}),
      ...(read && step.ramp ? { ramp: true } : {}),
    };
  };

  // The syntax has no nested repeats, so one inside another is written out.
  const flatten = (steps: IntervalsParsedWorkoutStep[]): PlannedStep[] =>
    steps.flatMap((step) =>
      Array.isArray(step.steps)
        ? Array.from({ length: step.reps ?? 1 }, () => flatten(step.steps!)).flat()
        : [readStep(step)]
    );

  try {
    const steps = (doc?.steps ?? []).flatMap((step): Array<PlannedStep | PlannedRepeat> => {
      if (!Array.isArray(step.steps)) return [readStep(step)];
      const inner = flatten(step.steps);
      const name = repeatName(step.text);
      return (step.reps ?? 1) > 1 ? [{ ...(name ? { name } : {}), reps: step.reps!, steps: inner }] : inner;
    });
    if (steps.length === 0) return undefined;
    const [axis] = axes.values();
    return { steps, ...(timed && axes.size === 1 ? { axis } : {}) };
  } catch (error) {
    if (error instanceof UnreadableTarget) return undefined;
    throw error;
  }
}
