import { describe, it, expect } from 'vitest';
import {
  averageNumbers,
  buildComparedWorkout,
  comparisonKind,
  comparisonNumbers,
  formatDeltas,
  timeWeightedMean,
} from '../../src/utils/workout-comparison.js';
import { formatPaceChange, formatSignedChange } from '../../src/utils/format-units.js';
import { runWithUnitPreferences } from '../../src/utils/unit-context.js';
import type { ActivityMetrics, UnitPreferences, WorkIntervalMetrics } from '../../src/types/index.js';

const IMPERIAL: UnitPreferences = {
  system: 'imperial',
  weight: 'lb',
  temperature: 'fahrenheit',
  wind: 'mph',
  precipitation: 'inches',
  height: 'feet',
};

function ride(overrides: Partial<ActivityMetrics> = {}): ActivityMetrics {
  return {
    id: 'i1',
    start_time: '2026-11-19T16:30:00-07:00',
    date: '2026-11-19',
    activity_type: 'Cycling',
    name: 'Zwift - TrainerRoad: Yarbrough',
    is_indoor: true,
    is_race: false,
    moving_time: 7200,
    intensity: 0.812,
    efficiency_factor: 1.534,
    decoupling: -0.5,
    average_hr: 140,
    average_power: 206,
    normalized_power: 227,
    tss: 130,
    rpe: 4,
    feel: 2,
    ...overrides,
  };
}

const work: WorkIntervalMetrics[] = [
  { moving_time: 300, average_power: 250, average_hr: 150 },
  { moving_time: 600, average_power: 256, average_hr: 156 },
];

describe('workout-comparison', () => {
  describe('formatSignedChange', () => {
    it('signs and rounds the change', () => {
      expect(formatSignedChange(6.4, 'W')).toBe('+6 W');
      expect(formatSignedChange(-3, 'bpm')).toBe('-3 bpm');
      expect(formatSignedChange(0.2, 'W')).toBe('0 W');
      expect(formatSignedChange(-0.004, '', 2)).toBe('0.00');
      expect(formatSignedChange(0.04, '', 2)).toBe('+0.04');
    });
  });

  describe('formatPaceChange', () => {
    it('formats per km, or per mile for imperial athletes', () => {
      expect(formatPaceChange(-5)).toBe('-0:05/km');
      expect(formatPaceChange(72)).toBe('+1:12/km');
      runWithUnitPreferences(IMPERIAL, () => {
        expect(formatPaceChange(-10)).toBe('-0:16/mi');
      });
    });
  });

  describe('comparisonKind', () => {
    it('goes by sport', () => {
      expect(comparisonKind(ride())).toBe('ride');
      expect(comparisonKind(ride({ activity_type: 'Running' }))).toBe('run');
      expect(comparisonKind(ride({ activity_type: 'Swimming' }))).toBe('swim');
      expect(comparisonKind(ride({ activity_type: 'Strength' }))).toBe('other');
    });
  });

  describe('timeWeightedMean', () => {
    it('weights each interval by its time and skips missing values', () => {
      expect(timeWeightedMean(work, 'average_power')).toBeCloseTo(254);
      expect(timeWeightedMean([{ moving_time: 300, average_power: 250 }, { moving_time: 300 }], 'average_power')).toBe(250);
      expect(timeWeightedMean([], 'average_hr')).toBeUndefined();
    });
  });

  describe('formatDeltas', () => {
    it('subtracts the reference from the target for numbers both have', () => {
      const target = comparisonNumbers(ride(), 'ride', work);
      const reference = comparisonNumbers(ride({ normalized_power: 221, average_hr: 143, efficiency_factor: 1.5, rpe: undefined }), 'ride', null);
      expect(formatDeltas(target, reference, 'ride')).toEqual({
        average_power: '0 W',
        normalized_power: '+6 W',
        pace: undefined,
        average_heart_rate: '-3 bpm',
        efficiency_factor: '+0.03',
        rpe: undefined,
        work_interval_power: undefined,
        work_interval_pace: undefined,
        work_interval_heart_rate: undefined,
      });
    });

    it('gives pace changes for runs, negative when faster', () => {
      const run = (gap: number) => ride({ activity_type: 'Running', gap, average_hr: 150 });
      const deltas = formatDeltas(comparisonNumbers(run(3.333), 'run', null), comparisonNumbers(run(3.2), 'run', null), 'run');
      expect(deltas.pace).toBe('-0:12/km');
    });
  });

  describe('averageNumbers', () => {
    it('averages each number over the executions that have it', () => {
      expect(averageNumbers([{ average_power: 200, rpe: 4 }, { average_power: 210 }])).toEqual({ average_power: 205, rpe: 4 });
    });
  });

  describe('buildComparedWorkout', () => {
    it('formats a ride with its WORK intervals', () => {
      const row = buildComparedWorkout(ride(), 'ride', work, 16.09, true);
      expect(row).toMatchObject({
        id: 'i1',
        duration: '2:00:00',
        intensity_factor: 0.81,
        normalized_power: '227 W',
        average_heart_rate: '140 bpm',
        efficiency_factor: 1.53,
        hr_decoupling: '-0.5%',
        rpe: '4 - Comfortable',
        feel: '2 - Good',
        whoop_strain: 16.1,
        intervals_icu_url: 'https://intervals.icu/activities/i1',
      });
      expect(row.pace).toBeUndefined();
      expect(row.work_intervals).toEqual({
        count: 2,
        average_power: '254 W',
        average_pace: undefined,
        average_heart_rate: '154 bpm',
        intervals: [
          { duration: '0:05:00', average_power: '250 W', average_pace: undefined, average_heart_rate: '150 bpm' },
          { duration: '0:10:00', average_power: '256 W', average_pace: undefined, average_heart_rate: '156 bpm' },
        ],
      });
    });

    it('lists intervals only when asked, and leaves work_intervals out without any', () => {
      expect(buildComparedWorkout(ride(), 'ride', work, undefined, false).work_intervals?.intervals).toBeUndefined();
      expect(buildComparedWorkout(ride(), 'ride', [], undefined, false).work_intervals).toBeUndefined();
      expect(buildComparedWorkout(ride(), 'ride', null, undefined, false).work_intervals).toBeUndefined();
    });

    it('gives pace instead of power for runs', () => {
      const row = buildComparedWorkout(
        ride({ activity_type: 'Running', average_speed: 3.2, gap: 3.25, average_hr: 150 }),
        'run',
        [{ moving_time: 600, average_speed: 4 }],
        undefined,
        false
      );
      expect(row.pace).toBe('5:13/km');
      expect(row.gap).toBe('5:08/km');
      expect(row.efficiency_factor).toBe(1.3);
      expect(row.work_intervals).toMatchObject({ count: 1, average_pace: '4:10/km', average_power: undefined });
    });
  });
});
