import type { StrideActivityWorkout, StrideSegment } from '../clients/stride.js';
import type { PlannedStep, PlannedStepGroup } from '../types/index.js';
import { formatCadence, formatDistance, formatDuration, formatHR, formatPace, formatPower } from './format-units.js';

/**
 * The athlete's Stride thresholds a workout's percentages are taken from.
 * Pace is seconds per km; heart rates are bpm.
 */
export interface StrideThresholds {
  ftp?: number;
  thresholdPace?: number;
  thresholdHr?: number;
  maxHr?: number;
}

/** How a workout's targets are expressed. */
type TargetKind = 'ftp' | 'cp' | 'watts' | 'pace_pct' | 'pace' | 'max_hr' | 'threshold_hr' | 'bpm';

/** What a workout's targets are relative to, from its `base` (or a step's `target_unit`). */
export function targetKind(base: string | undefined, targetUnit?: string): TargetKind | null {
  switch (base) {
    case 'FTP_PERCENT':
      return 'ftp';
    case 'CP_PERCENT':
      return 'cp';
    case 'WATTS':
      return 'watts';
    case 'PACE_PERCENT':
      return 'pace_pct';
    case 'PACE_ABSOLUTE':
      return 'pace';
    case 'MAX_HR_PERCENT':
      return 'max_hr';
    case 'THRESHOLD_HR_PERCENT':
      return 'threshold_hr';
    case 'BPM':
      return 'bpm';
  }
  const unit = targetUnit ?? '';
  if (unit.includes('ftp')) return 'ftp';
  if (unit.includes('threshold_pace')) return 'pace_pct';
  if (unit.includes('max_h')) return 'max_hr';
  if (unit.includes('threshold_h')) return 'threshold_hr';
  return null;
}

/**
 * A workout's steps in order. Stride stores every step separately and
 * ignores `repeat`/`repetitions` in its totals, so they are ignored here
 * too: what's listed is what the device runs.
 */
export function orderedSegments(segments: StrideSegment[]): StrideSegment[] {
  return [...segments].sort((a, b) => a.index - b.index);
}

/** Whether two steps are the same apart from their position. */
function sameStep(a: StrideSegment, b: StrideSegment): boolean {
  const { index: _a, ...restA } = a;
  const { index: _b, ...restB } = b;
  const keys = new Set([...Object.keys(restA), ...Object.keys(restB)]);
  for (const key of keys) {
    const va = (restA as Record<string, unknown>)[key] ?? null;
    const vb = (restB as Record<string, unknown>)[key] ?? null;
    if (va !== vb) return false;
  }
  return true;
}

/**
 * Fold runs of identical consecutive steps (or groups of steps) into
 * repeats, the way Stride's app shows them: 4 × (8 min on, 4 min off).
 * At each position it takes the group size that covers the most steps.
 */
export function foldRepeats<T>(steps: T[], same: (a: T, b: T) => boolean): Array<T | { repeat: number; steps: T[] }> {
  const out: Array<T | { repeat: number; steps: T[] }> = [];
  let i = 0;
  while (i < steps.length) {
    let best = { size: 1, reps: 1 };
    for (let size = 1; size <= Math.floor((steps.length - i) / 2); size++) {
      let reps = 1;
      while (
        i + (reps + 1) * size <= steps.length &&
        Array.from({ length: size }, (_, k) => same(steps[i + k], steps[i + reps * size + k])).every(Boolean)
      ) {
        reps++;
      }
      if (reps >= 2 && reps * size > best.reps * best.size) best = { size, reps };
    }
    if (best.reps >= 2) {
      out.push({ repeat: best.reps, steps: steps.slice(i, i + best.size) });
      i += best.reps * best.size;
    } else {
      out.push(steps[i]);
      i++;
    }
  }
  return out;
}

/** Join two formatted values, writing a unit they share once: "274–288 W", "4:31–4:21/km". */
export function joinValues(a: string, b: string, separator = '–'): string {
  const unit = /[^\d:.]+$/.exec(a)?.[0];
  if (unit && b.endsWith(unit) && unit !== a) return `${a.slice(0, -unit.length)}${separator}${b}`;
  return `${a}${separator}${b}`;
}

function range(low: number, high: number | null | undefined, fmt: (n: number) => string): string {
  return high != null && high !== low ? joinValues(fmt(low), fmt(high)) : fmt(low);
}

/** A step's target as a percentage and, when the threshold is known, an absolute value. */
function formatTarget(segment: StrideSegment, kind: TargetKind | null, thresholds: StrideThresholds, isSwim: boolean): string | undefined {
  const ramp = segment.ramp_start != null && segment.ramp_end != null && segment.ramp_start !== segment.ramp_end;
  const low = ramp ? segment.ramp_start! : segment.low_target;
  const high = ramp ? segment.ramp_end! : segment.high_target;
  const join = (a: string, b: string) => joinValues(a, b, ramp ? ' → ' : '–');
  const pair = (fmt: (n: number) => string) => (high != null && high !== low ? join(fmt(low), fmt(high)) : fmt(low));
  if (!low && !high) return 'Rest';

  const percent = (label: string, absolute?: (pct: number) => string) => {
    const pct = `${pair((n) => String(n))}% ${label}`;
    return absolute ? `${pct} (${pair(absolute)})` : pct;
  };

  switch (kind) {
    case 'ftp':
      return percent('FTP', thresholds.ftp ? (pct) => formatPower((thresholds.ftp! * pct) / 100) : undefined);
    case 'cp':
      return percent('CP');
    case 'watts':
      return pair(formatPower);
    case 'pace_pct':
      // Percent of threshold speed: 105% is faster than threshold pace.
      return percent(
        'threshold pace',
        thresholds.thresholdPace ? (pct) => formatPace(thresholds.thresholdPace! / (pct / 100), isSwim) : undefined
      );
    case 'pace':
      return pair((s) => formatPace(s, isSwim));
    case 'max_hr':
      return percent('max HR', thresholds.maxHr ? (pct) => formatHR((thresholds.maxHr! * pct) / 100) : undefined);
    case 'threshold_hr':
      return percent('threshold HR', thresholds.thresholdHr ? (pct) => formatHR((thresholds.thresholdHr! * pct) / 100) : undefined);
    case 'bpm':
      return pair(formatHR);
    default:
      return range(low, high, (n) => `${n}${segment.target_unit ? ` ${segment.target_unit}` : ''}`);
  }
}

/** One Stride step, as the tools show it. */
export function formatStep(segment: StrideSegment, kind: TargetKind | null, thresholds: StrideThresholds, sport: string): PlannedStep {
  const isSwim = sport === 'SWIM';
  const step: PlannedStep = {
    duration:
      segment.duration_unit === 'meters'
        ? formatDistance(segment.duration / 1000, isSwim)
        : formatDuration(segment.duration),
  };
  if (segment.name) step.label = segment.name;
  const target = formatTarget(segment, kind ?? targetKind(undefined, segment.target_unit), thresholds, isSwim);
  if (target) step.target = target;
  if (segment.cadence_low) step.cadence = range(segment.cadence_low, segment.cadence_high, (n) => formatCadence(n, sport));
  if (segment.text) step.cue = segment.text;
  if (segment.until_lap_press) step.until_lap_press = true;
  return step;
}

/**
 * A Stride workout's steps, in order, with identical consecutive steps
 * folded into repeats.
 */
export function formatWorkoutSteps(workout: StrideActivityWorkout, thresholds: StrideThresholds): Array<PlannedStep | PlannedStepGroup> {
  const kind = targetKind(workout.base);
  const sport = workout.type ?? '';
  return foldRepeats(orderedSegments(workout.segments ?? []), sameStep).map((item) =>
    'repeat' in item && 'steps' in item && Array.isArray(item.steps)
      ? { repeat: item.repeat, steps: item.steps.map((s) => formatStep(s, kind, thresholds, sport)) }
      : formatStep(item as StrideSegment, kind, thresholds, sport)
  );
}
