import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import { planThresholdSync, syncThresholds, thresholdsKey } from '../../src/webhooks/threshold-sync.js';
import type { SportProfileThresholds } from '../../src/clients/intervals.js';

describe('planThresholdSync', () => {
  it('seeds a field never synced from Stride, or from Intervals.icu when Stride lacks it', () => {
    const plan = planThresholdSync({ ftp: 288, run_pace: 271 }, { ftp: 280, run_pace: 250, ride_lthr: 172 }, {});
    expect(plan.toIntervals).toEqual([
      { field: 'ftp', from: 280, to: 288 },
      { field: 'run_pace', from: 250, to: 271 },
    ]);
    expect(plan.toStride).toEqual([{ field: 'ride_lthr', from: null, to: 172 }]);
    expect(plan.snapshot).toEqual({ ftp: 288, run_pace: 271, ride_lthr: 172 });
  });

  it('sends each change to the other app, and leaves what matches the snapshot alone', () => {
    const snapshot = { ftp: 288, run_pace: 271, ride_lthr: 165 };
    const plan = planThresholdSync({ ftp: 295, run_pace: 271, ride_lthr: 165 }, { ftp: 288, run_pace: 265, ride_lthr: 165 }, snapshot);
    expect(plan.toIntervals).toEqual([{ field: 'ftp', from: 288, to: 295 }]);
    expect(plan.toStride).toEqual([{ field: 'run_pace', from: 271, to: 265 }]);
    expect(plan.snapshot).toEqual({ ftp: 295, run_pace: 265, ride_lthr: 165 });
  });

  it("lets Stride win when both apps changed, and does nothing on the echo of its own write", () => {
    expect(planThresholdSync({ ftp: 295 }, { ftp: 300 }, { ftp: 288 }).toIntervals).toEqual([{ field: 'ftp', from: 300, to: 295 }]);
    const echo = planThresholdSync({ ftp: 295 }, { ftp: 295 }, { ftp: 295 });
    expect([echo.toIntervals, echo.toStride]).toEqual([[], []]);
  });
});

describe('syncThresholds', () => {
  const ride = (overrides: Partial<SportProfileThresholds> = {}): SportProfileThresholds => ({
    id: 1, types: ['Ride', 'VirtualRide'], ftp: 288, indoor_ftp: 288, lthr: 172, max_hr: 190, ...overrides,
  });
  const run = (overrides: Partial<SportProfileThresholds> = {}): SportProfileThresholds => ({
    id: 2, types: ['Run', 'TrailRun'], lthr: 172, max_hr: 190, threshold_pace: 1000 / 250, ...overrides,
  });

  function fakes(profiles: SportProfileThresholds[], metrics: Record<string, number>) {
    return {
      intervals: {
        getSportProfileThresholds: vi.fn(async () => profiles),
        updateSportProfileThresholds: vi.fn(async () => undefined),
        createEvent: vi.fn(async () => ({}) as never),
        getAthleteTimezone: vi.fn(async () => 'America/Denver'),
      },
      stride: {
        getCurrentMetric: vi.fn(async (type: string) => (type in metrics ? { type, value: metrics[type] } : null)),
        createMetric: vi.fn(async (m: { type: string; value: number }) => m),
      },
    };
  }

  beforeEach(() => {
    redis.strings.clear();
    vi.useFakeTimers({ now: new Date('2026-12-14T18:00:00Z'), toFake: ['Date'] });
  });

  it("seeds Intervals.icu from Stride the first time, one write per profile, with a note", async () => {
    const t = fakes([ride(), run()], {
      FTP: 288,
      RUNNING_THRESHOLD_PACE: 271,
      THRESHOLD_HEART_RATE: 167,
      CYCLING_THRESHOLD_HEART_RATE: 165,
      MAX_HEART_RATE: 194,
    });

    expect(await syncThresholds(t, undefined)).toBe('done');

    expect(t.intervals.updateSportProfileThresholds.mock.calls).toEqual([
      [2, { threshold_pace: 3.69, lthr: 167, max_hr: 194 }, true],
      [1, { lthr: 165, max_hr: 194 }, true],
    ]);
    expect(t.stride.createMetric).not.toHaveBeenCalled();
    expect(JSON.parse((await redis.get(thresholdsKey()))!)).toEqual({
      ftp: 288, run_pace: 271, ride_lthr: 165, run_lthr: 167, ride_max_hr: 194, run_max_hr: 194,
    });
    expect(t.intervals.createEvent).toHaveBeenCalledWith({
      category: 'NOTE',
      name: 'Thresholds from Stride',
      description: [
        '- run threshold pace 4:10/km → 4:31/km',
        '- cycling threshold HR 172 bpm → 165 bpm',
        '- running threshold HR 172 bpm → 167 bpm',
        '- cycling max HR 190 bpm → 194 bpm',
        '- running max HR 190 bpm → 194 bpm',
      ].join('\n'),
      start_date_local: '2026-12-14T00:00:00',
      tags: ['domestique'],
    });
  });

  it('writes a change made in Intervals.icu to Stride, without a note', async () => {
    await redis.set(thresholdsKey('u1'), JSON.stringify({ ftp: 288, run_pace: 271 }));
    const t = fakes([ride({ ftp: 295, indoor_ftp: 295 }), run({ threshold_pace: 1000 / 271, lthr: undefined, max_hr: undefined })], {
      FTP: 288,
      RUNNING_THRESHOLD_PACE: 271,
    });

    await syncThresholds(t, 'u1');

    expect(t.stride.createMetric.mock.calls).toEqual([
      [{ type: 'FTP', value: 295 }],
      [{ type: 'CYCLING_THRESHOLD_HEART_RATE', value: 172 }],
      [{ type: 'CYCLING_MAX_HEART_RATE', value: 190 }],
    ]);
    expect(t.intervals.updateSportProfileThresholds).not.toHaveBeenCalled();
    expect(t.intervals.createEvent).not.toHaveBeenCalled();
  });

  it("moves indoor FTP with FTP only when the athlete hadn't set it apart, and keeps HR zones", async () => {
    const snapshot = JSON.stringify({ ftp: 288 });
    await redis.set(thresholdsKey(), snapshot);
    const same = fakes([{ id: 1, types: ['Ride'], ftp: 288, indoor_ftp: 288 }], { FTP: 300 });
    await syncThresholds(same, undefined);
    expect(same.intervals.updateSportProfileThresholds).toHaveBeenCalledWith(1, { ftp: 300, indoor_ftp: 300 }, false);
    expect(same.intervals.createEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Stride: FTP 288 W → 300 W' }));

    await redis.set(thresholdsKey(), snapshot);
    const apart = fakes([{ id: 1, types: ['Ride'], ftp: 288, indoor_ftp: 270 }], { FTP: 300 });
    await syncThresholds(apart, undefined);
    expect(apart.intervals.updateSportProfileThresholds).toHaveBeenCalledWith(1, { ftp: 300 }, false);
  });

  it('settles once both apps match, so the echo of a write writes nothing', async () => {
    const t = fakes([ride({ lthr: 165, max_hr: 194 }), run({ threshold_pace: 3.69, lthr: 167, max_hr: 194 })], {
      FTP: 288, RUNNING_THRESHOLD_PACE: 271, THRESHOLD_HEART_RATE: 167, CYCLING_THRESHOLD_HEART_RATE: 165, MAX_HEART_RATE: 194,
    });
    await syncThresholds(t, undefined);
    await syncThresholds(t, undefined);
    expect(t.intervals.updateSportProfileThresholds).not.toHaveBeenCalled();
    expect(t.stride.createMetric).not.toHaveBeenCalled();
  });

  it('keeps the old snapshot when a write fails, so the retry tries again', async () => {
    await redis.set(thresholdsKey(), JSON.stringify({ ftp: 288 }));
    const t = fakes([{ id: 1, types: ['Ride'], ftp: 288, indoor_ftp: 288 }], { FTP: 300 });
    t.intervals.updateSportProfileThresholds.mockRejectedValueOnce(new Error('Intervals.icu is down'));

    await expect(syncThresholds(t, undefined)).rejects.toThrow('Intervals.icu is down');
    expect(JSON.parse((await redis.get(thresholdsKey()))!)).toEqual({ ftp: 288 });
  });

  it("doesn't fail over the note", async () => {
    await redis.set(thresholdsKey(), JSON.stringify({ ftp: 288 }));
    const t = fakes([{ id: 1, types: ['Ride'], ftp: 288 }], { FTP: 300 });
    t.intervals.createEvent.mockRejectedValueOnce(new Error('nope'));
    expect(await syncThresholds(t, undefined)).toBe('done');
  });
});
