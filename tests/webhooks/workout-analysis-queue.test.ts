import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import {
  WorkoutAnalysisQueue,
  PENDING_KEY,
  activityMember,
  firedKey,
  metaKey,
} from '../../src/webhooks/workout-analysis-queue.js';
import { WorkoutAnalysisApiError } from '../../src/clients/workout-analysis-routine.js';
import { analysisRunKey, lastAnalysisRun } from '../../src/webhooks/analysis-last-run.js';
import { IntervalsApiError } from '../../src/errors/index.js';
import type { StrainActivity, NormalizedWorkout } from '../../src/types/index.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// 2026-07-09 15:00 UTC, an hour after the workout started.
const START = Date.parse('2026-07-09T14:00:00Z');

function whoopWorkout(overrides: Partial<StrainActivity> = {}): StrainActivity {
  return {
    id: 'w1',
    activity_type: 'Cycling',
    start_time: '2026-07-09T08:00:00-06:00',
    end_time: '2026-07-09T09:00:00-06:00',
    duration: '1:00:00',
    strain_score: 12.4,
    calories: '600 kcal',
    ...overrides,
  } as StrainActivity;
}

function icuActivity(overrides: Partial<NormalizedWorkout> = {}): NormalizedWorkout {
  return {
    id: 'i100',
    start_time: '2026-07-09T08:01:00-06:00',
    activity_type: 'Cycling',
    source: 'intervals.icu',
    ...overrides,
  } as NormalizedWorkout;
}

function setup() {
  let now = START + HOUR;
  const whoop = {
    getWorkoutById: vi.fn().mockResolvedValue({ status: 'scored', workout: whoopWorkout() }),
    getWorkouts: vi.fn().mockResolvedValue([whoopWorkout()]),
  };
  const intervals = {
    getActivities: vi.fn().mockResolvedValue([icuActivity()]),
    getOwnActivitySummary: vi.fn().mockResolvedValue(icuActivity()),
    // Spies only: the queue must never write to Intervals.icu.
    updateActivity: vi.fn(),
    updateWellness: vi.fn(),
  };
  const routine = { fire: vi.fn().mockResolvedValue(undefined) };
  // Only the owner has a routine here.
  const resolveTarget = vi.fn(async (principalKey: string) =>
    principalKey === 'owner' ? { whoop: whoop as any, intervals: intervals as any, routine: routine as any } : null
  );
  const queue = new WorkoutAnalysisQueue({ resolveTarget, whoopWorkouts: true, now: () => now });
  return {
    queue,
    resolveTarget,
    whoop,
    intervals,
    routine,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

/** Advance past the pending entry's due time and sweep. */
async function sweepWhenDue(t: ReturnType<typeof setup>, id = 'w1') {
  const due = await redis.zScore(PENDING_KEY, id);
  if (due !== null && due > t.now()) t.advance(due - t.now());
  await t.queue.sweep();
}

describe('WorkoutAnalysisQueue', () => {
  beforeEach(() => {
    redis.strings.clear();
    redis.ttls.clear();
    redis.zsets.clear();
  });

  it('matches the Whoop workout to an Intervals.icu activity and fires once', async () => {
    const t = setup();
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.intervals.getActivities).toHaveBeenCalledWith('2026-07-08', '2026-07-10', undefined, {
      skipExpensiveCalls: true,
    });
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
    expect(await redis.get(firedKey('i100'))).toBe('w1');
    expect(redis.ttls.get(firedKey('i100'))).toBe(30 * 24 * 60 * 60);
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
    expect(await redis.get(metaKey('w1'))).toBeNull();
  });

  it('drops a Whoop workout when the target has no Whoop client, as in sign-in mode', async () => {
    const t = setup();
    t.resolveTarget.mockResolvedValue({ whoop: null, intervals: t.intervals as any, routine: t.routine as any });
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.whoop.getWorkoutById).not.toHaveBeenCalled();
    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  // Kona owns activity descriptions; Domestique must not write them.
  it('makes no Intervals.icu writes', async () => {
    const t = setup();
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.routine.fire).toHaveBeenCalledOnce();
    expect(t.intervals.updateActivity).not.toHaveBeenCalled();
    expect(t.intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('does not fire again when Whoop sends another update for the same workout', async () => {
    const t = setup();
    await t.queue.enqueue('w1');
    await t.queue.sweep();
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.routine.fire).toHaveBeenCalledTimes(1);
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('makes a pending workout due now when Whoop updates it again, keeping its first-seen time', async () => {
    const t = setup();
    t.intervals.getActivities.mockResolvedValue([]);
    await t.queue.enqueue('w1');
    await t.queue.sweep();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBe(t.now() + MINUTE);

    await t.queue.enqueue('w1');
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBe(t.now());
    expect(JSON.parse((await redis.get(metaKey('w1')))!)).toMatchObject({ firstSeenAt: t.now(), attempts: 1 });
  });

  it('drops a Whoop workout in sign-in mode, even for an athlete with Whoop', async () => {
    const t = setup();
    const queue = new WorkoutAnalysisQueue({ resolveTarget: t.resolveTarget, whoopWorkouts: false, now: t.now });
    await queue.enqueue('w1');
    await queue.sweep();

    expect(t.whoop.getWorkoutById).not.toHaveBeenCalled();
    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('retries with backoff until Intervals.icu has the activity', async () => {
    const t = setup();
    t.intervals.getActivities.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await t.queue.enqueue('w1');

    await t.queue.sweep();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBe(t.now() + 1 * MINUTE);
    // Not due yet: nothing happens.
    await t.queue.sweep();
    expect(t.intervals.getActivities).toHaveBeenCalledTimes(1);

    await sweepWhenDue(t);
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBe(t.now() + 2 * MINUTE);
    expect(JSON.parse((await redis.get(metaKey('w1')))!)).toMatchObject({ attempts: 2 });

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('retries an unscored workout', async () => {
    const t = setup();
    t.whoop.getWorkoutById.mockResolvedValueOnce({ status: 'unscored' });
    await t.queue.enqueue('w1');
    await t.queue.sweep();
    expect(t.routine.fire).not.toHaveBeenCalled();

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledOnce();
  });

  it('retries when an upstream call throws', async () => {
    const t = setup();
    t.intervals.getActivities.mockRejectedValueOnce(new Error('boom'));
    await t.queue.enqueue('w1');
    await t.queue.sweep();
    expect(await redis.zScore(PENDING_KEY, 'w1')).not.toBeNull();

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledOnce();
  });

  it('gives up six hours after the first webhook', async () => {
    const t = setup();
    t.intervals.getActivities.mockResolvedValue([]);
    await t.queue.enqueue('w1');
    for (let i = 0; i < 30 && (await redis.zScore(PENDING_KEY, 'w1')) !== null; i++) {
      await sweepWhenDue(t);
    }
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
    expect(await redis.get(metaKey('w1'))).toBeNull();
    expect(t.now() - (START + HOUR)).toBeGreaterThanOrEqual(6 * HOUR);
    expect(t.routine.fire).not.toHaveBeenCalled();
  });

  it.each([
    ['a deleted or foreign workout', { status: 'not_found' }],
    ['a workout older than two days', { status: 'scored', workout: whoopWorkout({ start_time: '2026-07-07T08:00:00-06:00' }) }],
    ['a sport other than swim, bike, or run', { status: 'scored', workout: whoopWorkout({ activity_type: 'Strength' }) }],
  ])('drops %s without firing', async (_label, lookup) => {
    const t = setup();
    t.whoop.getWorkoutById.mockResolvedValue(lookup);
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('drops the workout when another workout already fired for the activity', async () => {
    const t = setup();
    await redis.set(firedKey('i100'), 'w0');
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('releases the fired key and retries when the fire fails transiently', async () => {
    const t = setup();
    t.routine.fire.mockRejectedValueOnce(
      new WorkoutAnalysisApiError('HTTP 503', 'service_unavailable', true, { operation: 'fire' }, 503)
    );
    await t.queue.enqueue('w1');
    await t.queue.sweep();
    expect(await redis.get(firedKey('i100'))).toBeNull();
    expect(await redis.zScore(PENDING_KEY, 'w1')).not.toBeNull();

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledTimes(2);
    expect(await redis.get(firedKey('i100'))).toBe('w1');
  });

  it.each([401, 403, 404])('releases the fired key and drops the workout on a %i', async (status) => {
    const t = setup();
    t.routine.fire.mockRejectedValue(
      new WorkoutAnalysisApiError(`HTTP ${status}`, 'authentication', false, { operation: 'fire' }, status)
    );
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(await redis.get(firedKey('i100'))).toBeNull();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('skips an entry another sweep has already claimed', async () => {
    const t = setup();
    await t.queue.enqueue('w1');
    // Another machine claimed it: its score now sits at a lease in the future.
    await redis.zAdd(PENDING_KEY, { score: t.now() + 10 * MINUTE, value: 'w1' });
    await t.queue.sweep();
    expect(t.whoop.getWorkoutById).not.toHaveBeenCalled();
  });

  it('shares one sweep between concurrent callers', async () => {
    const t = setup();
    await t.queue.enqueue('w1');
    await Promise.all([t.queue.sweep(), t.queue.sweep()]);
    expect(t.whoop.getWorkoutById).toHaveBeenCalledTimes(1);
  });

  describe('latest run', () => {
    it("records a started run under the owner's unscoped key", async () => {
      const t = setup();
      await t.queue.enqueue('w1');
      await t.queue.sweep();

      expect(await lastAnalysisRun(undefined)).toEqual({
        activityId: 'i100',
        at: new Date(t.now()).toISOString(),
        outcome: 'started',
      });
      expect(redis.ttls.get(analysisRunKey())).toBe(90 * 24 * 60 * 60);
    });

    it("records another athlete's run under their own key", async () => {
      const t = setup();
      t.resolveTarget.mockImplementation(async () => ({ intervals: t.intervals as any, routine: t.routine as any }));
      await t.queue.enqueueActivity('user-2', 'i100');
      await t.queue.sweep();

      expect(await lastAnalysisRun('user-2')).toMatchObject({ activityId: 'i100', outcome: 'started' });
      expect(await lastAnalysisRun(undefined)).toBeNull();
    });

    it('records a rejection with its status', async () => {
      const t = setup();
      t.routine.fire.mockRejectedValue(
        new WorkoutAnalysisApiError('HTTP 401', 'authentication', false, { operation: 'fire' }, 401)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(await lastAnalysisRun(undefined)).toMatchObject({ activityId: 'i100', outcome: 'rejected', status: 401 });
    });

    it('records a failure that will be retried, with when the retries end', async () => {
      const t = setup();
      const queuedAt = t.now();
      t.routine.fire.mockRejectedValue(
        new WorkoutAnalysisApiError('HTTP 503', 'service_unavailable', true, { operation: 'fire' }, 503)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(await lastAnalysisRun(undefined)).toEqual({
        activityId: 'i100',
        at: new Date(queuedAt).toISOString(),
        outcome: 'failed',
        status: 503,
        retryUntil: new Date(queuedAt + 6 * HOUR).toISOString(),
      });
      // Still queued.
      expect(await redis.zScore(PENDING_KEY, activityMember('owner', 'i100'))).toBe(t.now() + MINUTE);
    });

    it('records a timeout without a status', async () => {
      const t = setup();
      t.routine.fire.mockRejectedValue(new Error('timeout'));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      const run = await lastAnalysisRun(undefined);
      expect(run).toMatchObject({ outcome: 'failed' });
      expect(run?.status).toBeUndefined();
    });

    it('replaces a failure with the start once a retry succeeds', async () => {
      const t = setup();
      const member = activityMember('owner', 'i100');
      t.routine.fire.mockRejectedValueOnce(new Error('timeout'));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      await sweepWhenDue(t, member);

      expect(await lastAnalysisRun(undefined)).toMatchObject({ outcome: 'started', activityId: 'i100' });
    });

    it('records a 400 as a rejection and stops', async () => {
      const t = setup();
      t.routine.fire.mockRejectedValue(
        new WorkoutAnalysisApiError('HTTP 400', 'validation', false, { operation: 'fire' }, 400)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(await lastAnalysisRun(undefined)).toMatchObject({ outcome: 'rejected', status: 400 });
      expect(await redis.zScore(PENDING_KEY, activityMember('owner', 'i100'))).toBeNull();
    });
  });

  describe('Intervals.icu activities', () => {
    const member = activityMember('owner', 'i100');

    it('fires once for a new ride', async () => {
      const t = setup();
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.resolveTarget).toHaveBeenCalledWith('owner');
      expect(t.intervals.getOwnActivitySummary).toHaveBeenCalledWith('i100');
      expect(t.whoop.getWorkoutById).not.toHaveBeenCalled();
      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      expect(await redis.get(firedKey('i100'))).toBe(member);
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
      expect(await redis.get(metaKey(member))).toBeNull();
    });

    it('fires once when Whoop and Intervals.icu both queue the same activity', async () => {
      const t = setup();
      await t.queue.enqueue('w1');
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    it('drops the activity of an athlete with no analysis routine', async () => {
      const t = setup();
      await t.queue.enqueueActivity('user-2', 'i200');
      await t.queue.sweep();

      expect(t.resolveTarget).toHaveBeenCalledWith('user-2');
      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, activityMember('user-2', 'i200'))).toBeNull();
    });

    it('drops an activity other than a swim, ride, or run', async () => {
      const t = setup();
      t.intervals.getOwnActivitySummary.mockResolvedValue(icuActivity({ activity_type: 'Strength' as any }));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    it('drops an activity that started more than two days ago', async () => {
      const t = setup();
      t.intervals.getOwnActivitySummary.mockResolvedValue(icuActivity({ start_time: '2026-07-06T08:00:00-06:00' }));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    it.each([401, 403, 404])('drops an activity Intervals.icu answers %i for', async (status) => {
      const t = setup();
      t.intervals.getOwnActivitySummary.mockRejectedValue(
        new IntervalsApiError(`HTTP ${status}`, 'not_found', false, { operation: 'fetch activity' }, status)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    it('drops an activity imported from Strava, whose data the API withholds', async () => {
      const t = setup();
      t.intervals.getOwnActivitySummary.mockResolvedValue(icuActivity({ source: 'strava', unavailable: true }));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    it("drops an activity that isn't the webhook athlete's own", async () => {
      const t = setup();
      t.intervals.getOwnActivitySummary.mockResolvedValue(null);
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    describe('waiting for Whoop', () => {
      it('waits until Whoop has scored the workout', async () => {
        const t = setup();
        t.whoop.getWorkouts.mockResolvedValueOnce([]);
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.whoop.getWorkouts).toHaveBeenCalledWith('2026-07-08', '2026-07-10');
        expect(t.routine.fire).not.toHaveBeenCalled();
        expect(await redis.zScore(PENDING_KEY, member)).toBe(t.now() + MINUTE);

        await sweepWhenDue(t, member);
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      });

      it('keeps waiting when the only Whoop workout is another sport', async () => {
        const t = setup();
        t.whoop.getWorkouts.mockResolvedValue([whoopWorkout({ activity_type: 'Running' })]);
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.routine.fire).not.toHaveBeenCalled();
      });

      it('starts the analysis anyway an hour after the upload', async () => {
        const t = setup();
        t.whoop.getWorkouts.mockResolvedValue([]);
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();
        t.advance(HOUR);
        await sweepWhenDue(t, member);

        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      });

      it("doesn't wait when Whoop can't be read", async () => {
        const t = setup();
        t.whoop.getWorkouts.mockRejectedValue(new Error('Whoop is down'));
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      });

      it("doesn't wait for an athlete without Whoop", async () => {
        const t = setup();
        t.resolveTarget.mockResolvedValue({ whoop: null, intervals: t.intervals as any, routine: t.routine as any });
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.whoop.getWorkouts).not.toHaveBeenCalled();
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      });

      it("nudges only that athlete's waiting activities when Whoop scores a workout", async () => {
        const t = setup();
        t.whoop.getWorkouts.mockResolvedValueOnce([]);
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();
        const other = activityMember('user-2', 'i200');
        await redis.zAdd(PENDING_KEY, { score: t.now() + 30 * MINUTE, value: other });

        await t.queue.nudgeAthlete('owner');
        expect(await redis.zScore(PENDING_KEY, member)).toBe(t.now());
        expect(await redis.zScore(PENDING_KEY, other)).toBe(t.now() + 30 * MINUTE);

        await t.queue.sweep();
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
      });
    });

    it('retries with backoff when the lookup fails otherwise', async () => {
      const t = setup();
      t.intervals.getOwnActivitySummary.mockRejectedValueOnce(new Error('socket hang up'));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, member)).toBe(t.now() + MINUTE);

      await sweepWhenDue(t, member);
      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
    });
  });
});
