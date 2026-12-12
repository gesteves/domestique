import type { AthleteCurvePoints } from '../clients/intervals.js';
import { getCurrentUnitPreferences } from './unit-context.js';

/**
 * View data for the best-efforts curve view (src/views/curve): the full
 * curve as bare numbers, thinned to log-spaced points, in the athlete's units.
 * Sent in `_meta`, never to the model (see VIEW_DATA in response-builder.ts).
 */
export interface CurveViewData {
  kind: 'power' | 'pace' | 'hr';
  /** What `x` measures: duration in seconds (power, HR) or distance in meters (pace). */
  x_unit: 's' | 'm';
  /** Unit of every `y`: W, bpm, or a pace unit (/km, /mi, /100m, /100yd) in seconds. */
  unit: string;
  current: CurveViewSeries;
  comparison?: CurveViewSeries;
}

export interface CurveViewSeries {
  start_date: string;
  end_date: string;
  x: number[];
  y: number[];
  activity_ids: string[];
}

/** Points per curve: enough for a smooth line at fullscreen width. */
export const CURVE_VIEW_POINTS = 120;

const KM_PER_MILE = 1.609344;
const METERS_PER_YARD = 0.9144;

/**
 * Thin a curve to about `count` points evenly spaced on a log scale of x,
 * keeping the first and last point and any x in `keep` (the canonical
 * durations or distances the view marks). `x` must be ascending.
 */
export function thinCurve(points: AthleteCurvePoints, count: number = CURVE_VIEW_POINTS, keep: number[] = []): AthleteCurvePoints {
  const n = Math.min(points.x.length, points.y.length);
  const indexes = new Set<number>();
  const first = points.x.findIndex((x) => x > 0);
  if (first === -1 || n === 0) return { x: [], y: [], activity_ids: [] };
  const lo = Math.log(points.x[first]);
  const hi = Math.log(points.x[n - 1]);
  for (let i = 0; i < count; i++) {
    const target = Math.exp(lo + ((hi - lo) * i) / Math.max(count - 1, 1));
    indexes.add(nearestIndex(points.x, target, first, n - 1));
  }
  for (const x of keep) {
    const i = points.x.indexOf(x);
    if (i >= first && i < n) indexes.add(i);
  }
  const sorted = [...indexes].sort((a, b) => a - b).filter((i) => points.y[i] != null && points.y[i] > 0);
  return {
    x: sorted.map((i) => points.x[i]),
    y: sorted.map((i) => points.y[i]),
    activity_ids: sorted.map((i) => points.activity_ids[i] ?? ''),
  };
}

function nearestIndex(xs: number[], target: number, lo: number, hi: number): number {
  let a = lo;
  let b = hi;
  while (b - a > 1) {
    const mid = (a + b) >> 1;
    if (xs[mid] < target) a = mid;
    else b = mid;
  }
  return Math.abs(xs[a] - target) <= Math.abs(xs[b] - target) ? a : b;
}

/** The pace unit for a sport in the athlete's preferred system. */
export function paceUnit(isSwim: boolean): string {
  const imperial = getCurrentUnitPreferences().system === 'imperial';
  if (isSwim) return imperial ? '/100yd' : '/100m';
  return imperial ? '/mi' : '/km';
}

/** Seconds taken to cover a distance, as seconds per the athlete's pace unit. */
export function toPace(timeSeconds: number, distanceMeters: number, isSwim: boolean): number {
  const imperial = getCurrentUnitPreferences().system === 'imperial';
  const secPerMeter = timeSeconds / distanceMeters;
  const per = isSwim ? (imperial ? 100 * METERS_PER_YARD : 100) : imperial ? KM_PER_MILE * 1000 : 1000;
  return Math.round(secPerMeter * per * 10) / 10;
}

/** One period's curve for the view, with pace curves converted from time to pace. */
export function curveViewSeries(
  kind: CurveViewData['kind'],
  points: AthleteCurvePoints,
  period: { start_date: string; end_date: string },
  keep: number[],
  isSwim = false
): CurveViewSeries {
  const thin = thinCurve(points, CURVE_VIEW_POINTS, keep);
  return {
    ...period,
    x: thin.x,
    y: kind === 'pace' ? thin.x.map((d, i) => toPace(thin.y[i], d, isSwim)) : thin.y,
    activity_ids: thin.activity_ids,
  };
}
