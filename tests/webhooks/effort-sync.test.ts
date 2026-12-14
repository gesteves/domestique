import { describe, it, expect, vi } from 'vitest';
import { StrideApiError } from '../../src/errors/index.js';
import { flipFeel, MATCH_WAIT_MS, syncEffortFromIntervals, syncEffortFromStride } from '../../src/webhooks/effort-sync.js';
import type { StrideActivity } from '../../src/clients/stride.js';
import { parseStrideSyncMember, strideSyncMember } from '../../src/webhooks/stride-sync-queue.js';

const NOW = Date.parse('2026-12-14T18:00:00Z');

// A Zwift ride at 3:02 PM local, in both apps.
const activity = (effort: { rpe: number | null; feel: number | null }, overrides: Record<string, unknown> = {}) => ({
  id: 'i100',
  start_time: '2026-12-13T15:02:56-07:00',
  activity_type: 'Cycling',
  source: 'intervals.icu',
  intervalsType: 'VirtualRide',
  effort,
  ...overrides,
});
const ride = (overrides: Partial<StrideActivity> = {}): StrideActivity => ({
  id: 'act_1',
  type: 'RIDE',
  started_at: '2026-12-13T15:03:10Z',
  rpe: null,
  feel: null,
  ...overrides,
});

function fakes(icu: ReturnType<typeof activity> | null, session: StrideActivity | null) {
  return {
    intervals: {
      getOwnActivitySummary: vi.fn(async () => icu as never),
      getActivities: vi.fn(async () => (icu ? [icu] : []) as never),
      updateActivity: vi.fn(async () => undefined),
    },
    stride: {
      getSession: vi.fn(async () => session),
      listActivities: vi.fn(async () => (session ? [session] : [])),
      updateActivity: vi.fn(async () => ({}) as StrideActivity),
    },
  };
}

describe('flipFeel', () => {
  it("turns each app's feel into the other's: strong is great", () => {
    expect([1, 2, 3, 4, 5].map(flipFeel)).toEqual([5, 4, 3, 2, 1]);
  });
});

describe('syncEffortFromStride', () => {
  it("copies Stride's RPE and feel into an Intervals.icu activity that has none", async () => {
    const t = fakes(activity({ rpe: null, feel: null }), ride({ rpe: 6, feel: 4 }));

    expect(await syncEffortFromStride(t, 'act_1', NOW, NOW)).toBe('done');

    expect(t.intervals.getActivities).toHaveBeenCalledWith('2026-12-13', '2026-12-13', undefined, { skipExpensiveCalls: true });
    // Stride's 4 (good) is Intervals.icu's 2 (good).
    expect(t.intervals.updateActivity).toHaveBeenCalledWith('i100', { icu_rpe: 6, feel: 2 });
  });

  it('fills only what is missing, and leaves values set in both apps alone', async () => {
    const partly = fakes(activity({ rpe: 5, feel: null }), ride({ rpe: 7, feel: 5 }));
    await syncEffortFromStride(partly, 'act_1', NOW, NOW);
    expect(partly.intervals.updateActivity).toHaveBeenCalledWith('i100', { feel: 1 });

    const both = fakes(activity({ rpe: 5, feel: 2 }), ride({ rpe: 7, feel: 3 }));
    expect(await syncEffortFromStride(both, 'act_1', NOW, NOW)).toBe('done');
    expect(both.intervals.updateActivity).not.toHaveBeenCalled();
  });

  it('waits a while for Intervals.icu to get the activity, then gives up', async () => {
    const t = fakes(null, ride({ rpe: 6 }));
    expect(await syncEffortFromStride(t, 'act_1', NOW, NOW + 5 * 60_000)).toBe('retry');
    expect(await syncEffortFromStride(t, 'act_1', NOW, NOW + MATCH_WAIT_MS)).toBe('drop');
  });

  it('ignores a session that is only planned, or that Stride no longer shares', async () => {
    const planned = fakes(activity({ rpe: null, feel: null }), ride({ started_at: undefined, planned_at: '2026-12-13T15:00:00Z', rpe: 6 }));
    expect(await syncEffortFromStride(planned, 'act_1', NOW, NOW)).toBe('drop');
    const gone = fakes(activity({ rpe: null, feel: null }), null);
    expect(await syncEffortFromStride(gone, 'act_1', NOW, NOW)).toBe('drop');
    expect(planned.intervals.updateActivity).not.toHaveBeenCalled();
  });
});

describe('syncEffortFromIntervals', () => {
  it("copies an activity's RPE and feel into Stride's recording where it has none", async () => {
    const t = fakes(activity({ rpe: 3, feel: 1 }), ride({ rpe: null, feel: null }));

    expect(await syncEffortFromIntervals(t, 'i100', NOW, NOW)).toBe('done');

    expect(t.stride.listActivities).toHaveBeenCalledWith('2026-12-13', '2026-12-13');
    expect(t.stride.updateActivity).toHaveBeenCalledWith('act_1', { rpe: 3, feel: 5 });
  });

  it("writes to the planned session Stride shows for a Garmin recording", async () => {
    const withheld = ride({ started_at: undefined, planned_at: '2026-12-13T15:00:00Z', recording_withheld: true });
    const t = fakes(activity({ rpe: 4, feel: null }), withheld);

    expect(await syncEffortFromIntervals(t, 'i100', NOW, NOW)).toBe('done');
    expect(t.stride.updateActivity).toHaveBeenCalledWith('act_1', { rpe: 4 });
  });

  it("doesn't write to a planned session Stride hasn't seen a recording for yet", async () => {
    const t = fakes(activity({ rpe: 4, feel: null }), ride({ started_at: undefined, planned_at: '2026-12-13T15:00:00Z' }));
    expect(await syncEffortFromIntervals(t, 'i100', NOW, NOW)).toBe('retry');
    expect(t.stride.updateActivity).not.toHaveBeenCalled();
  });

  it('does nothing without RPE or feel, or when Stride already has both', async () => {
    const none = fakes(activity({ rpe: null, feel: null }), ride());
    expect(await syncEffortFromIntervals(none, 'i100', NOW, NOW)).toBe('done');
    expect(none.stride.listActivities).not.toHaveBeenCalled();

    const set = fakes(activity({ rpe: 3, feel: 1 }), ride({ rpe: 8, feel: 2 }));
    expect(await syncEffortFromIntervals(set, 'i100', NOW, NOW)).toBe('done');
    expect(set.stride.updateActivity).not.toHaveBeenCalled();
  });

  it('drops a change Stride refuses, or for an activity that is gone or from Strava', async () => {
    const refused = fakes(activity({ rpe: 3, feel: null }), ride());
    refused.stride.updateActivity.mockRejectedValue(StrideApiError.fromHttpStatus(403, { operation: 'update' }));
    expect(await syncEffortFromIntervals(refused, 'i100', NOW, NOW)).toBe('drop');

    const strava = fakes(activity({ rpe: 3, feel: null }, { unavailable: true }), ride());
    expect(await syncEffortFromIntervals(strava, 'i100', NOW, NOW)).toBe('drop');
  });
});

describe('stride sync queue members', () => {
  it('round-trip, and refuse unknown kinds', () => {
    expect(parseStrideSyncMember(strideSyncMember('owner', 'effort_from_icu', 'i100'))).toEqual({
      principalKey: 'owner',
      kind: 'effort_from_icu',
      id: 'i100',
    });
    expect(parseStrideSyncMember('u1|thresholds|all')).toEqual({ principalKey: 'u1', kind: 'thresholds', id: 'all' });
    expect(parseStrideSyncMember('owner|nope|i100')).toBeNull();
    expect(parseStrideSyncMember('owner|effort_from_icu')).toBeNull();
  });
});
