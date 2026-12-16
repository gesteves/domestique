import { describe, it, expect } from 'vitest';
import { trainerroadSyncHint } from '../../src/utils/hints/workout-hints.js';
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
});
