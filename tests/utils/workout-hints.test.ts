import { describe, it, expect } from 'vitest';
import { todaysSyncHint, trainerroadSyncHint } from '../../src/utils/hints/workout-hints.js';
import { mergePlannedWorkoutSources } from '../../src/utils/workout-utils.js';
import type { PlannedWorkout } from '../../src/types/index.js';

const run = (overrides: Partial<PlannedWorkout>): PlannedWorkout => ({
  id: 'tr-1',
  name: 'Run Intervals',
  scheduled_for: '2026-12-16T00:00:00-07:00',
  sport: 'Running',
  source: 'trainerroad',
  ...overrides,
});

const hintFor = (...sources: PlannedWorkout[][]) =>
  trainerroadSyncHint({ workouts: mergePlannedWorkoutSources(sources) } as never);

describe('trainerroadSyncHint', () => {
  it('offers to sync a TrainerRoad run that is nowhere else', () => {
    expect(hintFor([], [run({})], [])).toContain('Found 1 TrainerRoad running workout(s)');
  });

  it('stays quiet for a run already in Intervals.icu or Stride', () => {
    expect(hintFor([], [run({})], [run({ id: '9', external_id: 'tr-1', source: 'intervals.icu' })])).toBeUndefined();
    expect(hintFor([run({ id: 'act_1', source: 'stride' })], [run({})], [])).toBeUndefined();
  });

  it("stays quiet when Intervals.icu's calendar failed to load", () => {
    // Every TrainerRoad run would look unsynced, and syncing them would duplicate the copies.
    const data = { workouts: [run({})], unavailable_sources: ['intervals.icu'] };
    expect(trainerroadSyncHint(data as never)).toBeUndefined();
  });
});

describe('todaysSyncHint', () => {
  it('stays quiet when a planned-workout calendar failed', () => {
    const workouts = { planned: [run({})], completed: [] };
    expect(todaysSyncHint({ workouts } as never)).toContain('Found 1');
    expect(todaysSyncHint({ workouts, data_status: { planned_workouts: 'fetch_failed' } } as never)).toBeUndefined();
  });
});
