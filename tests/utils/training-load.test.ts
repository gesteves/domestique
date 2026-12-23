import { describe, it, expect } from 'vitest';
import { groupTrainingLoadByWeek, plannedLoadByDay, projectTrainingLoad } from '../../src/utils/training-load.js';
import type { DailyTrainingLoad } from '../../src/types/index.js';

describe('groupTrainingLoadByWeek', () => {
  it('carries the estimated FTP from the last reported day of each week', () => {
    const days: DailyTrainingLoad[] = [
      { date: '2026-12-07', ctl: 66, atl: 56, tsb: 10, ctl_load: 0, eftp: [{ sport: 'cycling', eftp: '249 W' }] },
      { date: '2026-12-08', ctl: 67, atl: 62, tsb: 5, ctl_load: 99, eftp: [{ sport: 'cycling', eftp: '248 W' }] },
      ...projectTrainingLoad({ date: '2026-12-08', ctl: 67, atl: 62 }, new Map([['2026-12-09', 90]]), '2026-12-10'),
    ];

    const [week] = groupTrainingLoadByWeek(days);

    expect(week.week_start).toBe('2026-12-07');
    expect(week.projected).toBe(true);
    expect(week.eftp).toEqual([{ sport: 'cycling', eftp: '248 W' }]);
  });

  it('leaves eftp out of a week with no estimate', () => {
    const projected = projectTrainingLoad({ date: '2026-12-13', ctl: 67, atl: 62 }, new Map(), '2026-12-15');

    const weeks = groupTrainingLoadByWeek(projected);

    expect(weeks).toHaveLength(1);
    expect(weeks[0]).not.toHaveProperty('eftp');
    expect(projected.every((d) => d.eftp === undefined)).toBe(true);
  });
});

describe('plannedLoadByDay', () => {
  it("gives the last day each sport has load, ignoring workouts without any", () => {
    const workout = (scheduled_for: string, sport: 'Cycling' | 'Running' | 'Swimming', expected_tss?: number) =>
      ({ id: scheduled_for + sport, name: sport, scheduled_for, sport, expected_tss, source: 'trainerroad' as const });

    const { ends, unknown } = plannedLoadByDay([
      workout('2027-01-17', 'Running', 70),
      workout('2027-01-14', 'Running', 50),
      workout('2027-02-10', 'Running'),
      workout('2027-02-20', 'Cycling', 90),
      workout('2027-02-20', 'Swimming'),
    ]);

    expect(ends).toEqual([
      { sport: 'cycling', date: '2027-02-20' },
      { sport: 'running', date: '2027-01-17' },
    ]);
    expect(unknown).toBe(2);
  });
});
