import { describe, expect, it } from 'vitest';
import { averageErgPower, withErgStats } from '../../src/utils/erg-stats.js';

const streams = (time: number[], watts: Array<number | null>) => [
  { type: 'time', data: time },
  { type: 'watts', data: watts },
];

describe('averageErgPower', () => {
  it('weights each sample by how long it lasted', () => {
    // 200 W for 2 s, then 50 W for 8 s: a plain mean of the samples would say 125.
    expect(averageErgPower(streams([0, 1, 2, 10], [200, 200, 50, 50]))).toBe(80);
  });

  it('leaves out pauses in the recording, but not slow strokes', () => {
    expect(averageErgPower(streams([0, 10, 130, 140], [100, 300, 200, 0]))).toBe(150);
    expect(averageErgPower(streams([0, 10, 28], [100, 50, 0]))).toBeCloseTo((100 * 10 + 50 * 18) / 28);
  });

  it('skips missing samples, and is null without power', () => {
    expect(averageErgPower(streams([0, 1, 2, 3], [100, null, 200, 200]))).toBe(150);
    expect(averageErgPower(streams([0, 1], [null, null]))).toBeNull();
    expect(averageErgPower([{ type: 'time', data: [0, 1] }])).toBeNull();
    expect(averageErgPower([])).toBeNull();
  });
});

describe('withErgStats', () => {
  it('fills in power and weights groups by duration, keeping what Intervals.icu gives', () => {
    const { intervals, groups } = withErgStats(
      [
        { group_id: 'work', start_time: 0, end_time: 10, average_speed: 4 },
        { start_time: 10, end_time: 20 },
        { group_id: 'work', start_time: 20, end_time: 50 },
        { group_id: 'given', start_time: 0, end_time: 10, average_watts: 999 },
      ],
      [{ id: 'work', average_speed: 3.9 }, { id: 'given', average_watts: 998 }, { id: 'empty' }],
      streams([0, 10, 20, 50], [100, 40, 200, 0])
    );
    expect(intervals.map((i) => i.average_watts)).toEqual([100, 40, 200, 999]);
    expect(intervals[0].average_speed).toBe(4);
    expect(groups.map((g) => g.average_watts)).toEqual([175, 998, undefined]);
    expect(groups[0].average_speed).toBe(3.9);
  });

  it('takes a paused rest out of the speed and power of the interval it was counted in', () => {
    // 60 s of rowing at 4 m/s, then 120 s with nothing recorded.
    const { intervals, groups } = withErgStats(
      [{ group_id: 'g', start_time: 0, end_time: 180, distance: 240, average_speed: 240 / 180 }],
      [{ id: 'g', average_speed: 240 / 180 }],
      streams([0, 20, 40, 60, 180], [150, 150, 150, 150, 0])
    );
    expect(intervals[0]).toMatchObject({ average_speed: 4, average_watts: 150 });
    expect(groups[0]).toMatchObject({ average_speed: 4, average_watts: 150 });
  });
});
