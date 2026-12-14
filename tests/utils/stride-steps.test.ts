import { describe, it, expect } from 'vitest';
import type { StrideActivityWorkout, StrideSegment } from '../../src/clients/stride.js';
import { foldRepeats, formatWorkoutSteps, joinValues, targetKind } from '../../src/utils/stride-steps.js';
import { runWithUnitPreferences, METRIC_DEFAULTS } from '../../src/utils/unit-context.js';

let index = 0;
const seg = (overrides: Partial<StrideSegment>): StrideSegment => ({
  index: index++,
  duration: 600,
  duration_unit: 'seconds',
  low_target: 60,
  target_unit: 'percent_of_ftp',
  ...overrides,
});

const metric = <T>(fn: () => T) => runWithUnitPreferences(METRIC_DEFAULTS, fn);

describe('foldRepeats', () => {
  const same = (a: string, b: string) => a === b;

  it('folds a repeated pair', () => {
    expect(foldRepeats(['wu', 'on', 'off', 'on', 'off', 'on', 'off', 'cd'], same)).toEqual([
      'wu',
      { repeat: 3, steps: ['on', 'off'] },
      'cd',
    ]);
  });

  it('folds a repeated single step and leaves one-offs alone', () => {
    expect(foldRepeats(['a', 'b', 'b', 'b', 'c'], same)).toEqual(['a', { repeat: 3, steps: ['b'] }, 'c']);
    expect(foldRepeats(['a', 'b', 'c'], same)).toEqual(['a', 'b', 'c']);
  });

  it('picks the grouping that covers the most steps', () => {
    // 4 × (on, off, on, off) would cover 8 steps too, but as 2 × 2 groups; 4 × (on, off) is the same span, simpler.
    expect(foldRepeats(['on', 'off', 'on', 'off', 'on', 'off', 'on', 'off'], same)).toEqual([{ repeat: 4, steps: ['on', 'off'] }]);
  });
});

describe('joinValues', () => {
  it('writes a shared unit once', () => {
    expect(joinValues('274 W', '288 W')).toBe('274–288 W');
    expect(joinValues('4:31/km', '4:21/km')).toBe('4:31–4:21/km');
    expect(joinValues('50', '75', ' → ')).toBe('50 → 75');
    expect(joinValues('1.0 km', '400 m')).toBe('1.0 km–400 m');
  });
});

describe('targetKind', () => {
  it('reads the base first, then the step unit', () => {
    expect(targetKind('FTP_PERCENT')).toBe('ftp');
    expect(targetKind('PACE_PERCENT')).toBe('pace_pct');
    expect(targetKind(undefined, 'percent_of_threshold_pace')).toBe('pace_pct');
    expect(targetKind(undefined, 'percent_of_ftp')).toBe('ftp');
    expect(targetKind(undefined, 'mystery')).toBeNull();
  });
});

describe('formatWorkoutSteps', () => {
  it('shows ride steps with watts from FTP, cadence and cues, folding the intervals', () => {
    const workout: StrideActivityWorkout = {
      activity_id: 'act_1',
      type: 'RIDE',
      base: 'FTP_PERCENT',
      segments: [
        seg({ name: 'Warm-up', duration: 600, ramp_start: 50, ramp_end: 75, low_target: 50 }),
        seg({ name: 'Threshold', duration: 480, low_target: 95, high_target: 100, cadence_low: 90, cadence_high: 95, text: 'Settle in' }),
        seg({ name: 'Recovery', duration: 240, low_target: 50 }),
        seg({ name: 'Threshold', duration: 480, low_target: 95, high_target: 100, cadence_low: 90, cadence_high: 95, text: 'Settle in' }),
        seg({ name: 'Recovery', duration: 240, low_target: 50 }),
        seg({ name: 'Cool-down', duration: 600, low_target: 50, until_lap_press: true }),
      ],
    };

    expect(metric(() => formatWorkoutSteps(workout, { ftp: 288 }))).toEqual([
      { label: 'Warm-up', duration: '0:10:00', target: '50 → 75% FTP (144 → 216 W)' },
      {
        repeat: 2,
        steps: [
          { label: 'Threshold', duration: '0:08:00', target: '95–100% FTP (274–288 W)', cadence: '90–95 rpm', cue: 'Settle in' },
          { label: 'Recovery', duration: '0:04:00', target: '50% FTP (144 W)' },
        ],
      },
      { label: 'Cool-down', duration: '0:10:00', target: '50% FTP (144 W)', until_lap_press: true },
    ]);
  });

  it('shows run steps as pace from threshold speed, and distances', () => {
    const workout: StrideActivityWorkout = {
      activity_id: 'act_2',
      type: 'RUN',
      base: 'PACE_PERCENT',
      segments: [
        seg({ name: '1 km', duration: 1000, duration_unit: 'meters', low_target: 100, high_target: 104, target_unit: 'percent_of_threshold_pace', cadence_low: 176, cadence_high: 182 }),
      ],
    };

    // 271 s/km at 100% → 4:31/km; at 104% of threshold speed → 261 s/km = 4:21/km.
    expect(metric(() => formatWorkoutSteps(workout, { thresholdPace: 271 }))).toEqual([
      { label: '1 km', duration: '1.0 km', target: '100–104% threshold pace (4:31–4:21/km)', cadence: '176–182 spm' },
    ]);
  });

  it('leaves out absolute values when the threshold is unknown, and marks rests', () => {
    const workout: StrideActivityWorkout = {
      activity_id: 'act_3',
      type: 'RIDE',
      base: 'FTP_PERCENT',
      segments: [seg({ name: 'Easy', low_target: 55 }), seg({ name: 'Rest', low_target: 0, duration: 20 })],
    };

    expect(metric(() => formatWorkoutSteps(workout, {}))).toEqual([
      { label: 'Easy', duration: '0:10:00', target: '55% FTP' },
      { label: 'Rest', duration: '0:00:20', target: 'Rest' },
    ]);
  });

  it('orders steps by index', () => {
    const workout: StrideActivityWorkout = {
      activity_id: 'act_4',
      type: 'RIDE',
      base: 'WATTS',
      segments: [seg({ index: 1, name: 'Second', low_target: 200 }), seg({ index: 0, name: 'First', low_target: 150 })],
    };

    expect(metric(() => formatWorkoutSteps(workout, {})).map((s) => ('label' in s ? s.label : null))).toEqual(['First', 'Second']);
  });
});
