/**
 * Reads what Intervals.icu made of a planned workout's syntax.
 *
 * When an event is saved, Intervals.icu parses the workout syntax in its
 * `description` into `workout_doc`: `steps` (a repeat is a step with `reps`
 * and its own `steps`), plus the planned `duration` (seconds) and `distance`
 * (meters). A step's `duration` is seconds, its `distance` meters, and its
 * target sits under `pace`, `power` or `hr`; text before the duration (an RPE,
 * a cue) lands in `text`. Timed messages (`60^ Halfway<!>`) land in
 * `text_events`, and `text` joins them; one it couldn't read stays in `text`
 * with its `60^`.
 *
 * `create_workout` and `update_workout` use this to catch syntax Intervals.icu
 * couldn't read at all (no steps: nothing reaches Zwift or Garmin) and to tell
 * the caller which steps carry no target or a timed message it misread.
 */

import type { IntervalsParsedWorkoutDoc, IntervalsParsedWorkoutStep } from '../clients/intervals.js';
import { formatDistance, formatDuration } from './format-units.js';

/** The parts of a saved event this module reads. */
export interface ParsedWorkoutEvent {
  workout_doc?: IntervalsParsedWorkoutDoc | null;
  moving_time?: number | null;
  distance?: number | null;
  icu_training_load?: number | null;
}

export interface PlannedWorkoutSummary {
  /** Planned duration */
  duration?: string;
  /** Planned distance */
  distance?: string;
  /** Planned training load */
  load?: number;
  /** Steps with no pace, power or heart-rate target (for swims, no effort), as written */
  steps_without_target?: string[];
  /** Steps with a timed message Intervals.icu didn't read as one, as written */
  misread_messages?: string[];
}

/** Whether Intervals.icu read at least one step out of the workout syntax. */
export function hasParsedSteps(event: ParsedWorkoutEvent): boolean {
  return (event.workout_doc?.steps?.length ?? 0) > 0;
}

function hasTarget(step: IntervalsParsedWorkoutStep): boolean {
  return step.pace != null || step.power != null || step.hr != null;
}

function describeStep(step: IntervalsParsedWorkoutStep, repeat?: string): string {
  const amount = step.distance
    ? formatDistance(step.distance / 1000, false)
    : step.duration
      ? formatDuration(step.duration)
      : undefined;
  const label = [step.text?.trim(), amount].filter(Boolean).join(' ') || 'Step';
  return repeat ? `${label} (in "${repeat}")` : label;
}

function repeatLabel(step: IntervalsParsedWorkoutStep): string {
  return step.text?.trim() || (step.reps ? `${step.reps}x` : 'Repeat');
}

/**
 * Steps with no pace, power or heart-rate target. Repeats are listed once,
 * as written, with the repeat they belong to.
 */
export function stepsWithoutTarget(steps: IntervalsParsedWorkoutStep[], repeat?: string): string[] {
  const result: string[] = [];
  for (const step of steps) {
    if (Array.isArray(step.steps)) {
      result.push(...stepsWithoutTarget(step.steps, repeatLabel(step)));
    } else if (!hasTarget(step)) {
      result.push(describeStep(step, repeat));
    }
  }
  return result;
}

/**
 * Steps whose timed messages Intervals.icu kept as plain text, so they'd show
 * all at once, `60^` included. Repeats are listed once, like in
 * `stepsWithoutTarget`.
 */
export function stepsWithMisreadMessages(steps: IntervalsParsedWorkoutStep[], repeat?: string): string[] {
  return steps.flatMap((step) => {
    if (Array.isArray(step.steps)) return stepsWithMisreadMessages(step.steps, repeatLabel(step));
    return /\d\^/.test(step.text ?? '') ? [describeStep(step, repeat)] : [];
  });
}

/**
 * Planned duration, distance and load, and the steps without a target or with
 * misread messages, from a saved event. Fields Intervals.icu didn't fill are left out.
 */
export function summarizePlannedWorkout(event: ParsedWorkoutEvent): PlannedWorkoutSummary {
  const doc = event.workout_doc ?? undefined;
  const seconds = event.moving_time || doc?.duration;
  const meters = event.distance || doc?.distance;
  const untargeted = stepsWithoutTarget(doc?.steps ?? []);
  const misread = stepsWithMisreadMessages(doc?.steps ?? []);
  return {
    ...(seconds ? { duration: formatDuration(seconds) } : {}),
    ...(meters ? { distance: formatDistance(meters / 1000, false) } : {}),
    ...(event.icu_training_load != null ? { load: event.icu_training_load } : {}),
    ...(untargeted.length > 0 ? { steps_without_target: untargeted } : {}),
    ...(misread.length > 0 ? { misread_messages: misread } : {}),
  };
}
