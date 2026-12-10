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
import { IntervalsApiError } from '../../src/errors/index.js';
import type { NormalizedWorkout } from '../../src/types/index.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// 2026-07-09 15:00 UTC, an hour after the workout started.
const START = Date.parse('2026-07-09T14:00:00Z');
const MEMBER = activityMember('owner', 'i100');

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
  const intervals = {
    getActivitySummary: vi.fn().mockResolvedValue(icuActivity()),
    // Spies only: the queue must never write to Intervals.icu.
    updateActivity: vi.fn(),
    updateWellness: vi.fn(),
  };
  const routine = { fire: vi.fn().mockResolvedValue(undefined) };
  // Only the owner has a routine here.
  const resolveTarget = vi.fn(async (principalKey: string) =>
    principalKey === 'owner' ? { intervals: intervals as any, routine: routine as any } : null
  );
  const queue = new WorkoutAnalysisQueue({ resolveTarget, now: () => now });
  return {
    queue,
    resolveTarget,
    intervals,
    routine,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

/** Advance past the pending entry's due time and sweep. */
async function sweepWhenDue(t: ReturnType<typeof setup>, id = MEMBER) {
  const due = await redis.zScore(PENDING_KEY, id);
  if (due !== null && due > t.now()) t.advance(due - t.now());
  await t.queue.sweep();
}

describe('WorkoutAnalysisQueue', () => {
  const member = MEMBER;

  beforeEach(() => {
    redis.strings.clear();
    redis.ttls.clear();
    redis.zsets.clear();
  });

  it('fires once for a new ride', async () => {
    const t = setup();
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.resolveTarget).toHaveBeenCalledWith('owner');
    expect(t.intervals.getActivitySummary).toHaveBeenCalledWith('i100');
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
    expect(await redis.get(firedKey('i100'))).toBe(member);
    expect(redis.ttls.get(firedKey('i100'))).toBe(30 * 24 * 60 * 60);
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    expect(await redis.get(metaKey(member))).toBeNull();
  });

  // Another app owns activity descriptions; Domestique must not write them.
  it('makes no Intervals.icu writes', async () => {
    const t = setup();
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).toHaveBeenCalledOnce();
    expect(t.intervals.updateActivity).not.toHaveBeenCalled();
    expect(t.intervals.updateWellness).not.toHaveBeenCalled();
  });

  it('does not fire again when the webhook is delivered twice', async () => {
    const t = setup();
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).toHaveBeenCalledTimes(1);
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it('keeps the existing backoff when a pending activity is enqueued again', async () => {
    const t = setup();
    t.intervals.getActivitySummary.mockRejectedValue(new Error('boom'));
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();
    const due = await redis.zScore(PENDING_KEY, member);

    await t.queue.enqueueActivity('owner', 'i100');
    expect(await redis.zScore(PENDING_KEY, member)).toBe(due);
  });

  it('retries with backoff when the lookup fails', async () => {
    const t = setup();
    t.intervals.getActivitySummary
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockRejectedValueOnce(new Error('socket hang up'));
    await t.queue.enqueueActivity('owner', 'i100');

    await t.queue.sweep();
    expect(await redis.zScore(PENDING_KEY, member)).toBe(t.now() + 1 * MINUTE);
    // Not due yet: nothing happens.
    await t.queue.sweep();
    expect(t.intervals.getActivitySummary).toHaveBeenCalledTimes(1);

    await sweepWhenDue(t);
    expect(await redis.zScore(PENDING_KEY, member)).toBe(t.now() + 2 * MINUTE);
    expect(JSON.parse((await redis.get(metaKey(member)))!)).toMatchObject({ attempts: 2 });

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it('gives up six hours after the first webhook', async () => {
    const t = setup();
    t.intervals.getActivitySummary.mockRejectedValue(new Error('boom'));
    await t.queue.enqueueActivity('owner', 'i100');
    for (let i = 0; i < 30 && (await redis.zScore(PENDING_KEY, member)) !== null; i++) {
      await sweepWhenDue(t);
    }
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
    expect(await redis.get(metaKey(member))).toBeNull();
    expect(t.now() - (START + HOUR)).toBeGreaterThanOrEqual(6 * HOUR);
    expect(t.routine.fire).not.toHaveBeenCalled();
  });

  it('drops the activity when an analysis already fired for it', async () => {
    const t = setup();
    await redis.set(firedKey('i100'), 'earlier');
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it('releases the fired key and retries when the fire fails transiently', async () => {
    const t = setup();
    t.routine.fire.mockRejectedValueOnce(
      new WorkoutAnalysisApiError('HTTP 503', 'service_unavailable', true, { operation: 'fire' }, 503)
    );
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();
    expect(await redis.get(firedKey('i100'))).toBeNull();
    expect(await redis.zScore(PENDING_KEY, member)).not.toBeNull();

    await sweepWhenDue(t);
    expect(t.routine.fire).toHaveBeenCalledTimes(2);
    expect(await redis.get(firedKey('i100'))).toBe(member);
  });

  it.each([401, 403, 404])('releases the fired key and drops the activity when the routine answers %i', async (status) => {
    const t = setup();
    t.routine.fire.mockRejectedValue(
      new WorkoutAnalysisApiError(`HTTP ${status}`, 'authentication', false, { operation: 'fire' }, status)
    );
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(await redis.get(firedKey('i100'))).toBeNull();
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it('skips an entry another sweep has already claimed', async () => {
    const t = setup();
    await t.queue.enqueueActivity('owner', 'i100');
    // Another machine claimed it: its score now sits at a lease in the future.
    await redis.zAdd(PENDING_KEY, { score: t.now() + 10 * MINUTE, value: member });
    await t.queue.sweep();
    expect(t.intervals.getActivitySummary).not.toHaveBeenCalled();
  });

  it('shares one sweep between concurrent callers', async () => {
    const t = setup();
    await t.queue.enqueueActivity('owner', 'i100');
    await Promise.all([t.queue.sweep(), t.queue.sweep()]);
    expect(t.intervals.getActivitySummary).toHaveBeenCalledTimes(1);
  });

  it('drops a Whoop workout ID left over from the retired Whoop trigger without firing', async () => {
    const t = setup();
    await redis.zAdd(PENDING_KEY, { score: t.now(), value: 'w1' });
    await t.queue.sweep();

    expect(t.resolveTarget).not.toHaveBeenCalled();
    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, 'w1')).toBeNull();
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
    t.intervals.getActivitySummary.mockResolvedValue(icuActivity({ activity_type: 'Strength' as any }));
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it('drops an activity that started more than two days ago', async () => {
    const t = setup();
    t.intervals.getActivitySummary.mockResolvedValue(icuActivity({ start_time: '2026-07-06T08:00:00-06:00' }));
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it.each([401, 403, 404])('drops an activity Intervals.icu answers %i for', async (status) => {
    const t = setup();
    t.intervals.getActivitySummary.mockRejectedValue(
      new IntervalsApiError(`HTTP ${status}`, 'not_found', false, { operation: 'fetch activity' }, status)
    );
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, member)).toBeNull();
  });

  it('retries with backoff when the lookup fails otherwise', async () => {
    const t = setup();
    t.intervals.getActivitySummary.mockRejectedValueOnce(new Error('socket hang up'));
    await t.queue.enqueueActivity('owner', 'i100');
    await t.queue.sweep();

    expect(t.routine.fire).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING_KEY, member)).toBe(t.now() + MINUTE);

    await sweepWhenDue(t, member);
    expect(t.routine.fire).toHaveBeenCalledExactlyOnceWith('i100');
  });
});
