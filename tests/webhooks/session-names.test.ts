import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../src/utils/redis.js', () => ({
  redisGetJson: vi.fn(async (key: string) => store.get(key) ?? null),
  redisSetJson: vi.fn(async (key: string, value: unknown) => void store.set(key, value)),
}));
vi.mock('../../src/utils/logger.js', () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logApiCall: vi.fn() }));

import { StrideApiError } from '../../src/errors/index.js';
import { sessionFingerprint, sessionNameKey, syncSessionName } from '../../src/webhooks/session-names.js';
import { parseStrideSyncMember } from '../../src/webhooks/stride-sync-queue.js';
import type { StrideActivity, StrideActivityWorkout, StrideRateBudget } from '../../src/clients/stride.js';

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
      updateActivity: vi.fn(async (_id: string, fields: { name?: string }) => {
        if (fields.name) session.name = fields.name;
        return session;
      }),
      listActivities: vi.fn(async (start: string) =>
        session.planned_at?.startsWith(start) ? [{ ...session, coach_comments: undefined }] : ([] as StrideActivity[])
      ),
      rateBudget: vi.fn((): StrideRateBudget | null => null),
    },
  };
  const namer = vi.fn(async () => 'Endurance with Cadence Drills' as string | null);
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
    expect(target.stride.updateActivity).toHaveBeenCalledWith('act_1', { name: 'Endurance with Cadence Drills' });
    expect(store.get(sessionNameKey('act_1', 'u1'))).toEqual({
      name: 'Endurance with Cadence Drills',
      fingerprint: sessionFingerprint(session, SEGMENTS),
      date: '2026-12-16',
    });
  });

  it("does nothing on the echo of its own rename, reading the day's list instead of the costly session", async () => {
    const { target, namer } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('done');
    expect(namer).toHaveBeenCalledOnce();
    expect(target.stride.updateActivity).toHaveBeenCalledOnce();
    expect(target.stride.getSession).toHaveBeenCalledOnce();
    expect(target.stride.listActivities).toHaveBeenCalledWith('2026-12-16', '2026-12-16');
  });

  it('finds a session moved to another day, and remembers its new day', async () => {
    const { target, namer, session } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    session.planned_at = '2026-12-18T08:00:00Z';
    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('done');
    expect(target.stride.getSession).toHaveBeenCalledTimes(2);
    expect(store.get(sessionNameKey('act_1'))).toMatchObject({ date: '2026-12-18' });
    expect(namer).toHaveBeenCalledOnce();
  });

  it("reads the session's comments before naming one found on its day's list", async () => {
    const { target, namer, workout } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    workout!.segments = [{ ...SEGMENTS[0], low_target: 88, high_target: 94 }] as never;
    await syncSessionName(target, 'act_1', undefined, namer);
    expect(target.stride.getSession).toHaveBeenCalledTimes(2);
    expect(namer).toHaveBeenLastCalledWith(expect.objectContaining({ comments: ['Pure aerobic addition.'] }));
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
    session.description = 'Threshold Intervals.';
    namer.mockResolvedValueOnce('Threshold Intervals');
    await syncSessionName(target, 'act_1', undefined, namer);
    expect(target.stride.updateActivity).toHaveBeenLastCalledWith('act_1', { name: 'Threshold Intervals' });
    expect(store.get(sessionNameKey('act_1'))).toMatchObject({ name: 'Threshold Intervals' });
    expect(store.get(sessionNameKey('act_1'))).not.toHaveProperty('userOwned');
  });

  it('renames again when the workout is swapped, even with the name it wrote still on', async () => {
    const { target, namer, workout } = setup();
    await syncSessionName(target, 'act_1', undefined, namer);

    workout!.segments = [{ ...SEGMENTS[0], low_target: 88, high_target: 94 }] as never;
    namer.mockResolvedValueOnce('Sweet Spot Intervals');
    await syncSessionName(target, 'act_1', undefined, namer);

    expect(target.stride.updateActivity).toHaveBeenLastCalledWith('act_1', { name: 'Sweet Spot Intervals' });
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

  it("waits while less than a third of Stride's rate limit is left", async () => {
    const { target, namer } = setup();
    target.stride.rateBudget.mockReturnValue({ limit: 300, remaining: 99, resetsAt: Date.now() + 60_000 });
    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('retry');
    expect(target.stride.getSession).not.toHaveBeenCalled();

    target.stride.rateBudget.mockReturnValue({ limit: 300, remaining: 100, resetsAt: Date.now() + 60_000 });
    expect(await syncSessionName(target, 'act_1', undefined, namer)).toBe('done');
  });

  it('lets a failed name or write be retried, remembering nothing', async () => {
    const { target, namer } = setup();
    namer.mockRejectedValueOnce(new Error('overloaded'));
    await expect(syncSessionName(target, 'act_1', undefined, namer)).rejects.toThrow('overloaded');
    expect(store.size).toBe(0);
  });
});

describe('queue members', () => {
  it('parse the naming kind', () => {
    expect(parseStrideSyncMember('u1|name|act_1')).toEqual({ principalKey: 'u1', kind: 'name', id: 'act_1' });
    expect(parseStrideSyncMember('owner|names|all')).toBeNull();
  });
});
