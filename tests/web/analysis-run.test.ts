import { describe, it, expect, afterEach, vi } from 'vitest';
import { parseActivityId, runAnalysisNow } from '../../src/web/analysis-run.js';

const ROUTINE = { url: 'https://api.anthropic.com/v1/claude_code/routines/r1/fire', token: 'rt' };
const directory = { intervalsAccessToken: vi.fn(async () => 'tok') };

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
}: { byId?: Record<string, object | number>; list?: object[]; fireStatus?: number }) {
  const fired: string[] = [];
  const fetchStub = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === ROUTINE.url) {
      fired.push(JSON.parse(String(init?.body)).text);
      return fireStatus === 200 ? Response.json({}) : new Response('nope', { status: fireStatus });
    }
    const one = /\/activity\/([^/?]+)$/.exec(new URL(url).pathname);
    if (one) {
      const answer = byId[one[1]] ?? 404;
      return typeof answer === 'number' ? new Response('nope', { status: answer }) : Response.json(answer);
    }
    if (new URL(url).pathname.endsWith('/activities')) return Response.json(list);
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

describe('runAnalysisNow', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fires the routine for the given activity', async () => {
    const { fired } = stub({ byId: { i5: activity('i5') } });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, 'i5')).toEqual({ status: 'started', activityId: 'i5' });
    expect(fired).toEqual(['Analyze Intervals.icu activity i5.']);
  });

  it('fires the routine for the latest activity when none is given', async () => {
    const { fired } = stub({ list: [activity('i7'), activity('i6', { start_date_local: '2026-12-09T07:00:00' })] });
    expect(await runAnalysisNow(directory, 'i2', ROUTINE, null)).toEqual({ status: 'started', activityId: 'i7' });
    expect(fired).toEqual(['Analyze Intervals.icu activity i7.']);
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

  it("reports lost Intervals.icu access and outages", async () => {
    stub({ byId: { i5: 403 } });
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
});
