/**
 * Activity-level summaries of the sensor streams Intervals.icu keeps but
 * doesn't summarize: running dynamics, pedaling metrics, respiration rate and
 * CORE core/skin temperature. Each is computed from the activity's streams.
 * Step length is left to `average_stride` and the streams tool.
 */
import { formatPercent, formatTemperature, withUnit } from './format-units.js';
import { getCurrentUnitPreferences } from './unit-context.js';

const MM_TO_INCHES = 0.0393700787;

/** Intervals.icu stream types this module summarizes. */
export const DYNAMICS_STREAM_TYPES = [
  'stance_time',
  'stance_time_balance',
  'vertical_oscillation',
  'vertical_ratio',
  'left_right_balance',
  'left_torque_effectiveness',
  'right_torque_effectiveness',
  'left_pedal_smoothness',
  'right_pedal_smoothness',
  'respiration',
  'core_temperature',
  'skin_temperature',
] as const;

interface StreamData {
  type: string;
  data?: Array<number | null> | null;
}

export interface LeftRight {
  left?: string;
  right?: string;
}

export interface RunningDynamics {
  ground_contact_time?: string;
  ground_contact_balance?: LeftRight;
  vertical_oscillation?: string;
  vertical_ratio?: string;
}

export interface PedalingMetrics {
  balance?: LeftRight;
  torque_effectiveness?: LeftRight;
  pedal_smoothness?: LeftRight;
}

export interface DynamicsMetrics {
  running_dynamics?: RunningDynamics;
  pedaling?: PedalingMetrics;
  average_respiration_rate?: string;
  median_core_temperature?: string;
  max_core_temperature?: string;
  median_skin_temperature?: string;
}

/** The recorded values of a stream: finite numbers, without zeros (stopped or coasting) when `skipZeros`. */
function recorded(streams: StreamData[], type: string, skipZeros = true): number[] {
  const data = streams.find((s) => s.type === type)?.data ?? [];
  return data.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && !(skipZeros && v === 0));
}

function mean(values: number[]): number | undefined {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Drop undefined fields; undefined when nothing is left. */
function compact<T extends object>(obj: T): T | undefined {
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
  return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined;
}

function formatOscillation(mm: number): string {
  return getCurrentUnitPreferences().system === 'imperial'
    ? `${(mm * MM_TO_INCHES).toFixed(1)} in`
    : `${(mm / 10).toFixed(1)} cm`;
}

/** A left/right split from the left side's share. */
function split(leftShare: number | undefined): LeftRight | undefined {
  if (leftShare === undefined) return undefined;
  return { left: formatPercent(leftShare, 1), right: formatPercent(100 - leftShare, 1) };
}

function pair(left: number | undefined, right: number | undefined): LeftRight | undefined {
  return compact({
    left: left !== undefined ? formatPercent(left, 1) : undefined,
    right: right !== undefined ? formatPercent(right, 1) : undefined,
  });
}

/**
 * Summarize an activity's dynamics and sensor streams in the athlete's units.
 *
 * @param streams Streams from Intervals.icu, aligned sample by sample
 * @param avgLrBalance The activity's `avg_lr_balance`, preferred over the stream when present
 */
export function calculateDynamicsMetrics(streams: StreamData[], avgLrBalance?: number | null): DynamicsMetrics {
  const avg = (type: string) => mean(recorded(streams, type));

  const gct = avg('stance_time');
  const oscillation = avg('vertical_oscillation');
  const ratio = avg('vertical_ratio');
  const running = compact<RunningDynamics>({
    ground_contact_time: gct !== undefined ? withUnit(gct, 'ms', 0) : undefined,
    // Intervals.icu stores the left foot's share, as Garmin does.
    ground_contact_balance: split(avg('stance_time_balance')),
    vertical_oscillation: oscillation !== undefined ? formatOscillation(oscillation) : undefined,
    vertical_ratio: ratio !== undefined ? formatPercent(ratio, 1) : undefined,
  });

  // Intervals.icu stores the right leg's share of power (the FIT file's value).
  const rightShare = avgLrBalance != null && avgLrBalance > 0 ? avgLrBalance : avg('left_right_balance');
  const pedaling = compact<PedalingMetrics>({
    balance: split(rightShare !== undefined ? 100 - rightShare : undefined),
    torque_effectiveness: pair(avg('left_torque_effectiveness'), avg('right_torque_effectiveness')),
    pedal_smoothness: pair(avg('left_pedal_smoothness'), avg('right_pedal_smoothness')),
  });

  const respiration = avg('respiration');
  const core = recorded(streams, 'core_temperature');
  const coreMedian = median(core);
  const skinMedian = median(recorded(streams, 'skin_temperature'));

  return compact<DynamicsMetrics>({
    running_dynamics: running,
    pedaling,
    average_respiration_rate: respiration !== undefined ? withUnit(respiration, 'breaths/min', 1) : undefined,
    median_core_temperature: coreMedian !== undefined ? formatTemperature(coreMedian) : undefined,
    max_core_temperature: core.length > 0 ? formatTemperature(Math.max(...core)) : undefined,
    median_skin_temperature: skinMedian !== undefined ? formatTemperature(skinMedian) : undefined,
  }) ?? {};
}
