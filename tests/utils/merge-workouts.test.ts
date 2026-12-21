import { describe, it, expect } from 'vitest';
import { mergePlannedWorkoutSources, mergeWorkouts, mirroredTrainerRoadUid } from '../../src/utils/workout-utils.js';
import type { PlannedWorkout } from '../../src/types/index.js';

describe('mergeWorkouts', () => {
  const createWorkout = (overrides: Partial<PlannedWorkout> = {}): PlannedWorkout => ({
    id: 'test-id',
    name: 'Test Workout',
    scheduled_for: '2024-12-15T08:00:00',
    sport: 'Cycling',
    source: 'intervals.icu',
    ...overrides,
  });

  it('should return all TrainerRoad workouts', () => {
    const tr = [createWorkout({ id: 'tr-1', name: 'TR Workout', source: 'trainerroad' })];
    const icu = [createWorkout({ id: 'icu-1', name: 'Different Workout', expected_tss: 100, source: 'intervals.icu' })];
    const result = mergeWorkouts(tr, icu);
    expect(result).toHaveLength(2);
  });

  it('should exclude duplicate Intervals.icu workouts', () => {
    const tr = [createWorkout({ id: 'tr-1', name: 'Tempo Run', source: 'trainerroad' })];
    const icu = [createWorkout({ id: 'icu-1', name: 'Tempo Run', source: 'intervals.icu' })];
    const result = mergeWorkouts(tr, icu);
    expect(result).toHaveLength(1);
    expect(result[0].source).toBe('trainerroad');
  });

  it('should handle empty TrainerRoad list', () => {
    const icu = [createWorkout({ id: 'icu-1' }), createWorkout({ id: 'icu-2', name: 'Another' })];
    const result = mergeWorkouts([], icu);
    expect(result).toHaveLength(2);
  });

  it('should handle empty Intervals.icu list', () => {
    const tr = [createWorkout({ id: 'tr-1', source: 'trainerroad' })];
    const result = mergeWorkouts(tr, []);
    expect(result).toHaveLength(1);
  });

  it('should handle both lists empty', () => {
    const result = mergeWorkouts([], []);
    expect(result).toHaveLength(0);
  });

  it('should deduplicate by external_id match', () => {
    const tr = [createWorkout({ id: 'tr-1', name: 'Workout A', source: 'trainerroad' })];
    const icu = [createWorkout({ id: 'icu-1', external_id: 'tr-1', name: 'Workout B', source: 'intervals.icu' })];
    const result = mergeWorkouts(tr, icu);
    expect(result).toHaveLength(1);
    expect(result[0].source).toBe('trainerroad');
  });

  it('should not deduplicate workouts on different days', () => {
    const tr = [createWorkout({ id: 'tr-1', name: 'Same Name', scheduled_for: '2024-12-15T08:00:00', source: 'trainerroad' })];
    const icu = [createWorkout({ id: 'icu-1', name: 'Same Name', scheduled_for: '2024-12-16T08:00:00', source: 'intervals.icu' })];
    const result = mergeWorkouts(tr, icu);
    expect(result).toHaveLength(2);
  });
});

describe('mergePlannedWorkoutSources', () => {
  const workout = (overrides: Partial<PlannedWorkout>): PlannedWorkout => ({
    id: 'x',
    name: 'Workout',
    scheduled_for: '2026-12-16T00:00:00-07:00',
    source: 'trainerroad',
    ...overrides,
  });
  const trRun = workout({ id: 'tr-run', name: 'Run Intervals', description: '5x3min RPE8', sport: 'Running', expected_duration: '0:50:00' });
  const icuRun = workout({
    id: '123',
    name: '5x3min @ 5k pace',
    scheduled_for: '2026-12-16T08:00:00-07:00',
    sport: 'Running',
    expected_duration: '0:50:00',
    expected_tss: 65,
    source: 'intervals.icu',
  });

  it("folds an Intervals.icu copy into its TrainerRoad run, whatever the copy is named, keeping the copy's description", () => {
    const copy = { ...icuRun, description: 'Warmup 10m 60%' };
    expect(mergePlannedWorkoutSources([[trRun], [copy]])).toEqual([
      { ...trRun, also_planned_in: [{ source: 'intervals.icu', id: '123', name: '5x3min @ 5k pace', description: 'Warmup 10m 60%' }] },
    ]);
  });

  it('keeps a ride and a run apart, even with the same load, duration or name', () => {
    const ride = workout({ id: 'icu-ride', name: 'Intervals', sport: 'Cycling', expected_duration: '0:50:00', expected_tss: 65, source: 'intervals.icu' });
    const run = { ...trRun, name: 'Intervals', expected_tss: 65 };
    expect(mergePlannedWorkoutSources([[run], [ride]]).map((w) => w.id)).toEqual(['tr-run', 'icu-ride']);
  });

  it('keeps two rides with a similar load but different durations', () => {
    const tr = workout({ id: 'tr-ride', name: 'Mason', sport: 'Cycling', expected_duration: '1:15:00', expected_tss: 98 });
    const icu = workout({ id: 'icu-ride', name: 'Endurance', sport: 'Cycling', expected_duration: '2:00:00', expected_tss: 100, source: 'intervals.icu' });
    expect(mergePlannedWorkoutSources([[tr], [icu]])).toHaveLength(2);
  });

  it('pairs each workout once, by name before duration', () => {
    const brick = workout({ id: 'tr-brick', name: 'Brick Run', sport: 'Running', expected_duration: '0:50:00' });
    const icuIntervals = { ...icuRun, name: 'Run Intervals 50min' };
    const merged = mergePlannedWorkoutSources([[brick, trRun], [icuIntervals]]);
    expect(merged.map((w) => [w.id, w.also_planned_in?.[0].id])).toEqual([
      ['tr-brick', undefined],
      ['tr-run', '123'],
    ]);
  });

  it('matches an Intervals.icu copy linked to a TrainerRoad run, whatever its name', () => {
    const linked = workout({ id: '456', name: 'Something else', external_id: 'tr-run', sport: 'Running', source: 'intervals.icu' });
    const merged = mergePlannedWorkoutSources([[trRun], [linked]]);
    expect(merged).toHaveLength(1);
    expect(merged[0].also_planned_in?.map((c) => c.id)).toEqual(['456']);
  });

  it("keeps a mirror's TrainerRoad UID on the folded copy", () => {
    const mirror = { ...icuRun, external_id: 'tr-run', trainerroad_uid: 'tr-run' };
    const [merged] = mergePlannedWorkoutSources([[trRun], [mirror]]);
    expect(merged.also_planned_in?.[0]).toMatchObject({ id: '123', trainerroad_uid: 'tr-run' });
  });

  it("doesn't treat a name with no letters or digits as a match", () => {
    const unnamed = workout({ id: '789', name: '🏃', sport: 'Running', source: 'intervals.icu' });
    expect(mergePlannedWorkoutSources([[trRun], [unnamed]])).toHaveLength(2);
  });
});

describe('mirroredTrainerRoadUid', () => {
  const mirror = { category: 'WORKOUT', type: 'Run', tags: ['domestique'], external_id: 'tr-1' };

  it("gives a mirrored run's TrainerRoad UID", () => {
    expect(mirroredTrainerRoadUid(mirror)).toBe('tr-1');
  });

  it.each([
    ['a run another app created', { tags: [] }],
    ['a run Domestique created on its own', { external_id: undefined }],
    ['a ride', { type: 'Ride' }],
    ['a note', { category: 'NOTE' }],
  ])('gives nothing for %s', (_label, overrides) => {
    expect(mirroredTrainerRoadUid({ ...mirror, ...overrides })).toBeUndefined();
  });
});
