import { describe, it, expect, afterEach, vi } from 'vitest';
import { parseActivityId, runRoutineNow, type RoutineRunSources } from '../../src/web/routine-run.js';
import type { RoutineTrigger } from '../../src/users/routines.js';

const URL_ = 'https://api.anthropic.com/v1/claude_code/routines/r1/fire';
const ROUTINE = { url: URL_, token: 'rt', trigger: 'activity_uploaded' as RoutineTrigger };
const directory = { intervalsAccessToken: vi.fn(async () => 'tok') };

/** The data sources, with Intervals.icu through `fetch` and Whoop as given. */
function sources(overrides: Partial<RoutineRunSources> = {}): RoutineRunSources {
  return { directory, athleteId: 'i2', whoop: async () => null, ...overrides };
}

/** Run the activity routine for an ID (or the latest, with null). */
const runAnalysisNow = (dir: RoutineRunSources['directory'], _athleteId: string, routine: typeof ROUTINE, id: string | null) =>
  runRoutineNow(sources({ directory: dir }), routine, id);

const activity = (id: string, extra: object = {}) => ({
  id,
  icu_athlete_id: 'i2',
  start_date_local: '2026-12-10T07:00:00',
  start_date: '2026-12-10T14:00:00Z',
  type: 'Ride',
  ...extra,
});

/**
 * Intervals.icu and the routine: `/activity/{id}` answers `byId` (a status
 * for an error), `/activities` answers `list`, the fire URL `fireStatus`.
 */
function stub({
  byId = {},
  list = [],
  fireStatus = 200,
}: { byId?: Record<string, object | number>; list?: object[] | number; fireStatus?: number }) {
  const fired: string[] = [];
  const fetchStub = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === URL_) {
      fired.push(JSON.parse(String(init?.body)).text);
      return fireStatus === 200 ? Response.json({}) : new Response('nope', { status: fireStatus });
    }
    const one = /\/activity\/([^/?]+)$/.exec(new URL(url).pathname);
    if (one) {
      const answer = byId[one[1]] ?? 404;
      return typeof answer === 'number' ? new Response('nope', { status: answer }) : Response.json(answer);
    }
    if (new URL(url).pathname.endsWith('/profile')) {
      return Response.json({ athlete: { id: 'i2', timezone: 'America/Denver' } });
    }
    if (new URL(url).pathname.endsWith('/activities')) {
      return typeof list === 'number' ? new Response('nope', { status: list }) : Response.json(list);
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetchStub);
  return { fired, fetchStub };
}

describe('parseActivityId', () => {
  it('takes an ID or an activity link', () => {
    expect(parseActivityId(' i12345678 ')).toBe('i12345678');
    expect(parseActivityId('I12345678')).toBe('i12345678');
    expect(parseActivityId('17000000001')).toBe('17000000001');
    expect(parseActivityId('https://intervals.icu/activities/i12345678')).toBe('i12345678');
    expect(parseActivityId('https://intervals.icu/activities/i12345678/data?x=1')).toBe('i12345678');
  });

  it('refuses anything else', () => {
    expect(parseActivityId('abc')).toBeNull();
    expect(parseActivityId('https://example.com/activities/i1')).toBeNull();
    expect(parseActivityId('i1/../x')).toBeNull();
  });
});

describe('runRoutineNow', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fires the routine for the given activity', async () => {
    const { fired } = stub({ byId: { i5: activity('i5') } });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'started', activityId: 'i5' });
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatch(/^Intervals\.icu activity i5 was uploaded\.\n\n\{/);
    expect(JSON.parse(fired[0].split('\n\n')[1])).toMatchObject({ trigger: 'activity_uploaded', activity_id: 'i5', sport: 'Cycling' });
  });

  it("tells the routine the time now in the athlete's timezone", async () => {
    // 7:00 PM Sunday in Denver, already Monday in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T02:00:00Z'));
    try {
      const { fired } = stub({ byId: { i5: activity('i5', { elapsed_time: 1800 }) } });
      await runAnalysisNow(directory, 'i2', ROUTINE, 'i5');
      expect(JSON.parse(fired[0].split('\n\n')[1])).toMatchObject({
        start_time: '2026-12-10T07:00:00-07:00',
        end_time: '2026-12-10T07:30:00-07:00',
        current_time: '2026-12-13T19:00:00-07:00',
        timezone: 'America/Denver',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fires the routine for the latest activity when none is given', async () => {
    const { fired } = stub({
      list: [activity('i7'), activity('i6', { start_date_local: '2026-12-09T07:00:00' })],
      byId: { i7: activity('i7') },
    });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, null)).toEqual({ status: 'started', activityId: 'i7' });
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatch(/^Intervals\.icu activity i7 was uploaded\./);
  });

  it('says so when there are no activities', async () => {
    const { fired } = stub({ list: [] });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, null)).toEqual({ status: 'no_activities' });
    expect(fired).toEqual([]);
  });

  it("refuses missing activities and other athletes' activities", async () => {
    const { fired } = stub({ byId: { i8: activity('i8', { icu_athlete_id: 'i999' }) } });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i8')).toEqual({ status: 'not_found', activityId: 'i8' });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i9')).toEqual({ status: 'not_found', activityId: 'i9' });
    expect(fired).toEqual([]);
  });

  it('refuses Strava imports', async () => {
    stub({ byId: { '17000000001': activity('17000000001', { source: 'STRAVA', _note: 'not available' }) } });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, '17000000001')).toEqual({
      status: 'strava',
      activityId: '17000000001',
    });
  });

  it("says an activity it may not read isn't the athlete's, when their own list still works", async () => {
    stub({ byId: { i5: 403 }, list: [activity('i1')] });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'not_found', activityId: 'i5' });
  });

  it("reports lost Intervals.icu access and outages", async () => {
    stub({ byId: { i5: 403 }, list: 403 });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'no_access' });
    expect(await runAnalysisNow({ intervalsAccessToken: async () => null }, 'i2', ROUTINE, 'i5')).toEqual({
      status: 'no_access',
    });
    stub({ byId: { i5: 503 } });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'unreachable' });
  });

  it("separates the routine's refusals from its failures", async () => {
    stub({ byId: { i5: activity('i5') }, fireStatus: 401 });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'rejected', httpStatus: 401 });
    stub({ byId: { i5: activity('i5') }, fireStatus: 503 });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'failed', httpStatus: 503 });
  });

  describe('Whoop routines', () => {
    const sleep = { id: 'sleep-1', cycle_id: 42, end: '2026-12-11T13:30:00.000Z', timezone_offset: '-07:00', nap: false };
    function whoop(latest: object | null = sleep, recovery: object | null = { score_state: 'SCORED' }) {
      return {
        getLatestMainSleep: vi.fn(async () => latest as any),
        getRecoveryForCycle: vi.fn(async () => recovery as any),
      };
    }
    const recoveryRoutine = { ...ROUTINE, trigger: 'whoop_recovery' as RoutineTrigger };
    const sleepRoutine = { ...ROUTINE, trigger: 'whoop_sleep' as RoutineTrigger };

    it('fires a recovery routine for the latest sleep, dated in its own offset', async () => {
      const { fired } = stub({});
      const client = whoop();
      expect(await runRoutineNow(sources({ whoop: async () => client }), recoveryRoutine, null)).toEqual({
        status: 'started_day',
        date: '2026-12-11',
      });
      expect(client.getRecoveryForCycle).toHaveBeenCalledWith(42);
      expect(fired).toHaveLength(1);
      expect(fired[0]).toMatch(/^Whoop scored your recovery for 2026-12-11\./);
      expect(JSON.parse(fired[0].split('\n\n')[1])).toMatchObject({ timezone: 'America/Denver', current_time: expect.stringMatching(/-0[67]:00$/) });
    });

    it('fires a sleep routine without needing the recovery', async () => {
      const { fired } = stub({});
      const client = whoop(sleep, null);
      expect(await runRoutineNow(sources({ whoop: async () => client }), sleepRoutine, null)).toEqual({
        status: 'started_day',
        date: '2026-12-11',
      });
      expect(fired[0]).toMatch(/^Whoop scored your sleep that ended on 2026-12-11\./);
    });

    it('says when Whoop is missing, unscored or down', async () => {
      const { fired } = stub({});
      expect(await runRoutineNow(sources(), recoveryRoutine, null)).toEqual({ status: 'no_whoop' });
      expect(await runRoutineNow(sources({ whoop: async () => whoop(null) }), sleepRoutine, null)).toEqual({ status: 'not_scored' });
      expect(await runRoutineNow(sources({ whoop: async () => whoop(sleep, null) }), recoveryRoutine, null)).toEqual({
        status: 'not_scored',
      });
      const down = { getLatestMainSleep: vi.fn(async () => { throw new Error('Whoop is down'); }), getRecoveryForCycle: vi.fn() };
      expect(await runRoutineNow(sources({ whoop: async () => down as any }), recoveryRoutine, null)).toEqual({
        status: 'whoop_unreachable',
      });
      expect(fired).toEqual([]);
    });
  });
});
