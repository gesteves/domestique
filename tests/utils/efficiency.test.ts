import { describe, it, expect } from 'vitest';
import {
  efficiencyFactor,
  isoWeekStart,
  isSteadySession,
  leastSquaresSlope,
  runningEfficiencyFactor,
  steadyCriteria,
  summarizeEfficiency,
  weeklyEfficiency,
  type EfficiencyPoint,
} from '../../src/utils/efficiency.js';
import type { ActivityMetrics } from '../../src/types/index.js';

function metrics(overrides: Partial<ActivityMetrics> = {}): ActivityMetrics {
  return {
    id: 'i1',
    start_time: '2026-11-19T16:30:00-07:00',
    date: '2026-11-19',
    activity_type: 'Cycling',
    is_indoor: true,
    is_race: false,
    moving_time: 7200,
    intensity: 0.72,
    variability_index: 1.01,
    efficiency_factor: 1.42,
    average_hr: 130,
    lthr: 172,
    ...overrides,
  };
}

describe('efficiency', () => {
  describe('isSteadySession', () => {
    it('keeps a long, easy, even ride', () => {
      expect(isSteadySession(metrics(), 'cycling')).toBe(true);
    });

    it('drops races, short sessions, hard sessions, and uneven rides', () => {
      expect(isSteadySession(metrics({ is_race: true }), 'cycling')).toBe(false);
      expect(isSteadySession(metrics({ moving_time: 44 * 60 }), 'cycling')).toBe(false);
      expect(isSteadySession(metrics({ intensity: 0.81 }), 'cycling')).toBe(false);
      expect(isSteadySession(metrics({ variability_index: 1.1 }), 'cycling')).toBe(false);
      expect(isSteadySession(metrics({ variability_index: undefined }), 'cycling')).toBe(false);
    });

    it('keeps the boundaries', () => {
      expect(isSteadySession(metrics({ moving_time: 45 * 60, intensity: 0.8, variability_index: 1.05 }), 'cycling')).toBe(true);
    });

    it('uses heart rate against LTHR when there is no intensity factor', () => {
      const run = metrics({ activity_type: 'Running', moving_time: 1800, intensity: undefined, variability_index: undefined });
      expect(isSteadySession({ ...run, average_hr: 149 }, 'running')).toBe(true); // 149 / 172 = 0.866
      expect(isSteadySession({ ...run, average_hr: 151 }, 'running')).toBe(false);
      expect(isSteadySession({ ...run, lthr: undefined }, 'running')).toBe(false);
    });

    it("doesn't need a variability index for runs", () => {
      expect(isSteadySession(metrics({ activity_type: 'Running', variability_index: undefined }), 'running')).toBe(true);
    });
  });

  describe('steadyCriteria', () => {
    it('describes the filter per sport', () => {
      expect(steadyCriteria('cycling')).toContain('45 minutes');
      expect(steadyCriteria('cycling')).toContain('variability index at most 1.05');
      expect(steadyCriteria('running')).toContain('30 minutes');
      expect(steadyCriteria('running')).not.toContain('variability');
    });
  });

  describe('efficiencyFactor', () => {
    it("uses Intervals.icu's factor for rides", () => {
      expect(efficiencyFactor(metrics(), 'cycling')).toBe(1.42);
      expect(efficiencyFactor(metrics({ efficiency_factor: 0 }), 'cycling')).toBeUndefined();
    });

    it('uses gradient-adjusted speed per beat for runs, else average speed', () => {
      const run = metrics({ activity_type: 'Running', average_hr: 150, average_speed: 3, gap: 3.25 });
      expect(runningEfficiencyFactor(run)).toBeCloseTo(1.3); // 195 m/min / 150
      expect(runningEfficiencyFactor({ ...run, gap: undefined })).toBeCloseTo(1.2);
      expect(efficiencyFactor({ ...run, average_hr: undefined }, 'running')).toBeUndefined();
    });
  });

  describe('isoWeekStart', () => {
    it('returns the Monday', () => {
      expect(isoWeekStart('2026-11-19')).toBe('2026-11-16'); // Thursday
      expect(isoWeekStart('2026-11-16')).toBe('2026-11-16'); // Monday
      expect(isoWeekStart('2026-11-22')).toBe('2026-11-16'); // Sunday
    });
  });

  describe('leastSquaresSlope', () => {
    it('fits a line', () => {
      expect(leastSquaresSlope([{ x: 0, y: 1 }, { x: 1, y: 3 }, { x: 2, y: 5 }])).toBeCloseTo(2);
    });

    it('needs three points with some spread', () => {
      expect(leastSquaresSlope([{ x: 0, y: 1 }, { x: 1, y: 3 }])).toBeUndefined();
      expect(leastSquaresSlope([{ x: 1, y: 1 }, { x: 1, y: 3 }, { x: 1, y: 2 }])).toBeUndefined();
    });
  });

  const points: EfficiencyPoint[] = [
    { date: '2026-11-02', environment: 'indoor', efficiency_factor: 1.4, decoupling: 2 },
    { date: '2026-11-04', environment: 'indoor', efficiency_factor: 1.42 },
    { date: '2026-11-07', environment: 'outdoor', efficiency_factor: 1.6, decoupling: 4 },
    { date: '2026-11-23', environment: 'indoor', efficiency_factor: 1.48, decoupling: -1 },
    { date: '2026-11-25', environment: 'indoor', efficiency_factor: 1.5, decoupling: 1 },
  ];

  describe('weeklyEfficiency', () => {
    it('averages per week and environment, oldest first', () => {
      expect(weeklyEfficiency(points)).toEqual([
        { week_start: '2026-11-02', environment: 'indoor', sessions: 2, efficiency_factor: 1.41, decoupling: 2 },
        { week_start: '2026-11-02', environment: 'outdoor', sessions: 1, efficiency_factor: 1.6, decoupling: 4 },
        { week_start: '2026-11-23', environment: 'indoor', sessions: 2, efficiency_factor: 1.49, decoupling: 0 },
      ]);
    });
  });

  describe('summarizeEfficiency', () => {
    it('summarizes indoors and outdoors apart', () => {
      const [indoor, outdoor] = summarizeEfficiency(points, '2026-11-01', '2026-11-28');

      expect(indoor.environment).toBe('indoor');
      expect(indoor.sessions).toBe(4);
      expect(indoor.efficiency_factor).toBeCloseTo(1.45);
      expect(indoor.first_half_efficiency_factor).toBeCloseTo(1.41);
      expect(indoor.second_half_efficiency_factor).toBeCloseTo(1.49);
      expect(indoor.change_percent).toBeCloseTo((0.08 / 1.41) * 100);
      expect(indoor.slope_per_4_weeks).toBeGreaterThan(0);
      expect(indoor.decoupling).toBeCloseTo(2 / 3);

      expect(outdoor).toMatchObject({ environment: 'outdoor', sessions: 1, efficiency_factor: 1.6 });
      expect(outdoor.change_percent).toBeUndefined();
      expect(outdoor.slope_per_4_weeks).toBeUndefined();
    });

    it('leaves out an environment with no sessions', () => {
      expect(summarizeEfficiency(points.filter((p) => p.environment === 'indoor'), '2026-11-01', '2026-11-28'))
        .toHaveLength(1);
    });
  });
});
