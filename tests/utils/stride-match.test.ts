import { describe, it, expect } from 'vitest';
import type { StrideActivity } from '../../src/clients/stride.js';
import { findPlannedSession, findStrideRecording, type ActivityToMatch } from '../../src/utils/stride-match.js';

// A ride at 3:02 PM local, wherever the athlete was. Stride's times are local wall-clock times marked Z.
const ride: ActivityToMatch = { start_time: '2026-12-13T15:02:56-07:00', activity_type: 'Cycling', name: 'Zwift - Stride: Over-unders' };

const session = (overrides: Partial<StrideActivity>): StrideActivity => ({ id: 'act_x', type: 'RIDE', ...overrides });

describe('findStrideRecording', () => {
  it("finds Stride's recording that started within a few minutes, by local wall-clock time", () => {
    const recorded = session({ id: 'act_1', started_at: '2026-12-13T15:03:30Z' });
    expect(findStrideRecording(ride, [session({ id: 'act_0', started_at: '2026-12-13T09:00:00Z' }), recorded])).toBe(recorded);
  });

  it('ignores recordings of another sport or too far apart', () => {
    expect(
      findStrideRecording(ride, [
        session({ type: 'RUN', started_at: '2026-12-13T15:02:56Z' }),
        session({ started_at: '2026-12-13T15:20:00Z' }),
      ])
    ).toBeNull();
  });

  it("matches while travelling, on the clock where the ride took place, not the athlete's home clock", () => {
    // Home is Denver; the ride was at 7:00 AM in Hawaii, 10:00 AM in Denver.
    const inHawaii: ActivityToMatch = { ...ride, start_time: '2026-12-13T10:00:00-07:00', local_start_time: '2026-12-13T07:00:00-10:00' };
    const recorded = session({ started_at: '2026-12-13T07:01:00Z' });
    expect(findStrideRecording(inHawaii, [recorded])).toBe(recorded);
    // Matching on the home clock alone missed it by three hours.
    expect(findStrideRecording({ ...inHawaii, local_start_time: undefined }, [recorded])).toBeNull();
  });

  it('finds the planned session on the local date while travelling, not the home date', () => {
    // 11 PM in Tokyo on the 13th is already the 14th at home in Denver.
    const inTokyo: ActivityToMatch = { ...ride, start_time: '2026-12-14T07:00:00-07:00', local_start_time: '2026-12-13T23:00:00+09:00' };
    const planned = session({ id: 'act_p', planned_at: '2026-12-13T22:30:00Z' });
    expect(findPlannedSession(inTokyo, [planned])).toBe(planned);
  });
});

describe('findPlannedSession', () => {
  it("takes the planned session Stride paired with the recording", () => {
    const paired = session({ id: 'act_1', planned_at: '2026-12-13T06:00:00Z', started_at: '2026-12-13T15:02:56Z' });
    const other = session({ id: 'act_2', planned_at: '2026-12-13T15:00:00Z' });
    expect(findPlannedSession(ride, [other, paired])).toBe(paired);
  });

  it("has no plan for a recording Stride holds that wasn't planned", () => {
    const unplanned = session({ started_at: '2026-12-13T15:02:56Z' });
    expect(findPlannedSession(ride, [unplanned, session({ planned_at: '2026-12-13T15:00:00Z', started_at: '2026-12-13T09:00:00Z' })])).toBeNull();
  });

  it("otherwise takes the open planned session that day, by name, then closest in time", () => {
    const morning = session({ id: 'act_1', name: 'Endurance', planned_at: '2026-12-13T07:00:00Z' });
    const afternoon = session({ id: 'act_2', name: 'Tempo', planned_at: '2026-12-13T16:00:00Z' });
    expect(findPlannedSession(ride, [morning, afternoon])).toBe(afternoon);

    const named = session({ id: 'act_3', name: 'Over-unders', planned_at: '2026-12-13T06:00:00Z' });
    expect(findPlannedSession(ride, [morning, afternoon, named])).toBe(named);
  });

  it('takes a planned session Garmin recorded, which Stride shows only as its plan', () => {
    const withheld = session({ planned_at: '2026-12-13T15:00:00Z', started_at: '2026-12-13T15:02:00Z', recording_withheld: true });
    // Stride's own pairing wins when it can be seen; a withheld one is the same session.
    expect(findPlannedSession(ride, [withheld])).toBe(withheld);
    const planOnly = session({ planned_at: '2026-12-13T15:00:00Z', recording_withheld: true });
    expect(findPlannedSession(ride, [planOnly])).toBe(planOnly);
  });

  it('skips sessions on another day, of another sport, or completed by another recording', () => {
    expect(
      findPlannedSession(ride, [
        session({ planned_at: '2026-12-14T15:00:00Z' }),
        session({ type: 'RUN', planned_at: '2026-12-13T15:00:00Z' }),
        session({ planned_at: '2026-12-13T07:00:00Z', started_at: '2026-12-13T07:05:00Z' }),
      ])
    ).toBeNull();
  });
});
