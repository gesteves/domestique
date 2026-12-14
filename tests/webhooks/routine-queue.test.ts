import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import {
  RoutineQueue,
  PENDING_KEY,
  activityMember,
  firedKey,
  metaKey,
  planStampedKey,
  whoopMember,
  type QueuedRoutine,
} from '../../src/webhooks/routine-queue.js';
import { RoutineApiError } from '../../src/clients/routine.js';
import { routineRunKey, lastRoutineRuns } from '../../src/webhooks/routine-last-run.js';
import { activityUploadedMessage, whoopRecoveryMessage, whoopSleepMessage } from '../../src/webhooks/routine-messages.js';
import { IntervalsApiError } from '../../src/errors/index.js';
import type { OwnActivitySummary } from '../../src/clients/intervals.js';
import { DEFAULT_ROUTINE_SPORTS } from '../../src/users/routines.js';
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

function icuActivity(overrides: Partial<OwnActivitySummary> = {}): OwnActivitySummary {
  return {
    id: 'i100',
    start_time: '2026-07-09T08:01:00-06:00',
    activity_type: 'Cycling',
    intervalsType: 'Ride',
    source: 'intervals.icu',
    ...overrides,
  } as OwnActivitySummary;
}

/** A queued routine around a fire spy; by default the owner's ride/run/swim routine `r1`. */
function queued(client: { fire: ReturnType<typeof vi.fn> }, overrides: Partial<QueuedRoutine> = {}): QueuedRoutine {
  return {
    id: 'r1',
    name: 'Workout analysis',
    trigger: 'activity_uploaded',
    sports: DEFAULT_ROUTINE_SPORTS,
    waitForWhoop: true,
    quietHours: null,
    client: client as any,
    ...overrides,
  };
}

const DENVER = 'America/Denver';

/** What the routine gets for the default activity, fired at `now`. */
const rideText = (now: number) => activityUploadedMessage(icuActivity(), { now, timezone: DENVER });

/** A routine's latest run. */
const lastRun = async (id: string) => (await lastRoutineRuns([id])).get(id) ?? null;

function mainSleep(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sleep-1',
    cycle_id: 42,
    start: '2026-07-08T22:00:00.000Z',
    end: '2026-07-09T05:30:00.000Z',
    timezone_offset: '-06:00',
    nap: false,
    score_state: 'SCORED',
    ...overrides,
  };
}

function setup() {
  let now = START + HOUR;
  const whoop = {
    getWorkoutById: vi.fn().mockResolvedValue({ status: 'scored', workout: whoopWorkout() }),
    getWorkouts: vi.fn().mockResolvedValue([whoopWorkout()]),
    getSleepById: vi.fn().mockResolvedValue(mainSleep()),
    getRecoveryForCycle: vi.fn().mockResolvedValue({ score_state: 'SCORED', score: { recovery_score: 80 } }),
  };
  const intervals = {
    getActivities: vi.fn().mockResolvedValue([icuActivity()]),
    getOwnActivitySummary: vi.fn().mockResolvedValue(icuActivity()),
    // START + HOUR is 09:00 there.
    getAthleteTimezoneStrict: vi.fn().mockResolvedValue(DENVER),
    getAthleteTimezone: vi.fn().mockResolvedValue(DENVER),
    // Spies only: the queue must never write to Intervals.icu.
    updateActivity: vi.fn(),
    updateWellness: vi.fn(),
  };
  const routine = { fire: vi.fn().mockResolvedValue(undefined) };
  // Only the owner has a routine here.
  const resolveTarget = vi.fn(async (principalKey: string): Promise<any> =>
    principalKey === 'owner' ? { whoop: whoop as any, intervals: intervals as any, routines: [queued(routine)] } : null
  );
  const queue = new RoutineQueue({ resolveTarget, whoopWorkouts: true, now: () => now });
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

describe('RoutineQueue', () => {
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
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
    expect(await redis.get(firedKey('r1', 'i100'))).toBe('done:w1');
    // START + HOUR is 9:00 AM in Denver.
    expect(JSON.parse(t.routine.fire.mock.calls[0][0].split('\n\n')[1])).toMatchObject({
      current_time: '2026-07-09T09:00:00-06:00',
      timezone: DENVER,
    });
    expect(redis.ttls.get(firedKey('r1', 'i100'))).toBe(30 * 24 * 60 * 60);
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
    expect(await redis.get(metaKey('w1'))).toBeNull();
  });

  it('starts a routine again when its fired key was left pending by an attempt that died', async () => {
    const t = setup();
    // Set long before "now", and never marked done.
    await redis.set(firedKey('r1', 'i100'), 'pending:0:w1');
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.routine.fire).toHaveBeenCalledOnce();
    expect(await redis.get(firedKey('r1', 'i100'))).toBe('done:w1');
  });

  it("doesn't start a routine whose fired key is done, recently pending, or in the old bare format", async () => {
    for (const value of ['done:w0', `pending:${START + HOUR - 60_000}:w0`, 'w0']) {
      redis.strings.clear();
      redis.zsets.clear();
      const t = setup();
      await redis.set(firedKey('r1', 'i100'), value);
      await t.queue.enqueue('w1');
      await t.queue.sweep();
      expect(t.routine.fire).not.toHaveBeenCalled();
    }
  });

  it('drops a Whoop workout when the target has no Whoop client, as in sign-in mode', async () => {
    const t = setup();
    t.resolveTarget.mockResolvedValue({ whoop: null, intervals: t.intervals as any, routines: [queued(t.routine)] });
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
    const queue = new RoutineQueue({ resolveTarget: t.resolveTarget, whoopWorkouts: false, now: t.now });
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
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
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
    await redis.set(firedKey('r1', 'i100'), 'w0');
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
  });

  it('releases the fired key and retries when the fire fails transiently', async () => {
    const t = setup();
    t.routine.fire.mockRejectedValueOnce(
      new RoutineApiError('HTTP 503', 'service_unavailable', true, { operation: 'fire' }, 503)
    );
    await t.queue.enqueue('w1');
    await t.queue.sweep();
    expect(await redis.get(firedKey('r1', 'i100'))).toBeNull();
    expect(await redis.zScore(PENDING_KEY, 'w1')).not.toBeNull();

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledTimes(2);
    expect(await redis.get(firedKey('r1', 'i100'))).toBe('done:w1');
  });

  it.each([401, 403, 404])('releases the fired key and drops the workout on a %i', async (status) => {
    const t = setup();
    t.routine.fire.mockRejectedValue(
      new RoutineApiError(`HTTP ${status}`, 'authentication', false, { operation: 'fire' }, status)
    );
    await t.queue.enqueue('w1');
    await t.queue.sweep();

    expect(await redis.get(firedKey('r1', 'i100'))).toBeNull();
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
    it("records a started run under the routine's key", async () => {
      const t = setup();
      await t.queue.enqueue('w1');
      await t.queue.sweep();

      expect(await lastRun('r1')).toEqual({
        activityId: 'i100',
        at: new Date(t.now()).toISOString(),
        outcome: 'started',
      });
      expect(redis.ttls.get(routineRunKey('r1'))).toBe(90 * 24 * 60 * 60);
    });

    it('records nothing for the single-user env routine, which has no page', async () => {
      const t = setup();
      t.resolveTarget.mockResolvedValue({ whoop: t.whoop, intervals: t.intervals, routines: [queued(t.routine, { id: null })] });
      await t.queue.enqueue('w1');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledOnce();
      // The env routine keeps the fired key it always had.
      expect(await redis.get(firedKey(null, 'i100'))).toBe('done:w1');
      expect(await redis.get('workout_analysis:fired:i100')).toBe('done:w1');
      expect([...redis.strings.keys()].filter((k) => k.startsWith('routine:last:'))).toEqual([]);
    });

    it('records a rejection with its status', async () => {
      const t = setup();
      t.routine.fire.mockRejectedValue(
        new RoutineApiError('HTTP 401', 'authentication', false, { operation: 'fire' }, 401)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(await lastRun('r1')).toMatchObject({ activityId: 'i100', outcome: 'rejected', status: 401 });
    });

    it('records a failure that will be retried, with when the retries end', async () => {
      const t = setup();
      const queuedAt = t.now();
      t.routine.fire.mockRejectedValue(
        new RoutineApiError('HTTP 503', 'service_unavailable', true, { operation: 'fire' }, 503)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(await lastRun('r1')).toEqual({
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

      const run = await lastRun('r1');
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

      expect(await lastRun('r1')).toMatchObject({ outcome: 'started', activityId: 'i100' });
    });

    it('records a 400 as a rejection and stops', async () => {
      const t = setup();
      t.routine.fire.mockRejectedValue(
        new RoutineApiError('HTTP 400', 'validation', false, { operation: 'fire' }, 400)
      );
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(await lastRun('r1')).toMatchObject({ outcome: 'rejected', status: 400 });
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
      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
      expect(await redis.get(firedKey('r1', 'i100'))).toBe(`done:${member}`);
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
      expect(await redis.get(metaKey(member))).toBeNull();
    });

    it('fires once when Whoop and Intervals.icu both queue the same activity', async () => {
      const t = setup();
      await t.queue.enqueue('w1');
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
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
      t.intervals.getOwnActivitySummary.mockResolvedValue(icuActivity({ activity_type: 'Strength', intervalsType: 'WeightTraining' }));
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
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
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

        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
      });

      it("doesn't wait when Whoop can't be read", async () => {
        const t = setup();
        t.whoop.getWorkouts.mockRejectedValue(new Error('Whoop is down'));
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
      });

      it("doesn't wait for an athlete without Whoop", async () => {
        const t = setup();
        t.resolveTarget.mockResolvedValue({ whoop: null, intervals: t.intervals as any, routines: [queued(t.routine)] });
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.whoop.getWorkouts).not.toHaveBeenCalled();
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
      });

      it("starts a task that doesn't wait at once, and the one that does once Whoop has scored the workout", async () => {
        const t = setup();
        const quick = { fire: vi.fn().mockResolvedValue(undefined) };
        t.resolveTarget.mockResolvedValue({
          whoop: t.whoop as any,
          intervals: t.intervals as any,
          routines: [queued(t.routine), queued(quick, { id: 'r2', name: 'Quick notes', waitForWhoop: false })],
        });
        t.whoop.getWorkouts.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(quick.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
        expect(t.routine.fire).not.toHaveBeenCalled();
        expect(await lastRun('r2')).toMatchObject({ activityId: 'i100', outcome: 'started' });

        // Still waiting: the quick task doesn't run again.
        await sweepWhenDue(t, member);
        expect(quick.fire).toHaveBeenCalledOnce();
        expect(t.routine.fire).not.toHaveBeenCalled();

        await sweepWhenDue(t, member);
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
        expect(quick.fire).toHaveBeenCalledOnce();
        expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
      });

      it("tries a task that doesn't wait again while the others wait, if it didn't start", async () => {
        const t = setup();
        const quick = { fire: vi.fn().mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValue(undefined) };
        t.resolveTarget.mockResolvedValue({
          whoop: t.whoop as any,
          intervals: t.intervals as any,
          routines: [queued(t.routine), queued(quick, { id: 'r2', name: 'Quick notes', waitForWhoop: false })],
        });
        t.whoop.getWorkouts.mockResolvedValue([]);
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();
        expect(await lastRun('r2')).toMatchObject({ outcome: 'failed' });

        await sweepWhenDue(t, member);
        expect(quick.fire).toHaveBeenCalledTimes(2);
        expect(await lastRun('r2')).toMatchObject({ outcome: 'started' });
        expect(t.routine.fire).not.toHaveBeenCalled();
      });

      it("doesn't wait when no task waits for Whoop Strain", async () => {
        const t = setup();
        t.resolveTarget.mockResolvedValue({
          whoop: t.whoop as any,
          intervals: t.intervals as any,
          routines: [queued(t.routine, { waitForWhoop: false })],
        });
        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(t.whoop.getWorkouts).not.toHaveBeenCalled();
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
        expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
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
        expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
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
      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
    });
  });
  describe('intervals from the Stride plan', () => {
    const stamped = { ok: true as const, intervals: [{}, {}], method: 'laps', session: { id: 'act_1' } };

    it('sets them before the routines start, once', async () => {
      const t = setup();
      const order: string[] = [];
      const stampPlan = vi.fn(async () => {
        order.push('stamp');
        return stamped;
      });
      t.routine.fire.mockImplementation(async () => {
        order.push('fire');
      });
      const target = await t.resolveTarget('owner');
      t.resolveTarget.mockResolvedValue({ ...target, stampPlan });

      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(stampPlan).toHaveBeenCalledExactlyOnceWith('i100');
      expect(order).toEqual(['stamp', 'fire']);
      expect(await redis.get(planStampedKey('owner', 'i100'))).not.toBeNull();
    });

    it('sets them for an athlete with Stride and no routine', async () => {
      const t = setup();
      const stampPlan = vi.fn(async () => stamped);
      t.resolveTarget.mockResolvedValue({ intervals: t.intervals, whoop: null, routines: [], stampPlan });

      await t.queue.enqueueActivity('user-2', 'i200');
      await t.queue.sweep();

      expect(stampPlan).toHaveBeenCalledExactlyOnceWith('i200');
      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, activityMember('user-2', 'i200'))).toBeNull();
    });

    it('starts the routines anyway when it fails or has no plan', async () => {
      for (const stampPlan of [
        vi.fn(async () => {
          throw new Error('Stride is down');
        }),
        vi.fn(async () => ({ ok: false as const, reason: 'no planned Stride session matches this activity' })),
      ]) {
        redis.strings.clear();
        redis.zsets.clear();
        const t = setup();
        const target = await t.resolveTarget('owner');
        t.resolveTarget.mockResolvedValue({ ...target, stampPlan });

        await t.queue.enqueueActivity('owner', 'i100');
        await t.queue.sweep();

        expect(stampPlan).toHaveBeenCalledOnce();
        expect(t.routine.fire).toHaveBeenCalledOnce();
      }
    });

    it("leaves an activity that isn't the athlete's own, or too old, alone", async () => {
      const t = setup();
      const stampPlan = vi.fn(async () => stamped);
      const target = await t.resolveTarget('owner');
      t.resolveTarget.mockResolvedValue({ ...target, stampPlan });
      t.intervals.getOwnActivitySummary.mockResolvedValueOnce(null);
      t.intervals.getOwnActivitySummary.mockResolvedValueOnce(icuActivity({ start_time: '2026-07-01T08:00:00-06:00' }));

      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      await t.queue.enqueueActivity('owner', 'i101');
      await t.queue.sweep();

      expect(stampPlan).not.toHaveBeenCalled();
    });
  });

  describe('several routines', () => {
    function withRoutines(t: ReturnType<typeof setup>, routines: QueuedRoutine[]) {
      t.resolveTarget.mockResolvedValue({ whoop: t.whoop, intervals: t.intervals, routines });
    }

    it("fires each activity routine whose sports include the activity's, once each", async () => {
      const t = setup();
      const strength = { fire: vi.fn().mockResolvedValue(undefined) };
      const everything = { fire: vi.fn().mockResolvedValue(undefined) };
      withRoutines(t, [
        queued(t.routine),
        queued(strength, { id: 'r2', name: 'Strength notes', sports: ['WeightTraining'] }),
        queued(everything, { id: 'r3', name: 'Log everything', sports: ['Ride', 'WeightTraining'] }),
      ]);
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
      expect(everything.fire).toHaveBeenCalledExactlyOnceWith(rideText(t.now()), 'activity i100');
      expect(strength.fire).not.toHaveBeenCalled();
      expect(await redis.get(firedKey('r1', 'i100'))).not.toBeNull();
      expect(await redis.get(firedKey('r3', 'i100'))).not.toBeNull();

      // Another upload webhook for the same activity starts nothing new.
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      expect(t.routine.fire).toHaveBeenCalledOnce();
      expect(everything.fire).toHaveBeenCalledOnce();
    });

    it("matches Intervals.icu's own type, so an outdoor-ride task skips a Zwift ride", async () => {
      const t = setup();
      const outdoor = { fire: vi.fn().mockResolvedValue(undefined) };
      withRoutines(t, [queued(outdoor, { id: 'r2', name: 'Outdoor rides', sports: ['Ride', 'GravelRide'] })]);
      t.intervals.getOwnActivitySummary.mockResolvedValue(icuActivity({ intervalsType: 'VirtualRide' }));
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      expect(outdoor.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, 'icu:owner:i100')).toBeNull();
    });

    it("ignores the athlete's Whoop routines for an upload", async () => {
      const t = setup();
      const morning = { fire: vi.fn().mockResolvedValue(undefined) };
      withRoutines(t, [queued(morning, { id: 'r2', trigger: 'whoop_recovery', sports: [] })]);
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(morning.fire).not.toHaveBeenCalled();
      expect(t.intervals.getOwnActivitySummary).not.toHaveBeenCalled();
    });

    it('retries only the routine that failed, once the others have run', async () => {
      const t = setup();
      const flaky = { fire: vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(undefined) };
      const member = activityMember('owner', 'i100');
      withRoutines(t, [queued(flaky, { id: 'r2', name: 'Flaky' }), queued(t.routine)]);
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledOnce();
      expect(await lastRun('r1')).toMatchObject({ outcome: 'started' });
      expect(await lastRun('r2')).toMatchObject({ outcome: 'failed' });
      expect(await redis.zScore(PENDING_KEY, member)).not.toBeNull();

      await sweepWhenDue(t, member);
      expect(flaky.fire).toHaveBeenCalledTimes(2);
      expect(t.routine.fire).toHaveBeenCalledOnce();
      expect(await lastRun('r2')).toMatchObject({ outcome: 'started' });
      expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    });

    it("doesn't let one routine's rejection stop the others", async () => {
      const t = setup();
      const revoked = {
        fire: vi.fn().mockRejectedValue(new RoutineApiError('HTTP 401', 'authentication', false, { operation: 'fire' }, 401)),
      };
      withRoutines(t, [queued(revoked, { id: 'r2', name: 'Revoked' }), queued(t.routine)]);
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledOnce();
      expect(await lastRun('r2')).toMatchObject({ outcome: 'rejected', status: 401 });
      expect(await redis.zScore(PENDING_KEY, activityMember('owner', 'i100'))).toBeNull();
    });
  });

  describe('Whoop recovery and sleep', () => {
    const recoveryMember = whoopMember('owner', 'recovery', 'sleep-1');
    const sleepMember = whoopMember('owner', 'sleep', 'sleep-1');
    const SCORED = { date: '2026-07-08', sleepId: 'sleep-1', cycleId: '42' };

    function withDaily(t: ReturnType<typeof setup>) {
      const morning = { fire: vi.fn().mockResolvedValue(undefined) };
      const sleepy = { fire: vi.fn().mockResolvedValue(undefined) };
      t.resolveTarget.mockResolvedValue({
        whoop: t.whoop,
        intervals: t.intervals,
        routines: [
          queued(t.routine),
          queued(morning, { id: 'm1', name: 'Morning check-in', trigger: 'whoop_recovery', sports: [] }),
          queued(sleepy, { id: 's1', name: 'Sleep notes', trigger: 'whoop_sleep', sports: [] }),
        ],
      });
      return { morning, sleepy };
    }

    it("fires the recovery routines once for the day the sleep ended, in Whoop's offset", async () => {
      const t = setup();
      const { morning, sleepy } = withDaily(t);
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();

      expect(t.whoop.getSleepById).toHaveBeenCalledWith('sleep-1');
      expect(t.whoop.getRecoveryForCycle).toHaveBeenCalledWith(42);
      // 05:30 UTC is 23:30 the day before at -06:00.
      expect(morning.fire).toHaveBeenCalledExactlyOnceWith(whoopRecoveryMessage(SCORED, { now: t.now(), timezone: DENVER }), '2026-07-08');
      expect(sleepy.fire).not.toHaveBeenCalled();
      expect(t.routine.fire).not.toHaveBeenCalled();
      expect(await redis.get(firedKey('m1', '2026-07-08'))).toBe(`done:${recoveryMember}`);
      expect(await lastRun('m1')).toMatchObject({ date: '2026-07-08', outcome: 'started' });

      // Whoop sends the event again, or for an edited sleep: once a day.
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(morning.fire).toHaveBeenCalledOnce();
    });

    it('fires the sleep routines for a main sleep without waiting for the recovery', async () => {
      const t = setup();
      const { morning, sleepy } = withDaily(t);
      t.whoop.getRecoveryForCycle.mockResolvedValue(null);
      await t.queue.enqueueWhoop('owner', 'sleep', 'sleep-1');
      await t.queue.sweep();

      expect(sleepy.fire).toHaveBeenCalledExactlyOnceWith(whoopSleepMessage(SCORED, { now: t.now(), timezone: DENVER }), '2026-07-08');
      expect(morning.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, sleepMember)).toBeNull();
    });

    it('retries until Whoop has scored the sleep and its recovery', async () => {
      const t = setup();
      const { morning } = withDaily(t);
      t.whoop.getSleepById.mockResolvedValueOnce(null);
      t.whoop.getRecoveryForCycle.mockResolvedValueOnce(null);
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(await redis.zScore(PENDING_KEY, recoveryMember)).toBe(t.now() + MINUTE);

      await sweepWhenDue(t, recoveryMember);
      expect(morning.fire).not.toHaveBeenCalled();

      await sweepWhenDue(t, recoveryMember);
      expect(morning.fire).toHaveBeenCalledOnce();
    });

    it.each([
      ['a nap', { nap: true }],
      ['a sleep that ended more than two days ago', { end: '2026-07-06T05:30:00.000Z' }],
      ['a sleep with an unreadable offset', { timezone_offset: 'Mountain' }],
    ])('drops %s', async (_label, overrides) => {
      const t = setup();
      const { morning } = withDaily(t);
      t.whoop.getSleepById.mockResolvedValue(mainSleep(overrides));
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();

      expect(morning.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, recoveryMember)).toBeNull();
    });

    it('drops the event of an athlete without a routine for it, or without Whoop', async () => {
      const t = setup();
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(t.whoop.getSleepById).not.toHaveBeenCalled();

      const { morning } = withDaily(t);
      t.resolveTarget.mockResolvedValue({ ...(await t.resolveTarget('owner')), whoop: null });
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(morning.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, recoveryMember)).toBeNull();
    });

    it("doesn't nudge Whoop entries when Whoop scores a workout", async () => {
      const t = setup();
      await redis.zAdd(PENDING_KEY, { score: t.now() + 30 * MINUTE, value: recoveryMember });
      await t.queue.nudgeAthlete('owner');
      expect(await redis.zScore(PENDING_KEY, recoveryMember)).toBe(t.now() + 30 * MINUTE);
    });
  });
  describe('quiet hours', () => {
    /** The default ride routine, and a recovery routine with these quiet hours. */
    function withMorning(t: ReturnType<typeof setup>, quietHours: QueuedRoutine['quietHours']) {
      const morning = { fire: vi.fn().mockResolvedValue(undefined) };
      t.resolveTarget.mockResolvedValue({
        whoop: t.whoop,
        intervals: t.intervals,
        routines: [queued(t.routine), queued(morning, { id: 'm1', name: 'Morning check-in', trigger: 'whoop_recovery', sports: [], quietHours })],
      });
      return morning;
    }
    const recoveryMember = whoopMember('owner', 'recovery', 'sleep-1');

    it("skips a run whose trigger came during the routine's quiet hours, and runs when it comes again after", async () => {
      const t = setup();
      const morning = withMorning(t, { start: '08:00', end: '10:00' });
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();

      expect(morning.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, recoveryMember)).toBeNull();
      // Unclaimed, so a later trigger for the same day still starts it.
      expect(await redis.get(firedKey('m1', '2026-07-08'))).toBeNull();
      expect(await lastRun('m1')).toMatchObject({ date: '2026-07-08', outcome: 'skipped' });

      // Whoop scores the recovery again at 10:30, after quiet hours.
      t.advance(90 * MINUTE);
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(morning.fire).toHaveBeenCalledOnce();
      expect(await lastRun('m1')).toMatchObject({ outcome: 'started' });
    });

    it('runs a routine whose quiet hours the trigger is outside of', async () => {
      const t = setup();
      const morning = withMorning(t, { start: '22:00', end: '07:00' });
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(morning.fire).toHaveBeenCalledOnce();
    });

    it("runs another routine for the same trigger that's outside its quiet hours", async () => {
      const t = setup();
      const quiet = { fire: vi.fn().mockResolvedValue(undefined) };
      t.resolveTarget.mockResolvedValue({
        whoop: null,
        intervals: t.intervals,
        routines: [queued(t.routine), queued(quiet, { id: 'r2', name: 'Quiet notes', quietHours: { start: '08:30', end: '09:30' } })],
      });
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();

      expect(t.routine.fire).toHaveBeenCalledOnce();
      expect(quiet.fire).not.toHaveBeenCalled();
      expect(await lastRun('r2')).toMatchObject({ activityId: 'i100', outcome: 'skipped' });
      expect(await redis.zScore(PENDING_KEY, activityMember('owner', 'i100'))).toBeNull();
    });

    it('goes by when Domestique first heard of it, not when the run would start', async () => {
      const t = setup();
      const late = { fire: vi.fn().mockResolvedValue(undefined) };
      t.resolveTarget.mockResolvedValue({
        whoop: t.whoop,
        intervals: t.intervals,
        routines: [queued(late, { quietHours: { start: '09:30', end: '23:00' } })],
      });
      t.whoop.getWorkouts.mockResolvedValue([]);
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      expect(late.fire).not.toHaveBeenCalled();

      // Whoop scores the workout at 09:40, inside quiet hours; the upload came at 09:00.
      t.advance(40 * MINUTE);
      t.whoop.getWorkouts.mockResolvedValue([whoopWorkout()]);
      await t.queue.nudgeAthlete('owner');
      await t.queue.sweep();
      expect(late.fire).toHaveBeenCalledOnce();
    });

    it("doesn't record a skip for a run that already started", async () => {
      const t = setup();
      withMorning(t, { start: '08:00', end: '10:00' });
      await redis.set(firedKey('m1', '2026-07-08'), 'done:earlier');
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(await lastRun('m1')).toBeNull();
    });

    it('reads the timezone only for a routine with quiet hours, and retries when it fails', async () => {
      const t = setup();
      await t.queue.enqueueActivity('owner', 'i100');
      await t.queue.sweep();
      expect(t.intervals.getAthleteTimezoneStrict).not.toHaveBeenCalled();

      const morning = withMorning(t, { start: '08:00', end: '10:00' });
      t.intervals.getAthleteTimezoneStrict.mockRejectedValueOnce(new Error('down'));
      await t.queue.enqueueWhoop('owner', 'recovery', 'sleep-1');
      await t.queue.sweep();
      expect(morning.fire).not.toHaveBeenCalled();
      expect(await redis.zScore(PENDING_KEY, recoveryMember)).toBe(t.now() + MINUTE);
    });
  });
});
