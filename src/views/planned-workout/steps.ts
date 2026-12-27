import type { PlannedAxis, PlannedRepeat, PlannedStep } from '../../utils/planned-steps.js';
import { clock } from '../shared/format.js';

export type Step = PlannedStep | PlannedRepeat;

export const isRepeat = (step: Step): step is PlannedRepeat => 'reps' in step;

/** A step as drawn: every repetition on its own, with its place in the workout. */
export interface Block {
  step: PlannedStep;
  start: number;
  duration: number;
  repeat?: { rep: number; of: number };
}

export interface Bracket {
  start: number;
  end: number;
  reps: number;
}

/** Every step in order, repeats written out, and the span of each repeat. */
export function layOut(steps: Step[]): { blocks: Block[]; brackets: Bracket[]; total: number } {
  const blocks: Block[] = [];
  const brackets: Bracket[] = [];
  let at = 0;
  const add = (step: PlannedStep, repeat?: Block['repeat']) => {
    const duration = step.duration ?? 0;
    blocks.push({ step, start: at, duration, ...(repeat ? { repeat } : {}) });
    at += duration;
  };
  for (const step of steps) {
    if (!isRepeat(step)) {
      add(step);
      continue;
    }
    const start = at;
    for (let rep = 1; rep <= step.reps; rep++) step.steps.forEach((inner) => add(inner, { rep, of: step.reps }));
    brackets.push({ start, end: at, reps: step.reps });
  }
  return { blocks, brackets, total: at };
}

/** Where a target sits: up is harder. Pace is seconds per distance, so it's turned into speed. */
export function height(value: number, axis: PlannedAxis): number {
  if (axis.scale !== 'pace') return value;
  return value > 0 ? 3600 / value : 0;
}

/**
 * The y axis: the targets' own range, with room below so the easiest step
 * still has a body. An open end (0) reaches the bottom instead of setting it.
 */
export function yDomain(blocks: Block[], axis: PlannedAxis): [number, number] {
  const heights = blocks
    .flatMap(({ step }) => (step.target ? [step.target.from, step.target.to] : []))
    .map((value) => height(value, axis))
    .filter((value) => value > 0);
  if (heights.length === 0) return [0, 1];
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  if (axis.scale === 'zone') return [Math.max(0, low - 1), high];
  // One steady target would otherwise fill the whole plot.
  const span = Math.max(high - low, high * 0.1);
  return [Math.max(0, low - span * 0.25), high];
}

/** Round axis values inside the domain, in the axis's own unit: 3 or so. */
export function yTicks([low, high]: [number, number], axis: PlannedAxis): number[] {
  const [from, to] = axis.scale === 'pace' ? [3600 / high, low > 0 ? 3600 / low : 1200] : [low, high];
  const steps = axis.scale === 'pace' ? [5, 10, 15, 30, 60, 120, 300] : axis.scale === 'zone' ? [1, 2] : [5, 10, 20, 25, 50, 100, 200];
  const step = steps.find((s) => (to - from) / s <= 5) ?? steps[steps.length - 1];
  const ticks: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to + 1e-9; t += step) if (t > 0) ticks.push(t);
  return ticks;
}

export function tickLabel(value: number, axis: PlannedAxis): string {
  if (axis.scale === 'pace') return clock(value);
  if (axis.scale === 'zone') return `Z${value}`;
  return axis.scale === 'percent' ? `${value}%` : String(value);
}

/** Minutes along the x axis, spaced so the labels fit. */
export function xTicks(total: number, width: number): number[] {
  const most = Math.max(2, Math.floor(width / 64));
  const step = [1, 2, 5, 10, 15, 20, 30, 60, 120].map((m) => m * 60).find((s) => total / s <= most) ?? 14_400;
  const ticks: number[] = [];
  for (let t = 0; t <= total; t += step) ticks.push(t);
  return ticks;
}

/** "10 min", "1:30 min", "45 s", "1:20 h". */
export function lengthLabel(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  if (total >= 3600) return total % 60 === 0 ? `${clock(total).slice(0, -3)} h` : `${clock(total)} h`;
  return total % 60 === 0 ? `${total / 60} min` : `${clock(total)} min`;
}

export function stepLength(step: PlannedStep): string {
  return step.distance ?? (step.duration ? lengthLabel(step.duration) : 'No length');
}

/** The steps with no target, each once however often it repeats: "Openers, 5 min". */
export function withoutTarget(steps: Step[]): string[] {
  return steps
    .flatMap((step) => (isRepeat(step) ? step.steps : [step]))
    .filter((step) => !step.target)
    .map((step) => [step.name, stepLength(step)].filter(Boolean).join(', '));
}

/** "1 step has no target: Openers, 5 min." The names of the first two, and how many more. */
export function missingLine(names: string[], what: 'target' | 'effort'): string | null {
  if (names.length === 0) return null;
  const shown = names.length > 3 ? [...names.slice(0, 2), `and ${names.length - 2} more`] : names;
  return `${names.length === 1 ? '1 step has' : `${names.length} steps have`} no ${what}: ${shown.join('; ')}.`;
}
