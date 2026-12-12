/**
 * Activity stream (per-sample data) helpers: friendly channel names, time
 * windows, bucket-average downsampling and conversion to the athlete's units.
 *
 * Streams are the one place tool output carries bare numbers: per-sample
 * arrays can't be unit-in-value strings, so each channel states its unit once.
 */
import { ToolInputError } from '../errors/index.js';
import { getCurrentUnitPreferences } from './unit-context.js';
import { isStepLikeActivity } from './format-units.js';

const KM_TO_MILES = 0.621371192;
const METERS_TO_FEET = 3.2808399;
const METERS_TO_YARDS = 1.0936133;

/** Channels the streams tool accepts, in output order. */
export const STREAM_CHANNELS = [
  'power',
  'heart_rate',
  'cadence',
  'speed',
  'pace',
  'altitude',
  'grade',
  'distance',
  'temperature',
  'heat_strain_index',
  'position',
] as const;

export type StreamChannel = (typeof STREAM_CHANNELS)[number];

/** Channels returned when none are requested. */
export const DEFAULT_STREAM_CHANNELS: StreamChannel[] = ['power', 'heart_rate', 'cadence', 'speed', 'altitude'];

/** Intervals.icu stream type behind each channel. */
export const STREAM_TYPE_BY_CHANNEL: Record<StreamChannel, string> = {
  power: 'watts',
  heart_rate: 'heartrate',
  cadence: 'cadence',
  speed: 'velocity_smooth',
  pace: 'velocity_smooth',
  altitude: 'altitude',
  grade: 'grade_smooth',
  distance: 'distance',
  temperature: 'temp',
  heat_strain_index: 'heat_strain_index',
  position: 'latlng',
};

/** Longest window that may be returned one point per recorded sample. */
export const MAX_EVERY_SECOND_WINDOW_SECONDS = 600;
export const DEFAULT_STREAM_POINTS = 300;
export const MAX_STREAM_POINTS = 1000;

/** A raw stream as Intervals.icu returns it. `latlng` puts longitude in data2. */
export interface RawActivityStream {
  type: string;
  data?: Array<number | null> | null;
  data2?: Array<number | null> | null;
}

/** One output channel: a unit and one value per point (null where nothing was recorded). */
export interface StreamChannelOutput {
  name: string;
  unit: string;
  values: Array<number | null>;
}

/** Channels the activity has recorded, from its `stream_types`. */
export function availableChannels(streamTypes: string[] | undefined): StreamChannel[] {
  if (!streamTypes) return [];
  const types = new Set(streamTypes);
  return STREAM_CHANNELS.filter((channel) => types.has(STREAM_TYPE_BY_CHANNEL[channel]));
}

/**
 * Resolve the requested window to [start, end] elapsed seconds, clamped to
 * the recording. `last_minutes` counts back from the end and wins over
 * `from_minute`/`to_minute`.
 */
export function resolveStreamWindow(
  totalSeconds: number,
  window: { from_minute?: number; to_minute?: number; last_minutes?: number }
): { start: number; end: number } {
  const clamp = (s: number) => Math.min(Math.max(s, 0), totalSeconds);
  if (window.last_minutes != null) {
    return { start: clamp(totalSeconds - window.last_minutes * 60), end: totalSeconds };
  }
  const start = clamp((window.from_minute ?? 0) * 60);
  const end = clamp(window.to_minute != null ? window.to_minute * 60 : totalSeconds);
  if (end < start) {
    throw new ToolInputError('to_minute must be after from_minute.');
  }
  return { start, end };
}

/** Indices of the samples whose elapsed time falls inside [start, end]. */
export function sampleRange(time: number[], start: number, end: number): { first: number; last: number } | null {
  let first = -1;
  let last = -1;
  for (let i = 0; i < time.length; i++) {
    if (time[i] < start) continue;
    if (time[i] > end) break;
    if (first === -1) first = i;
    last = i;
  }
  return first === -1 ? null : { first, last };
}

/**
 * Split samples [first, last] into min(points, sample count) consecutive
 * buckets of near-equal sample count. Each bucket is [startIndex, endIndex]
 * inclusive.
 */
export function buildBuckets(first: number, last: number, points: number): Array<[number, number]> {
  const count = last - first + 1;
  const n = Math.max(1, Math.min(points, count));
  const buckets: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const from = first + Math.floor((i * count) / n);
    const to = first + Math.floor(((i + 1) * count) / n) - 1;
    buckets.push([from, to]);
  }
  return buckets;
}

/** Mean of the recorded (non-null, finite) values in a bucket, or null if there are none. */
export function bucketMean(data: Array<number | null> | null | undefined, [from, to]: [number, number]): number | null {
  if (!data) return null;
  let sum = 0;
  let n = 0;
  for (let i = from; i <= to && i < data.length; i++) {
    const v = data[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      n++;
    }
  }
  return n > 0 ? sum / n : null;
}

function round(value: number | null, decimals: number): number | null {
  if (value == null) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor || 0;
}

/**
 * Build the output channel(s) for one requested channel, converting to the
 * athlete's units. `position` yields latitude and longitude channels.
 */
export function buildChannelOutputs(
  channel: StreamChannel,
  stream: RawActivityStream,
  buckets: Array<[number, number]>,
  activityType: string
): StreamChannelOutput[] {
  const prefs = getCurrentUnitPreferences();
  const imperial = prefs.system === 'imperial';
  const isSwim = activityType.toLowerCase().includes('swim');
  const mean = (data = stream.data) => buckets.map((b) => bucketMean(data, b));

  switch (channel) {
    case 'power':
      return [{ name: 'power', unit: 'W', values: mean().map((v) => round(v, 0)) }];
    case 'heart_rate':
      return [{ name: 'heart_rate', unit: 'bpm', values: mean().map((v) => round(v, 0)) }];
    case 'cadence':
      return [{
        name: 'cadence',
        unit: isStepLikeActivity(activityType) ? 'spm' : 'rpm',
        values: mean().map((v) => round(v, 0)),
      }];
    case 'speed': {
      const factor = imperial ? 3.6 * KM_TO_MILES : 3.6;
      return [{ name: 'speed', unit: imperial ? 'mph' : 'km/h', values: mean().map((v) => round(v == null ? null : v * factor, 1)) }];
    }
    case 'pace': {
      // Seconds per km/mi, or per 100 m/yd for swims; null when (nearly) stopped.
      const metersPerUnit = isSwim ? (imperial ? 100 / METERS_TO_YARDS : 100) : (imperial ? 1000 / KM_TO_MILES : 1000);
      const unit = isSwim ? (imperial ? 's/100yd' : 's/100m') : (imperial ? 's/mi' : 's/km');
      return [{
        name: 'pace',
        unit,
        values: mean().map((v) => (v == null || v < 0.3 ? null : round(metersPerUnit / v, 0))),
      }];
    }
    case 'altitude':
      return [{
        name: 'altitude',
        unit: imperial ? 'ft' : 'm',
        values: mean().map((v) => round(v == null ? null : imperial ? v * METERS_TO_FEET : v, 0)),
      }];
    case 'grade':
      return [{ name: 'grade', unit: '%', values: mean().map((v) => round(v, 1)) }];
    case 'distance': {
      // Distance is cumulative, so take the bucket's last sample rather than the mean.
      const last = buckets.map(([from, to]) => {
        for (let i = Math.min(to, (stream.data?.length ?? 0) - 1); i >= from; i--) {
          const v = stream.data?.[i];
          if (typeof v === 'number' && Number.isFinite(v)) return v;
        }
        return null;
      });
      if (isSwim) {
        return [{
          name: 'distance',
          unit: imperial ? 'yd' : 'm',
          values: last.map((v) => round(v == null ? null : imperial ? v * METERS_TO_YARDS : v, 0)),
        }];
      }
      return [{
        name: 'distance',
        unit: imperial ? 'mi' : 'km',
        values: last.map((v) => round(v == null ? null : (v / 1000) * (imperial ? KM_TO_MILES : 1), 2)),
      }];
    }
    case 'temperature': {
      const fahrenheit = prefs.temperature === 'fahrenheit';
      return [{
        name: 'temperature',
        unit: fahrenheit ? '°F' : '°C',
        values: mean().map((v) => round(v == null ? null : fahrenheit ? (v * 9) / 5 + 32 : v, 1)),
      }];
    }
    case 'heat_strain_index':
      return [{ name: 'heat_strain_index', unit: 'HSI', values: mean().map((v) => round(v, 1)) }];
    case 'position':
      return [
        { name: 'latitude', unit: '°', values: mean(stream.data).map((v) => round(v, 5)) },
        { name: 'longitude', unit: '°', values: mean(stream.data2).map((v) => round(v, 5)) },
      ];
  }
}
