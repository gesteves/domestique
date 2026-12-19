import { formatCadence } from './format-units.js';

/**
 * Cadence as the athlete's watch shows it. Intervals.icu stores the cadence of
 * runs, walks and hikes for one leg, so 94 there is 188 steps per minute. Bike
 * cadence and swim stroke rate are stored as they are.
 */
export function recordedCadence(value: number, activityType: string): number {
  return /run|walk|hike/i.test(activityType) ? value * 2 : value;
}

/** Format a cadence read from Intervals.icu, e.g. "88 rpm" or "188 spm". */
export function formatRecordedCadence(value: number, activityType: string): string {
  return formatCadence(recordedCadence(value, activityType), activityType);
}
