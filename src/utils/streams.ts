/**
 * Activity stream (per-sample data) helpers: friendly channel names, time
 * windows, bucket-average downsampling and conversion to the athlete's units.
 *
 * Streams are the one place tool output carries bare numbers: per-sample
 * arrays can't be unit-in-value strings, so each channel states its unit once.
 */
import { ToolInputError } from '../errors/index.js';
import { getCurrentUnitPreferences } from './unit-context.js';
import { cadenceUnit, isErgActivity, roundTo } from './format-units.js';
import { recordedCadence } from './recorded-cadence.js';

const KM_TO_MILES = 0.621371192;
const METERS_TO_FEET = 3.2808399;
const METERS_TO_YARDS = 1.0936133;
const MM_TO_INCHES = 0.0393700787;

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
  'core_temperature',
  'skin_temperature',
  'respiration_rate',
  'ground_contact_time',
  'ground_contact_balance',
  'vertical_oscillation',
  'vertical_ratio',
  'step_length',
  'left_right_balance',
  'torque_effectiveness_left',
  'torque_effectiveness_right',
  'pedal_smoothness_left',
  'pedal_smoothness_right',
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
  core_temperature: 'core_temperature',
  skin_temperature: 'skin_temperature',
  respiration_rate: 'respiration',
  ground_contact_time: 'stance_time',
  ground_contact_balance: 'stance_time_balance',
  vertical_oscillation: 'vertical_oscillation',
  vertical_ratio: 'vertical_ratio',
  step_length: 'step_length',
  left_right_balance: 'left_right_balance',
  torque_effectiveness_left: 'left_torque_effectiveness',
  torque_effectiveness_right: 'right_torque_effectiveness',
  pedal_smoothness_left: 'left_pedal_smoothness',
  pedal_smoothness_right: 'right_pedal_smoothness',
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
 * the recording. `last_minutes` counts back from the end, and can't be
 * combined with `from_minute`/`to_minute`.
 * @throws ToolInputError when both are given, or the window starts after the recording ends.
 */
export function resolveStreamWindow(
  totalSeconds: number,
  window: { from_minute?: number; to_minute?: number; last_minutes?: number }
): { start: number; end: number } {
  const clamp = (s: number) => Math.min(Math.max(s, 0), totalSeconds);
  if (window.last_minutes != null) {
    if (window.from_minute != null || window.to_minute != null) {
      throw new ToolInputError('Pass either last_minutes or from_minute/to_minute, not both.');
    }
    return { start: clamp(totalSeconds - window.last_minutes * 60), end: totalSeconds };
  }
  if (window.from_minute != null && window.from_minute * 60 >= totalSeconds) {
    throw new ToolInputError(`from_minute is past the end of the activity, which lasts ${roundTo(totalSeconds / 60, 1)} minutes.`);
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

/**
 * Mean of the recorded (non-null, finite) values in a bucket, or null if there
 * are none. With `skipZeros`, zeros count as not recorded: running dynamics and
 * pedaling metrics read 0 whenever the athlete stops or coasts.
 */
export function bucketMean(
  data: Array<number | null> | null | undefined,
  [from, to]: [number, number],
  skipZeros = false
): number | null {
  if (!data) return null;
  let sum = 0;
  let n = 0;
  for (let i = from; i <= to && i < data.length; i++) {
    const v = data[i];
    if (typeof v === 'number' && Number.isFinite(v) && !(skipZeros && v === 0)) {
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
  const meanRecorded = () => buckets.map((b) => bucketMean(stream.data, b, true));
  const celsiusOrFahrenheit = (name: string) => {
    const fahrenheit = prefs.temperature === 'fahrenheit';
    return [{
      name,
      unit: fahrenheit ? '°F' : '°C',
      values: mean().map((v) => round(v == null ? null : fahrenheit ? (v * 9) / 5 + 32 : v, 1)),
    }];
  };
  const percent = (name: string, decimals: number) => [{ name, unit: '%', values: meanRecorded().map((v) => round(v, decimals)) }];

  switch (channel) {
    case 'power':
      return [{ name: 'power', unit: 'W', values: mean().map((v) => round(v, 0)) }];
    case 'heart_rate':
      return [{ name: 'heart_rate', unit: 'bpm', values: mean().map((v) => round(v, 0)) }];
    case 'cadence':
      return [{
        name: 'cadence',
        unit: cadenceUnit(activityType),
        values: mean().map((v) => round(v == null ? null : recordedCadence(v, activityType), 0)),
      }];
    case 'speed': {
      const factor = imperial ? 3.6 * KM_TO_MILES : 3.6;
      return [{ name: 'speed', unit: imperial ? 'mph' : 'km/h', values: mean().map((v) => round(v == null ? null : v * factor, 1)) }];
    }
    case 'pace': {
      // Seconds per km/mi, per 100 m/yd for swims, or per 500 m for rowing and SkiErg; null when (nearly) stopped.
      const isErg = isErgActivity(activityType);
      const metersPerUnit = isErg ? 500 : isSwim ? (imperial ? 100 / METERS_TO_YARDS : 100) : (imperial ? 1000 / KM_TO_MILES : 1000);
      const unit = isErg ? 's/500m' : isSwim ? (imperial ? 's/100yd' : 's/100m') : (imperial ? 's/mi' : 's/km');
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
    case 'temperature':
    case 'core_temperature':
    case 'skin_temperature':
      return celsiusOrFahrenheit(channel);
    case 'heat_strain_index':
      return [{ name: 'heat_strain_index', unit: 'HSI', values: mean().map((v) => round(v, 1)) }];
    case 'respiration_rate':
      return [{ name: 'respiration_rate', unit: 'breaths/min', values: meanRecorded().map((v) => round(v, 1)) }];
    case 'ground_contact_time':
      return [{ name: 'ground_contact_time', unit: 'ms', values: meanRecorded().map((v) => round(v, 0)) }];
    case 'ground_contact_balance':
      // Intervals.icu stores the left foot's share, as Garmin does.
      return [{ name: 'ground_contact_balance', unit: '% left', values: meanRecorded().map((v) => round(v, 1)) }];
    case 'vertical_oscillation':
      // Recorded in millimeters.
      return [{
        name: 'vertical_oscillation',
        unit: imperial ? 'in' : 'cm',
        values: meanRecorded().map((v) => round(v == null ? null : imperial ? v * MM_TO_INCHES : v / 10, 1)),
      }];
    case 'vertical_ratio':
      return percent('vertical_ratio', 1);
    case 'step_length':
      // Recorded in millimeters.
      return [{
        name: 'step_length',
        unit: imperial ? 'ft' : 'm',
        values: meanRecorded().map((v) => round(v == null ? null : (v / 1000) * (imperial ? METERS_TO_FEET : 1), 2)),
      }];
    case 'left_right_balance':
      // Intervals.icu stores the right leg's share (the FIT file's value);
      // report the left leg's, like ground contact balance.
      return [{
        name: 'left_right_balance',
        unit: '% left',
        values: meanRecorded().map((v) => round(v == null ? null : 100 - v, 1)),
      }];
    case 'torque_effectiveness_left':
    case 'torque_effectiveness_right':
    case 'pedal_smoothness_left':
    case 'pedal_smoothness_right':
      return percent(channel, 1);
    case 'position':
      return [
        { name: 'latitude', unit: '°', values: mean(stream.data).map((v) => round(v, 5)) },
        { name: 'longitude', unit: '°', values: mean(stream.data2).map((v) => round(v, 5)) },
      ];
  }
}
