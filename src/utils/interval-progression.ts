import type { IntervalThirds } from '../types/index.js';
import { formatHR, formatPace, formatPacePer500m, formatPower, isErgActivity, isStepLikeActivity } from './format-units.js';
import { formatRecordedCadence } from './recorded-cadence.js';
import { bucketMean, buildBuckets, sampleRange, type RawActivityStream } from './streams.js';

/** Shorter intervals are left out: their thirds say more about sensor lag than effort. */
const MIN_INTERVAL_SECONDS = 90;
const END_HR_SECONDS = 10;

/** Average pace for activities measured by pace, from a speed in m/s. */
export function formatAveragePace(metersPerSecond: number | null | undefined, activityType: string): string | undefined {
  if (!metersPerSecond) return undefined;
  if (isErgActivity(activityType)) return formatPacePer500m(metersPerSecond);
  if (!isStepLikeActivity(activityType)) return undefined;
  return formatPace(1000 / metersPerSecond, activityType.toLowerCase().includes('swim'));
}

/**
 * How an interval progressed: power, heart rate, cadence and pace averaged over
 * its first, middle and last third, and the heart rate it ended on. A metric is
 * left out unless every third recorded it.
 */
export function intervalProgression(
  streams: RawActivityStream[],
  startTime: number,
  endTime: number,
  activityType: string
): { by_third?: IntervalThirds; end_hr?: string } {
  const time = streams.find((s) => s.type === 'time')?.data as number[] | null | undefined;
  if (!time || endTime - startTime < MIN_INTERVAL_SECONDS) return {};

  // The sample at endTime is the next interval's first.
  const range = sampleRange(time, startTime, endTime - 0.001);
  if (!range || range.last - range.first < 2) return {};
  const buckets = buildBuckets(range.first, range.last, 3);

  const thirds = (type: string, format: (value: number) => string | undefined): string[] | undefined => {
    const data = streams.find((s) => s.type === type)?.data;
    const values = buckets.map((bucket) => {
      const mean = bucketMean(data, bucket);
      return mean == null ? undefined : format(mean);
    });
    return values.every((v): v is string => v !== undefined) ? values : undefined;
  };

  const by_third: IntervalThirds = {
    power: thirds('watts', formatPower),
    heart_rate: thirds('heartrate', formatHR),
    cadence: thirds('cadence', (v) => formatRecordedCadence(v, activityType)),
    pace: thirds('velocity_smooth', (v) => formatAveragePace(v, activityType)),
  };

  const endRange = sampleRange(time, endTime - END_HR_SECONDS, endTime - 0.001);
  const endHr = endRange && bucketMean(streams.find((s) => s.type === 'heartrate')?.data, [endRange.first, endRange.last]);

  return {
    by_third: Object.values(by_third).some(Boolean) ? by_third : undefined,
    end_hr: endHr ? formatHR(endHr) : undefined,
  };
}
