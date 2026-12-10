import { describe, it, expect } from 'vitest';
import {
  daysBetween,
  firstDays,
  pairPlannedWithCompleted,
  periodRange,
  previousPeriodRange,
  yearEarlierRange,
} from '../../src/utils/period-review.js';
import type { NormalizedWorkout, PlannedWorkout } from '../../src/types/index.js';

describe('period ranges', () => {
  it('finds the Monday-to-Sunday week containing a date', () => {
    expect(periodRange('week', '2024-12-15')).toEqual({ start: '2024-12-09', end: '2024-12-15' }); // Sunday
    expect(periodRange('week', '2024-12-09')).toEqual({ start: '2024-12-09', end: '2024-12-15' }); // Monday
  });

  it('finds calendar months and years, including leap February', () => {
    expect(periodRange('month', '2024-02-10')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(periodRange('year', '2024-06-01')).toEqual({ start: '2024-01-01', end: '2024-12-31' });
  });

  it('finds the previous period', () => {
    expect(previousPeriodRange('week', '2024-12-09')).toEqual({ start: '2024-12-02', end: '2024-12-08' });
    expect(previousPeriodRange('month', '2024-03-01')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(previousPeriodRange('year', '2024-01-01')).toEqual({ start: '2023-01-01', end: '2023-12-31' });
  });

  it('finds the same period a year earlier, keeping weeks on Mondays', () => {
    expect(yearEarlierRange('week', '2024-12-09')).toEqual({ start: '2023-12-11', end: '2023-12-17' });
    expect(yearEarlierRange('month', '2024-02-01')).toEqual({ start: '2023-02-01', end: '2023-02-28' });
    expect(yearEarlierRange('year', '2024-01-01')).toBeNull();
  });

  it('truncates a range to its first days', () => {
    expect(firstDays({ start: '2024-11-01', end: '2024-11-30' }, 10)).toEqual({ start: '2024-11-01', end: '2024-11-10' });
    expect(firstDays({ start: '2024-02-01', end: '2024-02-29' }, 31)).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(daysBetween('2024-12-01', '2024-12-10')).toBe(10);
  });
});

describe('pairPlannedWithCompleted', () => {
  const planned: PlannedWorkout[] = [
    { id: 'p1', scheduled_for: '2024-12-09T06:00:00Z', name: 'Pettit', sport: 'Cycling', source: 'trainerroad', expected_tss: 45.4 },
    { id: 'p2', scheduled_for: '2024-12-10T06:00:00Z', name: 'Tempo run', sport: 'Running', source: 'intervals.icu' },
    { id: 'p3', scheduled_for: '2024-12-11T06:00:00Z', name: 'Swim', sport: 'Swimming', source: 'trainerroad' },
    { id: 'p4', scheduled_for: '2024-12-12T06:00:00Z', name: 'Ride', sport: 'Cycling', source: 'trainerroad' },
  ];
  const completed: NormalizedWorkout[] = [
    { id: 'i1', start_time: '2024-12-09T06:30:00-05:00', activity_type: 'Cycling', name: 'Pettit', duration: '1:00:00', tss: 44.6, source: 'intervals.icu' },
    { id: 'i2', start_time: '2024-12-10T07:00:00-05:00', activity_type: 'Cycling', name: 'Commute', source: 'intervals.icu' },
  ];

  it('pairs by sport and marks missed, today, upcoming and unplanned', () => {
    const days = pairPlannedWithCompleted('2024-12-09', '2024-12-12', '2024-12-11', planned, completed);

    expect(days.map((d) => d.date)).toEqual(['2024-12-09', '2024-12-10', '2024-12-11', '2024-12-12']);
    expect(days[0].planned[0]).toEqual({
      name: 'Pettit', sport: 'Cycling', source: 'trainerroad', expected_load: 45, status: 'completed', activity_id: 'i1',
    });
    expect(days[0].completed[0]).toEqual({ id: 'i1', name: 'Pettit', sport: 'Cycling', duration: '1:00:00', load: 45, planned: true });
    expect(days[1].planned[0].status).toBe('missed');
    expect(days[1].completed[0].planned).toBe(false);
    expect(days[2].planned[0].status).toBe('today');
    expect(days[3].planned[0].status).toBe('upcoming');
  });
});
