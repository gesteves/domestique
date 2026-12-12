import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { HistoricalTools } from '../../src/tools/historical.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { WhoopClient } from '../../src/clients/whoop.js';
import { ToolInputError } from '../../src/errors/index.js';
import { efficiencyTrendsHint, compareWorkoutsHint } from '../../src/utils/hints/index.js';
import type { ActivityMetrics, StrainActivity, WorkIntervalMetrics } from '../../src/types/index.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/whoop.js');

function ride(id: string, date: string, overrides: Partial<ActivityMetrics> = {}): ActivityMetrics {
  return {
    id,
    start_time: `${date}T16:30:00-07:00`,
    date,
    activity_type: 'Cycling',
    name: 'Zwift - TrainerRoad: Polar Bear -3',
    is_indoor: true,
    is_race: false,
    moving_time: 7200,
    intensity: 0.72,
    variability_index: 1.01,
    efficiency_factor: 1.42,
    decoupling: 1.5,
    average_hr: 130,
    average_power: 196,
    normalized_power: 198,
    rpe: 4,
    ...overrides,
  };
}

describe('HistoricalTools efficiency and comparison', () => {
  let tools: HistoricalTools;
  let intervals: IntervalsClient;
  let whoop: WhoopClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T19:00:00Z'));

    intervals = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
    whoop = new WhoopClient({ accessToken: 'test', refreshToken: 'test', clientId: 'test', clientSecret: 'test' });
    vi.mocked(intervals.getAthleteTimezone).mockResolvedValue('America/Denver');
    vi.mocked(whoop.getWorkouts).mockResolvedValue([]);
    tools = new HistoricalTools(intervals, whoop);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getEfficiencyTrends', () => {
    it('rejects a range that includes today', async () => {
      await expect(tools.getEfficiencyTrends({ oldest: '2026-12-01', newest: '2026-12-12', sport: 'cycling' }))
        .rejects.toThrow(ToolInputError);
      await expect(tools.getEfficiencyTrends({ oldest: '2026-12-01', newest: '2026-12-12', sport: 'cycling' }))
        .rejects.toThrow(/get_efficiency_trends cannot be used for today/);
    });

    it('keeps steady rides by default, ends yesterday, and formats them', async () => {
      vi.mocked(intervals.getActivityMetrics).mockResolvedValue([
        ride('i2', '2026-11-22', { efficiency_factor: 1.48 }),
        ride('i1', '2026-11-08'),
        ride('i3', '2026-11-19', { intensity: 0.81, variability_index: 1.1, efficiency_factor: 1.53, name: 'Zwift - TrainerRoad: Yarbrough' }),
        ride('i4', '2026-11-20', { efficiency_factor: undefined }),
      ]);

      const result = await tools.getEfficiencyTrends({ oldest: '2026-11-01', sport: 'cycling' });

      expect(intervals.getActivityMetrics).toHaveBeenCalledWith('2026-11-01', '2026-12-11', 'cycling');
      expect(result.period).toEqual({ start_date: '2026-11-01', end_date: '2026-12-11', days: 41 });
      expect(result.steady_only).toBe(true);
      expect(result.criteria).toContain('45 minutes');
      expect(result.sessions_with_data).toBe(3);
      expect(result.sessions.map((s) => s.id)).toEqual(['i1', 'i2']);
      expect(result.sessions[0]).toMatchObject({
        date: '2026-11-08',
        environment: 'indoor',
        duration: '2:00:00',
        intensity_factor: 0.72,
        efficiency_factor: 1.42,
        hr_decoupling: '1.5%',
        average_heart_rate: '130 bpm',
        normalized_power: '198 W',
      });
      expect(result.sessions[0].pace).toBeUndefined();
      expect(result.weekly.map((w) => w.week_start)).toEqual(['2026-11-02', '2026-11-16']);
      expect(result.summary).toEqual([
        expect.objectContaining({
          environment: 'indoor',
          sessions: 2,
          first_half_efficiency_factor: 1.42,
          second_half_efficiency_factor: 1.48,
          change: '+4.2%',
        }),
      ]);
      expect(efficiencyTrendsHint(result)).toMatch(/Only 2 steady session/);
    });

    it('keeps every session with data when steady_only is false', async () => {
      vi.mocked(intervals.getActivityMetrics).mockResolvedValue([
        ride('i1', '2026-11-08'),
        ride('i3', '2026-11-19', { intensity: 0.81, variability_index: 1.1 }),
      ]);
      const result = await tools.getEfficiencyTrends({ oldest: '2026-11-01', newest: '2026-11-30', sport: 'cycling', steady_only: false });
      expect(result.sessions).toHaveLength(2);
      expect(result.criteria).toBeUndefined();
    });

    it('computes running efficiency from gradient-adjusted speed and gives pace', async () => {
      vi.mocked(intervals.getActivityMetrics).mockResolvedValue([
        ride('r1', '2026-11-10', {
          activity_type: 'Running', name: 'Easy Run', moving_time: 2400, intensity: 0.7,
          variability_index: undefined, efficiency_factor: undefined, average_hr: 150, average_speed: 3.2, gap: 3.25,
        }),
      ]);
      const result = await tools.getEfficiencyTrends({ oldest: '2026-11-01', newest: '2026-11-30', sport: 'running' });
      expect(result.sessions[0]).toMatchObject({ efficiency_factor: 1.3, pace: '5:13/km', gap: '5:08/km' });
      expect(result.sessions[0].normalized_power).toBeUndefined();
    });
  });

  describe('compareWorkouts', () => {
    const target = ride('i10', '2026-12-11', { normalized_power: 204, average_hr: 128, efficiency_factor: 1.5, rpe: 3 });
    const work = (n: number): WorkIntervalMetrics[] =>
      Array.from({ length: n }, () => ({ moving_time: 600, average_power: 200, average_hr: 130 }));

    beforeEach(() => {
      vi.mocked(intervals.getActivityMetricsById).mockResolvedValue(target);
      vi.mocked(intervals.getWorkIntervalMetrics).mockResolvedValue(work(3));
    });

    it('finds earlier executions on any platform and compares them', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([
        target,
        ride('i9', '2026-11-22', { name: 'Rouvy - TrainerRoad: Polar Bear -3', normalized_power: 198, average_hr: 131, efficiency_factor: 1.42 }),
        ride('i8', '2026-10-24', { name: 'Rouvy - TrainerRoad: Polar Bear -3', normalized_power: 196, average_hr: 133, efficiency_factor: 1.38, rpe: 5 }),
        ride('i7', '2026-10-15', { name: 'Rouvy - TrainerRoad: Polar Bear -2' }),
        ride('i6', '2026-11-01', { name: 'Polar Bear -3', activity_type: 'Running' }),
        ride('i5', '2025-10-01', { name: 'Polar Bear -3' }),
      ]);
      vi.mocked(intervals.getWorkIntervalMetrics).mockImplementation(async (id) => (id === 'i8' ? work(2) : work(3)));

      const result = await tools.compareWorkouts({ activity_id: 'i10' });

      expect(intervals.searchActivities).toHaveBeenCalledWith('Polar Bear -3');
      expect(result.workout).toBe('Polar Bear -3');
      expect(result.lookback_days).toBe(365);
      expect(result.previous.map((p) => p.id)).toEqual(['i9', 'i8']);
      expect(result.target.work_intervals?.intervals).toHaveLength(3);
      expect(result.previous[0].work_intervals?.intervals).toHaveLength(3);
      expect(result.previous[1].work_intervals?.intervals).toBeUndefined();
      expect(result.previous[1].work_intervals?.count).toBe(2);
      expect(result.deltas?.vs_last).toMatchObject({
        normalized_power: '+6 W',
        average_heart_rate: '-3 bpm',
        efficiency_factor: '+0.08',
        rpe: '-1.0',
        work_interval_power: '0 W',
      });
      expect(result.deltas?.vs_average).toMatchObject({ normalized_power: '+7 W', average_heart_rate: '-4 bpm', efficiency_factor: '+0.10' });
      expect(compareWorkoutsHint(result)).toBeUndefined();
    });

    it('takes WORK interval deltas only from executions with the same interval count', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([ride('i9', '2026-11-22'), ride('i8', '2026-10-24')]);
      vi.mocked(intervals.getWorkIntervalMetrics).mockImplementation(async (id) =>
        id === 'i9'
          ? Array.from({ length: 5 }, () => ({ moving_time: 120, average_power: 150, average_hr: 120 }))
          : id === 'i8'
            ? Array.from({ length: 3 }, () => ({ moving_time: 600, average_power: 190, average_hr: 128 }))
            : work(3)
      );

      const result = await tools.compareWorkouts({ activity_id: 'i10' });

      expect(result.deltas?.vs_last.work_interval_power).toBeUndefined();
      expect(result.deltas?.vs_average.work_interval_power).toBe('+10 W');
      expect(result.deltas?.vs_average.work_interval_heart_rate).toBe('+2 bpm');
      expect(compareWorkoutsHint(result)).toBeUndefined();
    });

    it('matches variants when asked', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([
        ride('i7', '2026-10-15', { name: 'Rouvy - TrainerRoad: Polar Bear -2' }),
      ]);
      const result = await tools.compareWorkouts({ activity_id: 'i10', include_variants: true });
      expect(intervals.searchActivities).toHaveBeenCalledWith('Polar Bear');
      expect(result.previous.map((p) => p.id)).toEqual(['i7']);
    });

    it('respects the limit and the lookback', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([
        ride('a', '2026-12-01'), ride('b', '2026-11-20'), ride('c', '2026-11-10'),
      ]);
      expect((await tools.compareWorkouts({ activity_id: 'i10', limit: 2 })).previous.map((p) => p.id)).toEqual(['a', 'b']);
      expect((await tools.compareWorkouts({ activity_id: 'i10', lookback_days: 15 })).previous.map((p) => p.id)).toEqual(['a']);
    });

    it('adds Whoop strain matched by start time, fetching only the days needed', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([ride('i9', '2026-11-22')]);
      vi.mocked(whoop.getWorkouts).mockImplementation(async (start) => [
        {
          id: `w-${start}`,
          start_time: `${start}T16:31:00-07:00`,
          end_time: `${start}T18:30:00-07:00`,
          activity_type: 'Cycling',
          duration: '1:59:00',
          strain_score: start === '2026-12-11' ? 14.23 : 15.6,
        } as StrainActivity,
      ]);

      const result = await tools.compareWorkouts({ activity_id: 'i10' });

      expect(vi.mocked(whoop.getWorkouts).mock.calls.map((c) => c[0]).sort()).toEqual(['2026-11-22', '2026-12-11']);
      expect(result.target.whoop_strain).toBe(14.2);
      expect(result.previous[0].whoop_strain).toBe(15.6);
      expect(result.whoop_unavailable).toBeUndefined();
    });

    it('degrades when Whoop or intervals fail', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([ride('i9', '2026-11-22')]);
      vi.mocked(whoop.getWorkouts).mockRejectedValue(new Error('Whoop down'));
      vi.mocked(intervals.getWorkIntervalMetrics).mockRejectedValue(new Error('Intervals down'));

      const result = await tools.compareWorkouts({ activity_id: 'i10' });

      expect(result.whoop_unavailable).toBe(true);
      expect(result.target.work_intervals).toBeUndefined();
      expect(result.previous).toHaveLength(1);
    });

    it('returns no earlier executions, with a hint, when nothing matches', async () => {
      vi.mocked(intervals.searchActivities).mockResolvedValue([target]);
      const result = await tools.compareWorkouts({ activity_id: 'i10' });
      expect(result.previous).toEqual([]);
      expect(result.deltas).toBeUndefined();
      expect(compareWorkoutsHint(result)).toMatch(/No earlier executions of "Polar Bear -3".*include_variants: true/);
    });

    it('refuses a Strava-only or unnamed activity', async () => {
      vi.mocked(intervals.getActivityMetricsById).mockResolvedValueOnce(null);
      await expect(tools.compareWorkouts({ activity_id: 'i10' })).rejects.toThrow(/imported from Strava/);
      vi.mocked(intervals.getActivityMetricsById).mockResolvedValueOnce({ ...target, name: undefined });
      await expect(tools.compareWorkouts({ activity_id: 'i10' })).rejects.toThrow(/has no name/);
    });
  });
});
