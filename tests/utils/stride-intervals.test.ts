import { describe, it, expect } from 'vitest';
import type { StrideLap, StrideSegment } from '../../src/clients/stride.js';
import { boundsFromLaps, boundsFromPlan, planIntervals, stepTypes } from '../../src/utils/stride-intervals.js';

let index = 0;
const step = (overrides: Partial<StrideSegment>): StrideSegment => ({
  index: index++,
  duration: 600,
  duration_unit: 'seconds',
  low_target: 60,
  target_unit: 'percent_of_ftp',
  ...overrides,
});

const lap = (start: number, end: number, wkt_step_index: number | null = null): StrideLap => ({
  start_offset_seconds: start,
  end_offset_seconds: end,
  wkt_step_index,
});

// 10 min warm-up, 2 × (8 min at threshold, 4 min easy), 10 min cool-down: 44 min.
const overUnders = [
  step({ name: 'Warm-up', ramp_start: 50, ramp_end: 75 }),
  step({ name: 'Threshold', duration: 480, low_target: 95, high_target: 100 }),
  step({ name: 'Easy', duration: 240, low_target: 50 }),
  step({ name: 'Threshold', duration: 480, low_target: 95, high_target: 100 }),
  step({ name: 'Easy', duration: 240, low_target: 50 }),
  step({ name: 'Cool-down', low_target: 50 }),
];

describe('stepTypes', () => {
  it('marks steps from about the top of zone 2 as work', () => {
    expect(stepTypes(overUnders, 'FTP_PERCENT', {})).toEqual(['RECOVERY', 'WORK', 'RECOVERY', 'WORK', 'RECOVERY', 'RECOVERY']);
  });

  it('reads watts against FTP, and pace as speed', () => {
    expect(stepTypes([step({ low_target: 150 }), step({ low_target: 260 })], 'WATTS', { ftp: 288 })).toEqual(['RECOVERY', 'WORK']);
    // 6:00/km is easy for a 4:31/km threshold, 4:40/km is work.
    expect(stepTypes([step({ low_target: 360 }), step({ low_target: 280 })], 'PACE_ABSOLUTE', { thresholdPace: 271 })).toEqual([
      'RECOVERY',
      'WORK',
    ]);
  });

  it('compares with the hardest step without a threshold, and treats rests as recovery', () => {
    expect(stepTypes([step({ low_target: 150 }), step({ low_target: 300 }), step({ low_target: 0 })], 'WATTS', {})).toEqual([
      'RECOVERY',
      'WORK',
      'RECOVERY',
    ]);
  });
});

describe('boundsFromLaps', () => {
  it('takes one lap per step', () => {
    const laps = [lap(0, 600), lap(600, 1081), lap(1081, 1320), lap(1320, 1800), lap(1800, 2040), lap(2040, 2640)];
    expect(boundsFromLaps(overUnders, laps)).toEqual(laps.map((l) => [l.start_offset_seconds, l.end_offset_seconds]));
  });

  it('leaves out the lap Zwift adds for riding on after the workout', () => {
    const laps = [lap(0, 600), lap(600, 1080), lap(1080, 1320), lap(1320, 1800), lap(1800, 2040), lap(2040, 2640), lap(2640, 3000)];
    expect(boundsFromLaps(overUnders, laps)).toHaveLength(6);
  });

  it('joins laps tagged with the same step', () => {
    const steps = overUnders.slice(0, 2);
    expect(boundsFromLaps(steps, [lap(0, 300, 0), lap(300, 600, 0), lap(600, 1080, 1)])).toEqual([
      [0, 600],
      [600, 1080],
    ]);
  });

  it("is null when the laps don't line up with the steps", () => {
    expect(boundsFromLaps(overUnders, [lap(0, 1000), lap(1000, 2640)])).toBeNull();
  });
});

describe('boundsFromPlan', () => {
  it('lays timed steps end to end, cutting the last at the end of the recording', () => {
    const result = boundsFromPlan(overUnders, 2600, null);
    expect(result).toEqual({
      bounds: [
        [0, 600],
        [600, 1080],
        [1080, 1320],
        [1320, 1800],
        [1800, 2040],
        [2040, 2600],
      ],
    });
  });

  it('gives up when the recording is well short of the plan', () => {
    expect(boundsFromPlan(overUnders, 1500, null)).toEqual({ reason: 'the recording is shorter than the plan' });
  });

  it('needs laps for a step that lasts until the lap button', () => {
    expect(boundsFromPlan([step({ until_lap_press: true })], 3000, null)).toHaveProperty('reason');
  });

  it("places distance steps by the recording's distance", () => {
    // Steady 4 m/s, a sample every 10 s.
    const time = Array.from({ length: 200 }, (_, i) => i * 10);
    const samples = { time, distance: time.map((t) => t * 4) };
    const steps = [
      step({ name: 'Warm-up', duration: 1000, duration_unit: 'meters', low_target: 75, target_unit: 'percent_of_threshold_pace' }),
      step({ name: 'Rest', duration: 60, low_target: 0 }),
      step({ name: 'Rep', duration: 2000, duration_unit: 'meters', low_target: 100, target_unit: 'percent_of_threshold_pace' }),
    ];
    expect(boundsFromPlan(steps, 1990, samples)).toEqual({
      bounds: [
        [0, 250],
        [250, 310],
        [310, 810],
      ],
    });
    expect(boundsFromPlan(steps, 1990, null)).toHaveProperty('reason');
  });
});

describe('planIntervals', () => {
  it('prefers laps, labels steps and types them', () => {
    const laps = [lap(0, 610), lap(610, 1090), lap(1090, 1330), lap(1330, 1810), lap(1810, 2050), lap(2050, 2650)];
    const result = planIntervals({ steps: overUnders, base: 'FTP_PERCENT', thresholds: {}, elapsedSeconds: 2700, laps, samples: null });

    expect(result).toMatchObject({ ok: true, method: 'laps' });
    expect(result.ok && result.intervals[1]).toEqual({ start_time: 610, end_time: 1090, type: 'WORK', label: 'Threshold' });
  });

  it("falls back to the plan's durations", () => {
    const result = planIntervals({ steps: overUnders, base: 'FTP_PERCENT', thresholds: {}, elapsedSeconds: 2700, laps: [lap(0, 2700)], samples: null });
    expect(result).toMatchObject({ ok: true, method: 'durations' });
    expect(result.ok && result.intervals[0]).toEqual({ start_time: 0, end_time: 600, type: 'RECOVERY', label: 'Warm-up' });
  });

  it('says why when it can tell nothing', () => {
    expect(planIntervals({ steps: [], base: undefined, thresholds: {}, elapsedSeconds: 100, laps: null, samples: null })).toEqual({
      ok: false,
      reason: 'the planned workout has no steps',
    });
  });
});
