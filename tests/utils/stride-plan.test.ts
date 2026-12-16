import { describe, it, expect, vi } from 'vitest';
import { intervalsFromPlan, plannedDetailsFor, plannedSessionFor, stampPlanIntervals } from '../../src/utils/stride-plan.js';
import type { StrideActivity, StrideActivityWorkout } from '../../src/clients/stride.js';
import type { PlannedWorkout } from '../../src/types/index.js';

const activity = {
  id: 'i100',
  start_time: '2026-12-13T15:02:56-07:00',
  end_time: '2026-12-13T15:47:56-07:00',
  activity_type: 'Cycling' as const,
  name: 'Zwift - Stride: Threshold',
  source: 'intervals.icu' as const,
  intervalsType: 'VirtualRide',
};

const workout: StrideActivityWorkout = {
  activity_id: 'act_1',
  type: 'RIDE',
  base: 'FTP_PERCENT',
  segments: [
    { index: 0, name: 'Warm-up', duration: 600, duration_unit: 'seconds', low_target: 55 },
    { index: 1, name: 'Threshold', duration: 1200, duration_unit: 'seconds', low_target: 95, high_target: 100 },
    { index: 2, name: 'Cool-down', duration: 600, duration_unit: 'seconds', low_target: 50 },
  ],
};

function fakes(session: Partial<StrideActivity> | null) {
  const sessions: StrideActivity[] = session ? [{ id: 'act_1', type: 'RIDE', name: 'Threshold', ...session }] : [];
  const stride = {
    listActivities: vi.fn(async () => sessions),
    getActivityWorkout: vi.fn(async () => workout),
    getActivityLaps: vi.fn(async () => null as unknown),
    getThresholds: vi.fn(async () => ({ ftp: 288 })),
    getPlannedSteps: vi.fn(async () => [{ label: 'Warm-up', duration: '0:10:00' }]),
    getSessionReview: vi.fn(async () => ({ ai_insight: { summary: 'Well paced' } })),
    toPlannedWorkout: vi.fn((s: StrideActivity) => ({ id: s.id, scheduled_for: '2026-12-13T15:00:00-07:00', name: s.name ?? '', source: 'stride' as const })),
  };
  const intervals = {
    getOwnActivitySummary: vi.fn(async () => activity as unknown),
    getActivityStreams: vi.fn(async () => []),
    updateActivityIntervals: vi.fn(async () => undefined),
  };
  return { stride, intervals };
}

describe('intervalsFromPlan', () => {
  it("uses Stride's laps of the recording when there's one per step", async () => {
    const { stride, intervals } = fakes({ planned_at: '2026-12-13T15:00:00Z', started_at: '2026-12-13T15:02:56Z' });
    stride.getActivityLaps.mockResolvedValue([
      { start_offset_seconds: 0, end_offset_seconds: 610 },
      { start_offset_seconds: 610, end_offset_seconds: 1810 },
      { start_offset_seconds: 1810, end_offset_seconds: 2700 },
    ]);

    const result = await intervalsFromPlan(intervals as never, stride as never, 'i100');

    expect(stride.listActivities).toHaveBeenCalledWith('2026-12-13', '2026-12-13');
    expect(result).toMatchObject({ ok: true, method: 'laps', session: { id: 'act_1' } });
    expect(result.ok && result.intervals).toEqual([
      { start_time: 0, end_time: 610, type: 'RECOVERY', label: 'Warm-up' },
      { start_time: 610, end_time: 1810, type: 'WORK', label: 'Threshold' },
      { start_time: 1810, end_time: 2700, type: 'RECOVERY', label: 'Cool-down' },
    ]);
  });

  it("times the steps from the plan when Stride can't share the recording", async () => {
    const { stride, intervals } = fakes({ planned_at: '2026-12-13T15:00:00Z', recording_withheld: true });

    const result = await intervalsFromPlan(intervals as never, stride as never, 'i100');

    expect(stride.getActivityLaps).not.toHaveBeenCalled();
    expect(intervals.getActivityStreams).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, method: 'durations' });
  });

  it('says why when no planned session matches, or the activity is another athlete’s', async () => {
    const none = fakes(null);
    expect(await intervalsFromPlan(none.intervals as never, none.stride as never, 'i100')).toEqual({
      ok: false,
      reason: 'no planned Stride session matches this activity',
    });

    const other = fakes({ planned_at: '2026-12-13T15:00:00Z' });
    other.intervals.getOwnActivitySummary.mockResolvedValue(null);
    expect(await intervalsFromPlan(other.intervals as never, other.stride as never, 'i100')).toMatchObject({ ok: false });
    expect(other.stride.listActivities).not.toHaveBeenCalled();
  });
});

describe('stampPlanIntervals', () => {
  it('replaces the intervals only when it has them', async () => {
    const planned = fakes({ planned_at: '2026-12-13T15:00:00Z' });
    await stampPlanIntervals(planned.intervals as never, planned.stride as never, 'i100');
    expect(planned.intervals.updateActivityIntervals).toHaveBeenCalledWith('i100', expect.any(Array), true);

    const none = fakes(null);
    await stampPlanIntervals(none.intervals as never, none.stride as never, 'i100');
    expect(none.intervals.updateActivityIntervals).not.toHaveBeenCalled();
  });
});

describe('plannedDetailsFor', () => {
  it("gives the planned session with its steps, and Stride's review when it has the recording", async () => {
    const { stride } = fakes({ planned_at: '2026-12-13T15:00:00Z', started_at: '2026-12-13T15:02:56Z' });

    expect(await plannedDetailsFor(stride as never, activity, 'America/Denver')).toEqual({
      id: 'act_1',
      scheduled_for: '2026-12-13T15:00:00-07:00',
      name: 'Threshold',
      source: 'stride',
      steps: [{ label: 'Warm-up', duration: '0:10:00' }],
      ai_insight: { summary: 'Well paced' },
    });
  });

  it("leaves out the review for a Garmin recording, and keeps the plan when its steps can't be read", async () => {
    const { stride } = fakes({ planned_at: '2026-12-13T15:00:00Z', recording_withheld: true });
    stride.getPlannedSteps.mockRejectedValue(new Error('down'));

    const details = await plannedDetailsFor(stride as never, activity, 'America/Denver');

    expect(stride.getSessionReview).not.toHaveBeenCalled();
    expect(details).toEqual({ id: 'act_1', scheduled_for: '2026-12-13T15:00:00-07:00', name: 'Threshold', source: 'stride' });
  });

  it('is null without a matching planned session', async () => {
    const { stride } = fakes(null);
    expect(await plannedDetailsFor(stride as never, activity, 'America/Denver')).toBeNull();
  });
});

describe('plannedSessionFor with a TrainerRoad calendar', () => {
  const trRide: PlannedWorkout = {
    id: 'tr-1',
    name: 'Parker',
    scheduled_for: '2026-12-13T00:00:00-07:00',
    sport: 'Cycling',
    expected_duration: '2:00:00',
    expected_tss: 121,
    source: 'trainerroad',
  };

  function match(options: { name: string; minutes?: number; session?: Partial<StrideActivity>; tr?: PlannedWorkout[] }) {
    const { stride } = fakes({
      name: 'Endurance Ride',
      planned_at: '2026-12-13T08:00:00Z',
      planned_duration_seconds: 4200,
      ...options.session,
    });
    stride.toPlannedWorkout.mockImplementation((s) => ({
      id: s.id,
      scheduled_for: '2026-12-13T08:00:00-07:00',
      name: s.name ?? '',
      sport: 'Cycling',
      expected_duration: '1:10:00',
      source: 'stride' as const,
    }));
    const start = Date.parse(activity.start_time);
    const completed = {
      ...activity,
      name: options.name,
      end_time: new Date(start + (options.minutes ?? 70) * 60_000).toISOString(),
    };
    const trainerroad = { getPlannedWorkouts: vi.fn(async () => options.tr ?? [trRide]) };
    return plannedSessionFor(stride as never, completed, { trainerroad, timezone: 'America/Denver' });
  }

  it("doesn't give a TrainerRoad ride the Stride-only ride of the same day", async () => {
    expect(await match({ name: 'Zwift - TrainerRoad: Parker', minutes: 120 })).toBeNull();
    expect(await match({ name: 'Parker', minutes: 120 })).toBeNull();
    // Even when Stride paired the two itself.
    expect(await match({ name: 'Zwift - TrainerRoad: Parker', session: { started_at: '2026-12-13T15:02:56Z' } })).toBeNull();
  });

  it('still matches the Stride ride when that is the one done', async () => {
    expect(await match({ name: 'Zwift - Stride: Endurance Ride' })).toMatchObject({ id: 'act_1' });
  });

  it("takes the Stride session of a workout that's in both plans", async () => {
    const copied = { ...trRide, name: 'Endurance Ride' };
    expect(await match({ name: 'Zwift - TrainerRoad: Endurance Ride', tr: [copied] })).toMatchObject({ id: 'act_1' });
  });

  it('goes by duration when nothing names the workout', async () => {
    expect(await match({ name: 'Morning Ride', minutes: 72 })).toMatchObject({ id: 'act_1' });
    expect(await match({ name: 'Morning Ride', minutes: 118 })).toBeNull();
  });
});
