import { describe, it, expect, vi } from 'vitest';
import { syncWhoopEvent, type WhoopSyncEvent } from '../../src/webhooks/whoop-intervals-sync.js';
import { IntervalsApiError } from '../../src/errors/index.js';
import type { StrainActivity, NormalizedWorkout } from '../../src/types/index.js';

const TZ = 'America/Denver';
// 2026-07-09 15:00 UTC = 09:00 in Denver.
const NOW = Date.parse('2026-07-09T15:00:00Z');
const FIELDS = ['WhoopStrain', 'WhoopSleepPerformance', 'WhoopRecovery', 'WhoopWorkoutStrain'];

function cycle(id: number, start: string, end: string | undefined, strain: number, scoreState = 'SCORED') {
  return { id, start, end, score_state: scoreState, score: { strain } };
}

/** Sleep that ended 2026-07-09 06:30 in Denver (12:30 UTC). */
function sleep(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sleep-uuid',
    cycle_id: 77,
    end: '2026-07-09T12:30:00.000Z',
    timezone_offset: '-06:00',
    nap: false,
    score_state: 'SCORED',
    score: { sleep_performance_percentage: 91 },
    ...overrides,
  };
}

function whoopWorkout(overrides: Partial<StrainActivity> = {}): StrainActivity {
  return {
    id: 'w1',
    activity_type: 'Cycling',
    start_time: '2026-07-08T08:00:00-06:00',
    end_time: '2026-07-08T09:00:00-06:00',
    duration: '1:00:00',
    strain_score: 12.4,
    ...overrides,
  } as StrainActivity;
}

function icuActivity(overrides: Partial<NormalizedWorkout> = {}): NormalizedWorkout {
  return {
    id: 'i100',
    start_time: '2026-07-08T08:01:00-06:00',
    activity_type: 'Cycling',
    source: 'intervals.icu',
    ...overrides,
  } as NormalizedWorkout;
}

function setup({ fields = FIELDS }: { fields?: string[] } = {}) {
  const whoop = {
    getWorkoutById: vi.fn().mockResolvedValue({ status: 'scored', workout: whoopWorkout(), strain: 12.4371 }),
    getSleepById: vi.fn().mockResolvedValue(sleep()),
    getRecoveryForCycle: vi.fn().mockResolvedValue({ score_state: 'SCORED', score: { recovery_score: 64 } }),
    getRawCycles: vi.fn().mockResolvedValue([
      // A cycle runs from falling asleep to falling asleep. Whoop lists the
      // newest first; the current one has no end.
      cycle(3, '2026-07-09T04:30:00.000Z', undefined, 4.2), // since 07-08 22:30 Denver
      cycle(2, '2026-07-08T04:00:00.000Z', '2026-07-09T04:30:00.000Z', 15.61), // from 07-07 22:00 Denver
      cycle(1, '2026-07-07T04:00:00.000Z', '2026-07-08T04:00:00.000Z', 9.8), // from 07-06 22:00 Denver
    ]),
  };
  const intervals = {
    getAthleteTimezoneStrict: vi.fn().mockResolvedValue(TZ),
    getActivities: vi.fn().mockResolvedValue([icuActivity()]),
    hasCustomField: vi.fn(async (_kind: string, code: string) => fields.includes(code)),
    updateWellness: vi.fn().mockResolvedValue({}),
    updateActivity: vi.fn().mockResolvedValue(undefined),
  };
  const target = { whoop: whoop as any, intervals: intervals as any };
  const run = (type: string, id = 'res-uuid', overrides: Partial<WhoopSyncEvent> = {}) =>
    syncWhoopEvent({ principalKey: 'owner', type, id, firstSeenAt: NOW, ...overrides }, target, NOW);
  return { whoop, intervals, run };
}

describe('syncWhoopEvent', () => {
  describe('workout.updated', () => {
    it("writes the day's strain and the raw workout strain on the matching activity", async () => {
      const t = setup();
      expect(await t.run('workout.updated', 'w1')).toBe('done');

      expect(t.whoop.getWorkoutById).toHaveBeenCalledWith('w1');
      expect(t.whoop.getRawCycles).toHaveBeenCalledWith('2026-07-07', '2026-07-09');
      expect(t.intervals.updateWellness.mock.calls).toEqual([['2026-07-08', { WhoopStrain: 15.61 }]]);
      expect(t.intervals.getActivities).toHaveBeenCalledWith('2026-07-07', '2026-07-09', undefined, { skipExpensiveCalls: true });
      expect(t.intervals.updateActivity.mock.calls).toEqual([['i100', { WhoopWorkoutStrain: 12.4371 }]]);
    });

    it.each([['not_found'], ['unscored']])('drops a %s workout without writing', async (status) => {
      const t = setup();
      t.whoop.getWorkoutById.mockResolvedValue({ status });
      expect(await t.run('workout.updated', 'w1')).toBe('drop');
      expect(t.intervals.updateWellness).not.toHaveBeenCalled();
      expect(t.intervals.updateActivity).not.toHaveBeenCalled();
    });

    it('retries a recent workout with no matching activity yet', async () => {
      const t = setup();
      t.intervals.getActivities.mockResolvedValue([icuActivity({ activity_type: 'Running' })]);
      expect(await t.run('workout.updated', 'w1')).toBe('retry');
      expect(t.intervals.updateActivity).not.toHaveBeenCalled();
    });

    it('drops an old workout with no matching activity', async () => {
      const t = setup();
      t.whoop.getWorkoutById.mockResolvedValue({
        status: 'scored',
        workout: whoopWorkout({ start_time: '2026-07-01T08:00:00-06:00', end_time: '2026-07-01T09:00:00-06:00' }),
        strain: 8,
      });
      t.intervals.getActivities.mockResolvedValue([]);
      expect(await t.run('workout.updated', 'w1')).toBe('drop');
    });
  });

  describe('sleep.updated', () => {
    it("writes yesterday's and today's strain and the sleep performance on its local end date", async () => {
      const t = setup();
      expect(await t.run('sleep.updated', 'sleep-uuid')).toBe('done');

      expect(t.whoop.getRawCycles).toHaveBeenCalledOnce();
      expect(t.whoop.getRawCycles).toHaveBeenCalledWith('2026-07-07', '2026-07-10');
      expect(t.intervals.updateWellness.mock.calls).toEqual([
        ['2026-07-08', { WhoopStrain: 15.61 }],
        ['2026-07-09', { WhoopStrain: 4.2 }],
        ['2026-07-09', { WhoopSleepPerformance: 91 }],
      ]);
    });

    it('skips a nap and a sleep with no performance score', async () => {
      for (const s of [sleep({ nap: true }), sleep({ score: {} })]) {
        const t = setup();
        t.whoop.getSleepById.mockResolvedValue(s);
        expect(await t.run('sleep.updated', 'sleep-uuid')).toBe('done');
        expect(t.intervals.updateWellness.mock.calls.map(([, v]) => Object.keys(v)[0])).toEqual(['WhoopStrain', 'WhoopStrain']);
      }
    });

    it('uses the offset in force when the sleep ended', async () => {
      const t = setup();
      // 05:30 UTC on the 10th is still the 9th at -06:00.
      t.whoop.getSleepById.mockResolvedValue(sleep({ end: '2026-07-10T05:30:00.000Z' }));
      await t.run('sleep.updated', 'sleep-uuid');
      expect(t.intervals.updateWellness).toHaveBeenCalledWith('2026-07-09', { WhoopSleepPerformance: 91 });
    });

    it('skips the write when the offset cannot be read', async () => {
      const t = setup();
      t.whoop.getSleepById.mockResolvedValue(sleep({ timezone_offset: 'Mountain' }));
      expect(await t.run('sleep.updated', 'sleep-uuid')).toBe('done');
      expect(t.intervals.updateWellness).not.toHaveBeenCalledWith(expect.anything(), { WhoopSleepPerformance: 91 });
    });
  });

  describe('recovery.updated', () => {
    it("writes today's strain and the recovery of the sleep's cycle", async () => {
      const t = setup();
      expect(await t.run('recovery.updated', 'sleep-uuid')).toBe('done');

      expect(t.whoop.getSleepById).toHaveBeenCalledWith('sleep-uuid');
      expect(t.whoop.getRecoveryForCycle).toHaveBeenCalledWith(77);
      expect(t.intervals.updateWellness.mock.calls).toEqual([
        ['2026-07-09', { WhoopStrain: 4.2 }],
        ['2026-07-09', { WhoopRecovery: 64 }],
      ]);
    });

    it('skips the recovery when it is not scored', async () => {
      const t = setup();
      t.whoop.getRecoveryForCycle.mockResolvedValue(null);
      await t.run('recovery.updated', 'sleep-uuid');
      expect(t.intervals.updateWellness.mock.calls).toEqual([['2026-07-09', { WhoopStrain: 4.2 }]]);
    });
  });

  it.each([['workout.deleted'], ['sleep.deleted'], ['recovery.deleted']])("refreshes today's strain on %s", async (type) => {
    const t = setup();
    expect(await t.run(type)).toBe('done');
    expect(t.intervals.updateWellness.mock.calls).toEqual([['2026-07-09', { WhoopStrain: 4.2 }]]);
  });

  it('dates cycles by the day they cover when the athlete falls asleep after midnight', async () => {
    const t = setup();
    // Bedtime is 00:20 in Denver every night, so each cycle ends on the next day's date.
    t.whoop.getRawCycles.mockResolvedValue([
      cycle(3, '2026-07-09T06:20:00.000Z', undefined, 1.5),
      cycle(2, '2026-07-08T06:20:00.000Z', '2026-07-09T06:20:00.000Z', 16),
      cycle(1, '2026-07-07T06:20:00.000Z', '2026-07-08T06:20:00.000Z', 8),
    ]);
    await t.run('sleep.updated', 'sleep-uuid');
    const strain = t.intervals.updateWellness.mock.calls.filter(([, body]) => 'WhoopStrain' in body);
    expect(strain).toEqual([
      ['2026-07-08', { WhoopStrain: 16 }],
      ['2026-07-09', { WhoopStrain: 1.5 }],
    ]);
  });

  it("doesn't give the new day the strain of a cycle still open after midnight", async () => {
    const t = setup();
    // 00:30 on the 10th in Denver, still awake: the open cycle is the 9th's.
    await t.run('recovery.deleted', 'x', { firstSeenAt: Date.parse('2026-07-10T06:30:00Z') });
    expect(t.intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('takes "today" from when the event was first queued, not from the retry', async () => {
    const t = setup();
    // First seen at 23:30 on the 9th in Denver; the attempt runs after midnight.
    const firstSeenAt = Date.parse('2026-07-10T05:30:00Z');
    await syncWhoopEvent(
      { principalKey: 'owner', type: 'recovery.deleted', id: 'x', firstSeenAt },
      { whoop: t.whoop as any, intervals: t.intervals as any },
      Date.parse('2026-07-10T07:00:00Z')
    );
    expect(t.intervals.updateWellness.mock.calls).toEqual([['2026-07-09', { WhoopStrain: 4.2 }]]);
  });

  it('leaves a date with no scored cycle as it is', async () => {
    const t = setup();
    t.whoop.getRawCycles.mockResolvedValue([cycle(3, '2026-07-09T04:30:00.000Z', undefined, 4.2, 'PENDING_SCORE')]);
    await t.run('workout.deleted');
    expect(t.intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('skips a field the athlete has not created, without calling Intervals.icu', async () => {
    const t = setup({ fields: ['WhoopStrain'] });
    expect(await t.run('workout.updated', 'w1')).toBe('done');
    expect(await t.run('recovery.updated', 'sleep-uuid')).toBe('done');

    expect(t.intervals.updateActivity).not.toHaveBeenCalled();
    expect(t.intervals.updateWellness.mock.calls.map(([, v]) => Object.keys(v)[0])).toEqual(['WhoopStrain', 'WhoopStrain']);
  });

  it('tolerates a 422 on a write and goes on with the others', async () => {
    const t = setup();
    t.intervals.updateWellness.mockRejectedValueOnce(
      new IntervalsApiError('Unprocessable', 'validation', false, { operation: 'update wellness' }, 422)
    );
    expect(await t.run('recovery.updated', 'sleep-uuid')).toBe('done');
    expect(t.intervals.updateWellness).toHaveBeenCalledWith('2026-07-09', { WhoopRecovery: 64 });
  });

  it('throws on any other failure, so the queue retries', async () => {
    const t = setup();
    t.intervals.updateWellness.mockRejectedValue(
      new IntervalsApiError('Server error', 'server_error', true, { operation: 'update wellness' }, 500)
    );
    await expect(t.run('sleep.updated', 'sleep-uuid')).rejects.toThrow('Server error');

    const u = setup();
    u.intervals.getAthleteTimezoneStrict.mockRejectedValue(new Error('profile down'));
    await expect(u.run('sleep.updated', 'sleep-uuid')).rejects.toThrow('profile down');
    expect(u.intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('never writes anything to an activity but WhoopWorkoutStrain', async () => {
    const t = setup();
    for (const type of ['workout.updated', 'workout.deleted', 'sleep.updated', 'recovery.updated']) {
      await t.run(type, 'w1');
    }
    for (const [, updates] of t.intervals.updateActivity.mock.calls) {
      expect(Object.keys(updates)).toEqual(['WhoopWorkoutStrain']);
    }
  });
});
