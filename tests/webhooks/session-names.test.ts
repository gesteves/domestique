import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../src/utils/redis.js', () => ({
  redisGetJson: vi.fn(async (key: string) => store.get(key) ?? null),
  redisSetJson: vi.fn(async (key: string, value: unknown) => void store.set(key, value)),
}));
vi.mock('../../src/utils/logger.js', () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logApiCall: vi.fn() }));

import { StrideApiError } from '../../src/errors/index.js';
import { queuePlannedSessionNames, sessionFingerprint, sessionNameKey, syncSessionName } from '../../src/webhooks/session-names.js';
import { parseStrideSyncMember } from '../../src/webhooks/stride-sync-queue.js';
import type { StrideActivity, StrideActivityWorkout } from '../../src/clients/stride.js';

const SEGMENTS = [{ index: 0, name: 'Endurance', duration: 3600, duration_unit: 'seconds', low_target: 60, high_target: 70 }];

function setup(overrides: Partial<StrideActivity> = {}, segments: unknown[] | null = SEGMENTS) {
  const session: StrideActivity = {
    id: 'act_1',
    name: 'Easy Endurance Ride 1h',
    type: 'RIDE',
    description: 'Easy one-hour endurance ride.',
    planned_at: '2026-12-16T08:00:00Z',
    planned_duration_seconds: 3600,
    coach_comments: ['Pure aerobic addition.'],
    ...overrides,
  };
  const workout = segments ? ({ activity_id: 'act_1', type: 'RIDE', base: 'FTP_PERCENT', segments } as StrideActivityWorkout) : null;
  const target = {
    intervals: { getAthleteTimezone: vi.fn(async () => 'America/Denver') },
    stride: {
      getSession: vi.fn(async () => session),
      getActivityWorkout: vi.fn(async () => workout),
      getThresholds: vi.fn(async () => ({ ftp: 288 })),
      updateActivity: vi.fn(async (_id: string, fields: { name?: string }) => {
        if (fields.name) session.name = fields.name;
        return session;
      }),
      listActivities: vi.fn(async () => [] as StrideActivity[]),
    },
  };
  const namer = vi.fn(async () => 'Endurance with cadence drills' as string | null);
  return { session, workout, target, namer };
}

describe('syncSessionName', () => {
  beforeEach(() => {
    store.clear();
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T18:00:00Z'));
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    vi.useRealTimers();
  });

  it('renames a session it has never seen, and remembers the name and workout', async () => {
    const { target, namer, session } = setup();

    expect(await syncSessionName(target, 'act_1', 'u1', namer)).toBe('done');

    expect(namer).toHaveBeenCalledWith(
      expect.objectContaining({
        sport: 'RIDE',
        name: 'Easy Endurance Ride 1h',
        description: 'Easy one-hour endurance ride.',
        comments: ['Pure aerobic addition.'],
        plannedDurationSeconds: 3600,
        steps: [expect.objectContaining({ label: 'Endurance' })],
      })
    );
    expect(target.stride.updateActivity).toHaveBeenCalledWith('act_1', { name: 'Endurance with cadence drills' });
    expect(store.get(sessionNameKey('act_1', 'u1'))).toEqual({
      name: 'Endurance with cadence drills',
      fingerprint: sessionFingerprint(session, SEGMENTS),
    });
  });

  it('does nothing on the echo of its own rename', async () => {
    const { target, namer } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('done');
    expect(namer).toHaveBeenCalledOnce();
    expect(target.stride.updateActivity).toHaveBeenCalledOnce();
  });

  it("keeps a name the athlete chose, until Stride changes the session's workout", async () => {
    const { target, namer, session } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    session.name = 'Saturday coffee ride';
    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('done');
    expect(store.get(sessionNameKey('act_1'))).toMatchObject({ name: 'Saturday coffee ride', userOwned: true });
    // A later comment or event changes nothing.
    session.coach_comments = ['Another note.'];
    await syncSessionName(target, 'act_1', undefined, namer);
    expect(namer).toHaveBeenCalledOnce();

    // Stride re-plans the session: it gets a name for what it is now.
    session.description = 'Threshold intervals.';
    namer.mockResolvedValueOnce('Threshold intervals');
    await syncSessionName(target, 'act_1', undefined, namer);
    expect(target.stride.updateActivity).toHaveBeenLastCalledWith('act_1', { name: 'Threshold intervals' });
    expect(store.get(sessionNameKey('act_1'))).toMatchObject({ name: 'Threshold intervals' });
    expect(store.get(sessionNameKey('act_1'))).not.toHaveProperty('userOwned');
  });

  it('renames again when the workout is swapped, even with the name it wrote still on', async () => {
    const { target, namer, workout } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    workout!.segments = [{ ...SEGMENTS[0], low_target: 88, high_target: 94 }] as never;
    namer.mockResolvedValueOnce('Sweet spot intervals');
    await syncSessionName(target, 'act_1', undefined, namer);

    expect(target.stride.updateActivity).toHaveBeenLastCalledWith('act_1', { name: 'Sweet spot intervals' });
  });

  it('remembers the session without writing when there is no better name', async () => {
    const { target, namer } = setup();
    namer.mockResolvedValueOnce(null);

    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('done');
    expect(target.stride.updateActivity).not.toHaveBeenCalled();
    expect(store.get(sessionNameKey('act_1'))).toMatchObject({ name: 'Easy Endurance Ride 1h' });

    namer.mockResolvedValueOnce('Easy Endurance Ride 1h');
    store.clear();
    await syncSessionName(target, 'act_1', undefined, namer);
    expect(target.stride.updateActivity).not.toHaveBeenCalled();
  });

  it('names a session with no workout attached from its description and comments', async () => {
    const { target, namer } = setup({}, null);
    await syncSessionName(target, 'act_1', undefined, namer);
    expect(namer).toHaveBeenCalledWith(expect.objectContaining({ steps: null }));
    expect(target.stride.getThresholds).not.toHaveBeenCalled();
  });

  it('leaves completed and past sessions alone', async () => {
    const done = setup({ started_at: '2026-12-16T08:05:00Z' });
    expect(await syncSessionName(done.target, 'act_1', undefined, done.namer)).toBe('done');
    // Dec 13 in Denver is before today (Dec 14 there).
    const past = setup({ planned_at: '2026-12-13T08:00:00Z' });
    expect(await syncSessionName(past.target, 'act_1', undefined, past.namer)).toBe('done');
    expect(done.namer).not.toHaveBeenCalled();
    expect(past.namer).not.toHaveBeenCalled();
  });

  it("drops sessions Stride won't share, sessions gone by the time of the write, and everything without an API key", async () => {
    const gone = setup();
    gone.target.stride.getSession.mockResolvedValueOnce(null as never);
    expect(await syncSessionName(gone.target, 'act_1', undefined, gone.namer)).toBe('drop');

    const deleted = setup();
    deleted.target.stride.updateActivity.mockRejectedValueOnce(new StrideApiError('gone', 'not_found', false, { operation: 'update Stride session' }, 404) as never);
    expect(await syncSessionName(deleted.target, 'act_1', undefined, deleted.namer)).toBe('drop');

    delete process.env.ANTHROPIC_API_KEY;
    const unkeyed = setup();
    expect(await syncSessionName(unkeyed.target, 'act_1', undefined, unkeyed.namer)).toBe('drop');
    expect(unkeyed.target.stride.getSession).not.toHaveBeenCalled();
  });

  it('lets a failed name or write be retried, remembering nothing', async () => {
    const { target, namer } = setup();
    namer.mockRejectedValueOnce(new Error('overloaded'));
    await expect(syncSessionName(target, 'act_1', undefined, namer)).rejects.toThrow('overloaded');
    expect(store.size).toBe(0);
  });
});

describe('queuePlannedSessionNames', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T18:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it("queues each session planned from today through six months out, in the athlete's time zone", async () => {
    const { target } = setup();
    target.stride.listActivities.mockResolvedValueOnce([
      { id: 'act_1', planned_at: '2026-12-15T08:00:00Z' },
      { id: 'act_2', planned_at: '2026-12-14T08:00:00Z', started_at: '2026-12-14T08:02:00Z' },
      { id: 'act_3', started_at: '2026-12-14T12:00:00Z' },
      { id: 'act_4', planned_at: '2027-01-02T08:00:00Z' },
    ]);
    const enqueue = vi.fn(async () => {});

    expect(await queuePlannedSessionNames(target, enqueue)).toBe('done');

    expect(target.stride.listActivities).toHaveBeenCalledWith('2026-12-14', '2027-06-14');
    expect(enqueue.mock.calls).toEqual([['act_1'], ['act_4']]);
  });
});

describe('queue members', () => {
  it('parse the naming kinds', () => {
    expect(parseStrideSyncMember('u1|name|act_1')).toEqual({ principalKey: 'u1', kind: 'name', id: 'act_1' });
    expect(parseStrideSyncMember('owner|names|all')).toEqual({ principalKey: 'owner', kind: 'names', id: 'all' });
  });
});
