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
      name: 'Pettit', sport: 'Cycling', source: 'trainerroad', expected_load: 45, actual_load: 45, actual_duration: '1:00:00', status: 'completed', activity_id: 'i1',
    });
    expect(days[0].completed[0]).toEqual({ id: 'i1', name: 'Pettit', sport: 'Cycling', duration: '1:00:00', load: 45, planned: true });
    expect(days[1].planned[0].status).toBe('missed');
    expect(days[1].completed[0].planned).toBe(false);

    const rated = pairPlannedWithCompleted('2024-12-09', '2024-12-09', '2024-12-11', [], [{ ...completed[0], coach_rating: '4 - Good' }]);
    expect(rated[0].completed[0].coach_rating).toBe('4 - Good');
    expect(days[2].planned[0].status).toBe('today');
    expect(days[3].planned[0].status).toBe('upcoming');
  });

  const date = '2026-12-22';
  const plan = (name: string, expected_duration?: string, extra: Partial<PlannedWorkout> = {}): PlannedWorkout => ({
    id: name, scheduled_for: `${date}T00:00:00-07:00`, name, sport: 'Cycling', source: 'trainerroad', expected_duration, ...extra,
  });
  const done = (id: string, name: string, duration?: string, extra: Partial<NormalizedWorkout> = {}): NormalizedWorkout => ({
    id, start_time: `${date}T1${id.slice(-1)}:00:00-07:00`, activity_type: 'Cycling', name, duration, source: 'intervals.icu', ...extra,
  });
  const pair = (plans: PlannedWorkout[], activities: NormalizedWorkout[]) =>
    pairPlannedWithCompleted(date, date, '2026-12-23', plans, activities)[0];
  const matches = (day: ReturnType<typeof pair>) => Object.fromEntries(day.planned.map((p) => [p.name, p.activity_id]));

  it('puts a workout done while traveling on the day it was where it happened', () => {
    const day = pair([plan('Navetta')], [done('i1', 'Navetta', undefined, {
      start_time: '2026-12-21T23:30:00-07:00', local_start_time: '2026-12-22T07:30:00+01:00',
    })]);

    expect(day.planned[0].status).toBe('completed');
  });

  it('pairs the rides of December 22, 2026 by name, and marks the one cut short as partial', () => {
    const day = pair(
      [plan('Navetta', '1:30:00', { expected_tss: 59 }), plan('Hannan', '2:00:00', { expected_tss: 123 })],
      [
        done('i1', 'Zwift - TrainerRoad: Hannan', '0:38:53', { tss: 39 }),
        done('i2', 'Zwift - TrainerRoad: Navetta', '1:40:08', { tss: 68 }),
      ]
    );

    expect(day.planned).toEqual([
      {
        name: 'Navetta', sport: 'Cycling', source: 'trainerroad', status: 'completed', activity_id: 'i2',
        expected_duration: '1:30:00', actual_duration: '1:40:08', expected_load: 59, actual_load: 68,
      },
      {
        name: 'Hannan', sport: 'Cycling', source: 'trainerroad', status: 'partial', activity_id: 'i1',
        expected_duration: '2:00:00', actual_duration: '0:38:53', expected_load: 123, actual_load: 39,
      },
    ]);
    expect(day.completed.map((c) => c.planned)).toEqual([true, true]);
  });

  it('falls back to the closest duration in the same sport', () => {
    const day = pair([plan('Long', '3:00:00'), plan('Short', '0:45:00')], [done('i1', 'Lunch Ride', '0:50:00'), done('i2', 'Afternoon Ride', '2:50:00')]);
    expect(matches(day)).toEqual({ Long: 'i2', Short: 'i1' });
  });

  it('gives a named activity to its workout even when another is closer in duration', () => {
    const day = pair([plan('Hannan', '2:00:00'), plan('Navetta', '0:40:00')], [done('i1', 'Zwift - TrainerRoad: Hannan', '0:39:00'), done('i2', 'Lunch Ride', '2:00:00')]);
    expect(matches(day)).toEqual({ Hannan: 'i1', Navetta: 'i2' });
  });

  it('tells a workout from its variants, and matches whole words only', () => {
    const variants = pair([plan('Boarstone', '1:00:00'), plan('Boarstone +1', '1:00:00')], [done('i1', 'Zwift - TrainerRoad: Boarstone +1', '1:00:00'), done('i2', 'Zwift - TrainerRoad: Boarstone', '1:00:00')]);
    expect(matches(variants)).toEqual({ Boarstone: 'i2', 'Boarstone +1': 'i1' });

    const words = pair([plan('Bald', '1:00:00'), plan('Other', '2:00:00')], [done('i1', 'Baldy Mountain', '2:00:00')]);
    expect(matches(words)).toEqual({ Bald: undefined, Other: 'i1' });
  });

  it('pairs a workout started twice with the try closest to its plan', () => {
    const day = pair([plan('Hannan', '2:00:00')], [done('i1', 'Zwift - TrainerRoad: Hannan', '0:10:00'), done('i2', 'Zwift - TrainerRoad: Hannan', '2:00:00')]);
    expect(day.planned[0]).toMatchObject({ activity_id: 'i2', status: 'completed' });
    expect(day.completed.map((c) => c.planned)).toEqual([false, true]);
  });

  it("matches the name of the workout's copy in the other calendar, but not another sport's activity", () => {
    const run = plan('Threshold 3', '1:00:00', { sport: 'Running', also_planned_in: [{ source: 'intervals.icu', id: 'e1', name: 'Hill Repeats' }] });
    const other = plan('Easy', '0:30:00', { sport: 'Running' });
    const day = pair([other, run], [done('i1', 'Hill Repeats', '0:30:00', { activity_type: 'Running' })]);
    expect(matches(day)).toEqual({ Easy: undefined, 'Threshold 3': 'i1' });
    expect(pair([run], [done('i1', 'Hill Repeats', '1:00:00')]).planned[0].status).toBe('missed');
  });

  it.each([
    ['at 80% of the duration', '1:00:00', '0:48:00', {}, {}, 'completed'],
    ['just under it', '1:00:00', '0:47:59', {}, {}, 'partial'],
    ['by load without a planned duration', undefined, '1:00:00', { expected_tss: 100 }, { tss: 50 }, 'partial'],
    ['with nothing to compare', undefined, undefined, {}, {}, 'completed'],
  ] as const)('judges a session %s', (_case, expected, actual, planExtra, doneExtra, status) => {
    expect(pair([plan('Ride', expected, planExtra)], [done('i1', 'Ride', actual, doneExtra)]).planned[0].status).toBe(status);
  });

  it("counts a swim's rests, which its plan includes", () => {
    const swim = done('i1', 'Pool Swim', '0:42:00', { activity_type: 'Swimming', end_time: `${date}T12:00:00-07:00` });
    expect(pair([plan('Swim', '1:00:00', { sport: 'Swimming' })], [swim]).planned[0]).toMatchObject({ status: 'completed', actual_duration: '0:42:00' });
  });
});
