import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// OAuth tokens live in Redis: keep them in a map.
const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../src/utils/redis.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/redis.js')>();
  type Keys = { accessToken: string; refreshToken: string; refreshLock: string };
  return {
    ...actual,
    getAccessToken: vi.fn(async (keys: Keys) => {
      const value = store.get(keys.accessToken) as { token: string; expiresAt: number } | undefined;
      return value && value.expiresAt - 300_000 > Date.now() ? value : null;
    }),
    getRefreshToken: vi.fn(async (keys: Keys) => (store.get(keys.refreshToken) as never) ?? null),
    getTokenVersion: vi.fn(async (keys: Keys) => (store.get(keys.refreshToken) as { version?: number } | undefined)?.version ?? 0),
    storeTokens: vi.fn(async (keys: Keys, tokens: { accessToken: string; refreshToken: string; expiresAt: number }) => {
      const version = ((store.get(keys.refreshToken) as { version?: number } | undefined)?.version ?? 0) + 1;
      store.set(keys.accessToken, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
      store.set(keys.refreshToken, { token: tokens.refreshToken, version, updatedAt: Date.now() });
      return { success: true, version };
    }),
    invalidateAccessToken: vi.fn(async (keys: Keys) => store.delete(keys.accessToken)),
    acquireTokenLock: vi.fn(async () => true),
    releaseTokenLock: vi.fn(async () => {}),
  };
});

vi.mock('../../src/utils/logger.js', () => ({
  logApiCall: vi.fn(),
  logApiError: vi.fn(),
  logDebug: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

import { StrideClient, strideAnnotationCategory, strideLocal, strideRaceSport, toStrideLocal } from '../../src/clients/stride.js';
import { StrideApiError } from '../../src/errors/index.js';
import { logApiError } from '../../src/utils/logger.js';

const API = 'https://api.stride.is/v1';
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ status, code, title: code }), { status, headers: { 'Content-Type': 'application/problem+json' } });

describe('Stride local times', () => {
  it('reads Z timestamps as wall-clock time', () => {
    expect(strideLocal('2026-12-14T06:30:00Z')).toBe('2026-12-14T06:30:00');
    expect(strideLocal('2026-12-14T06:30Z')).toBe('2026-12-14T06:30:00');
    expect(strideLocal(undefined)).toBeNull();
    expect(strideLocal('not a time')).toBeNull();
  });

  it('writes local times marked Z, never with an offset', () => {
    expect(toStrideLocal('2026-12-21', '06:30')).toBe('2026-12-21T06:30:00Z');
    expect(toStrideLocal('2026-12-21', '18:05:10')).toBe('2026-12-21T18:05:10Z');
    expect(toStrideLocal('2026-12-21')).toBe('2026-12-21T00:00:00Z');
  });
});

describe('Stride sports and categories', () => {
  it.each([
    ['TRIATHLON_HALF', 'Ironman 70.3 Oceanside', 'Triathlon'],
    [undefined, 'Ironman Montana', 'Triathlon'],
    [undefined, 'Boston Marathon', 'Running'],
    ['RUN_10K', 'Turkey trot', 'Running'],
    [undefined, 'Leadville Gran Fondo', 'Cycling'],
    [undefined, 'Alcatraz swim', 'Swimming'],
    [undefined, 'Team dinner', 'Other'],
  ])('reads %s / %s as %s', (eventType, title, sport) => {
    expect(strideRaceSport(eventType, title)).toBe(sport);
  });

  it.each([
    ['ILLNESS', 'Sick'],
    ['INJURY', 'Injured'],
    ['HOLIDAY', 'Holiday'],
    ['NOTE', 'Note'],
    ['REST_DAY', 'Note'],
  ])('reads %s entries as %s', (type, category) => {
    expect(strideAnnotationCategory(type)).toBe(category);
  });
});

describe('StrideClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const call = (i: number) => {
    const [url, init] = fetchMock.mock.calls[i] as [URL | string, RequestInit];
    return { url: String(url), init, auth: new Headers(init.headers).get('authorization') };
  };

  describe('with a personal access token', () => {
    const client = () => new StrideClient({ accessToken: 'stride_pat_x' });

    it('reads the athlete without their name or email', async () => {
      fetchMock.mockResolvedValueOnce(json({ id: 'usr_1', name: 'A', email: 'a@example.com', timezone: 'America/Denver', has_subscription: true }));

      const athlete = await client().getAthlete();

      expect(athlete).toEqual({ id: 'usr_1', timezone: 'America/Denver', has_subscription: true });
      expect(call(0).url).toBe(`${API}/athlete`);
      expect(call(0).auth).toBe('Bearer stride_pat_x');
    });

    it('lists sessions between two dates', async () => {
      fetchMock.mockResolvedValueOnce(json({ activities: [{ id: 'act_1', planned_at: '2026-12-14T06:30:00Z' }] }));

      expect(await client().listActivities('2026-12-14', '2026-12-20')).toEqual([{ id: 'act_1', planned_at: '2026-12-14T06:30:00Z' }]);
      // Stride leaves out the end day itself, so the next day is the bound.
      expect(call(0).url).toBe(`${API}/athletes/me/activities?start=2026-12-14&end=2026-12-21`);
    });

    it('asks for calendar days with the parts it needs', async () => {
      fetchMock.mockResolvedValueOnce(json({ days: [{ date: '2026-12-14', annotations: [] }] }));

      await client().listDays('2026-12-14', '2026-12-20', ['annotations', 'activities']);

      expect(call(0).url).toBe(`${API}/athletes/me/days?start=2026-12-14&end=2026-12-20&include=annotations%2Cactivities`);
    });

    it('asks for analysis sections', async () => {
      fetchMock.mockResolvedValueOnce(json({ ai_insight: {} }));

      await client().getActivity('act_1', { sections: ['workout_compliance', 'ai_insight'], detail: 'summary' });

      expect(call(0).url).toBe(`${API}/activities/act_1?sections=workout_compliance%2Cai_insight&detail=summary`);
    });

    it('reads a session with its coach comments, from the list of its day', async () => {
      fetchMock.mockResolvedValueOnce(
        json({
          date: '2026-12-27',
          comments_subjective: { coach_comments: [{ body: '  Easy spin after the long run.  ' }, { body: '' }, {}] },
        })
      );
      fetchMock.mockResolvedValueOnce(json({ activities: [{ id: 'act_2' }, { id: 'act_1', name: 'Easy Spin 1h30' }] }));

      expect(await client().getSession('act_1')).toEqual({
        id: 'act_1',
        name: 'Easy Spin 1h30',
        coach_comments: ['Easy spin after the long run.'],
      });
      // Not a summary read: Stride leaves the comments out of those.
      expect(call(0).url).toBe(`${API}/activities/act_1?sections=comments_subjective`);
      expect(call(1).url).toBe(`${API}/athletes/me/activities?start=2026-12-27&end=2026-12-28`);
    });

    it('renames a session', async () => {
      fetchMock.mockResolvedValueOnce(json({ id: 'act_1', name: 'Easy spin' }));

      await client().updateActivity('act_1', { name: 'Easy spin' });

      expect(call(0).init.method).toBe('PATCH');
      expect(JSON.parse(String(call(0).init.body))).toEqual({ name: 'Easy spin' });
    });

    it("returns null, without reporting it, for a session that has no workout", async () => {
      fetchMock.mockResolvedValueOnce(problem(404, 'not_found'));

      expect(await client().getActivityWorkout('act_1')).toBeNull();
      expect(logApiError).not.toHaveBeenCalled();
    });

    it('returns null for a metric with no reading', async () => {
      fetchMock.mockResolvedValueOnce(problem(404, 'not_found'));
      expect(await client().getCurrentMetric('FTP')).toBeNull();

      fetchMock.mockResolvedValueOnce(json({ type: 'FTP', metric: { type: 'FTP', value: 288, source: 'MANUAL' } }));
      expect(await client().getCurrentMetric('FTP')).toEqual({ type: 'FTP', value: 288, source: 'MANUAL' });
      expect(call(1).url).toBe(`${API}/athletes/me/metrics/FTP/current`);
    });

    it('records a metric and sets RPE and feel', async () => {
      fetchMock.mockResolvedValueOnce(json({ type: 'FTP', value: 290 }));
      fetchMock.mockResolvedValueOnce(json({ id: 'act_1', rpe: 6, feel: 4 }));

      await client().createMetric({ type: 'FTP', value: 290 });
      await client().updateActivity('act_1', { rpe: 6, feel: 4 });

      expect(call(0).init.method).toBe('POST');
      expect(JSON.parse(String(call(0).init.body))).toEqual({ type: 'FTP', value: 290 });
      expect(call(1).url).toBe(`${API}/activities/act_1`);
      expect(call(1).init.method).toBe('PATCH');
      expect(JSON.parse(String(call(1).init.body))).toEqual({ rpe: 6, feel: 4 });
    });

    it("throws Garmin-withheld sessions as their own error, without reporting them", async () => {
      fetchMock.mockResolvedValueOnce(problem(403, 'garmin_data_withheld'));

      const error = await client().getActivity('act_1').catch((e) => e);

      expect(error).toBeInstanceOf(StrideApiError);
      expect(error.code).toBe('garmin_data_withheld');
      expect(error.message).toContain('Garmin');
      expect(logApiError).not.toHaveBeenCalled();
    });

    it('reports a lapsed subscription', async () => {
      fetchMock.mockResolvedValueOnce(problem(402, 'subscription_required'));

      const error = await client().listActivities('2026-12-14', '2026-12-20').catch((e) => e);

      expect(error).toMatchObject({ statusCode: 402, category: 'authorization', source: 'stride' });
      expect(error.message).toContain('subscription');
      expect(logApiError).toHaveBeenCalled();
    });

    it("waits out a 429's Retry-After, then tries again", async () => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }));
      fetchMock.mockResolvedValueOnce(json({ activities: [] }));

      const result = client().listActivities('2026-12-14', '2026-12-20');
      await vi.advanceTimersByTimeAsync(2_000);

      expect(await result).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("doesn't wait out a long Retry-After", async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));

      const error = await client().listActivities('2026-12-14', '2026-12-20').catch((e) => e);

      expect(error).toMatchObject({ category: 'rate_limit' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('remembers what the last response said was left of the rate limit, until the window resets', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-14T18:00:00Z'));
      const c = client();
      expect(c.rateBudget()).toBeNull();
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ activities: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'X-RateLimit-Limit': '300', 'X-RateLimit-Remaining': '42', 'X-RateLimit-Reset': '600' },
        })
      );

      await c.listActivities('2026-12-14', '2026-12-20');

      expect(c.rateBudget()).toEqual({ limit: 300, remaining: 42, resetsAt: Date.parse('2026-12-14T18:10:00Z') });
      expect(c.rateBudget(Date.parse('2026-12-14T18:10:00Z'))).toBeNull();
    });

    it("doesn't try to refresh a personal token on a 401", async () => {
      fetchMock.mockResolvedValueOnce(problem(401, 'invalid_token'));

      const error = await client().getAthlete().catch((e) => e);

      expect(error).toMatchObject({ category: 'authentication' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('plan, races and calendar entries', () => {
    const client = () => new StrideClient({ accessToken: 'stride_pat_x' });

    it("turns planned sessions into planned workouts at their wall-clock time in the athlete's timezone", async () => {
      fetchMock.mockResolvedValueOnce(
        json({
          activities: [
            {
              id: 'act_1',
              name: 'Easy Recovery Spin — 30 min',
              type: 'RIDE',
              planned_at: '2026-12-14T09:00:00Z',
              description: 'Easy spin',
              has_workout: true,
              planned_duration_seconds: 1800,
              planned_training_score: 12,
              planned_intensity: 0.48,
            },
            // Completed but never planned: Intervals.icu has it.
            { id: 'act_2', name: 'Lunch run', type: 'RUN', started_at: '2026-12-14T12:00:00Z' },
          ],
        })
      );

      expect(await client().getPlannedWorkouts('2026-12-14', '2026-12-14', 'America/Denver')).toEqual([
        {
          id: 'act_1',
          scheduled_for: '2026-12-14T09:00:00-07:00',
          name: 'Easy Recovery Spin — 30 min',
          description: 'Easy spin',
          expected_tss: 12,
          expected_if: 0.48,
          expected_duration: '0:30:00',
          sport: 'Cycling',
          source: 'stride',
        },
      ]);
    });

    const day = (date: string, annotations: unknown[]) => ({ date, annotations });
    const ironman = { id: 'ann_1', type: 'EVENT', title: 'Ironman Montana', start_date: '2027-08-15T00:00:00Z', end_date: '2027-08-15T00:00:00Z', all_day: true, event_priority: 'A' };
    const oceanside = { id: 'ann_2', type: 'EVENT', title: 'Ironman 70.3 Oceanside', start_date: '2027-04-03T00:00:00Z', end_date: '2027-04-03T00:00:00Z', all_day: true, event_type: 'TRIATHLON_HALF', event_priority: 'B' };
    const trip = { id: 'ann_3', type: 'HOLIDAY', title: 'Portland', start_date: '2027-04-10T00:00:00Z', end_date: '2027-04-12T00:00:00Z', all_day: true };

    it("reads races with Stride's priority, and a triathlon's sport from its name when Stride has no event type", async () => {
      fetchMock.mockResolvedValueOnce(json({ days: [day('2027-08-15', [ironman]), day('2027-04-03', [oceanside]), day('2027-04-10', [trip])] }));

      expect(await client().getRaces('2027-01-01', '2027-12-31', 'America/Denver')).toEqual([
        { scheduled_for: '2027-04-03T00:00:00-06:00', name: 'Ironman 70.3 Oceanside', sport: 'Triathlon', priority: 'B' },
        { scheduled_for: '2027-08-15T00:00:00-06:00', name: 'Ironman Montana', sport: 'Triathlon', priority: 'A' },
      ]);
      expect(call(0).url).toContain('include=annotations');
    });

    it('reads other calendar entries once, though they span several days', async () => {
      fetchMock.mockResolvedValueOnce(
        json({ days: [day('2027-04-10', [trip]), day('2027-04-11', [trip]), day('2027-04-12', [trip, { id: 'ann_4', type: 'NOTE', title: 'Bike fit', start_date: '2027-04-12T00:00:00Z', end_date: '2027-04-12T00:00:00Z', all_day: true }])] })
      );

      expect(await client().getAnnotations('2027-04-10', '2027-04-12')).toEqual([
        { id: 'ann_3', category: 'Holiday', name: 'Portland', start_date: '2027-04-10', end_date: '2027-04-12' },
        { id: 'ann_4', category: 'Note', name: 'Bike fit', start_date: '2027-04-12' },
      ]);
    });

    it('reads long ranges in windows of at most 400 days', async () => {
      fetchMock.mockImplementation(async () => json({ days: [day('2027-04-03', [oceanside])] }));

      const races = await client().getRaces('2026-01-01', '2027-12-31', 'America/Denver');

      const windows = fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams);
      expect(windows.map((p) => [p.get('start'), p.get('end')])).toEqual([
        ['2026-01-01', '2027-02-04'],
        ['2027-02-05', '2027-12-31'],
      ]);
      // An entry seen in two windows is still one race.
      expect(races).toHaveLength(1);
    });

    it('reuses upcoming races for a while', async () => {
      fetchMock.mockResolvedValue(json({ days: [day('2027-04-03', [oceanside])] }));
      const c = client();

      await c.getUpcomingRaces('America/Denver');
      await c.getUpcomingRaces('America/Denver');

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("formats a session's steps with targets from Stride's thresholds", async () => {
      fetchMock.mockImplementation(async (url: URL | string) => {
        const u = String(url);
        if (u.endsWith('/workout')) {
          return json({ activity_id: 'act_1', type: 'RIDE', base: 'FTP_PERCENT', segments: [{ index: 0, name: 'Easy', duration: 1800, duration_unit: 'seconds', low_target: 50, target_unit: 'percent_of_ftp' }] });
        }
        if (u.includes('/metrics/FTP/current')) return json({ type: 'FTP', metric: { type: 'FTP', value: 288 } });
        return problem(404, 'not_found');
      });

      expect(await client().getPlannedSteps('act_1')).toEqual([{ label: 'Easy', duration: '0:30:00', target: '50% FTP (144 W)' }]);
    });

    it('has no steps for a session without a workout', async () => {
      fetchMock.mockResolvedValueOnce(problem(404, 'not_found'));
      expect(await client().getPlannedSteps('act_1')).toBeNull();
    });
  });

  describe('with OAuth tokens in Redis', () => {
    const oauth = { clientId: 'cid', clientSecret: 'secret' };
    const client = () => new StrideClient({ oauth, tokenScope: 'user-2' });

    it("uses the athlete's cached access token, under their scope", async () => {
      store.set('stride:user-2:access_token', { token: 'cached', expiresAt: Date.now() + 3_600_000 });
      fetchMock.mockResolvedValueOnce(json({ id: 'usr_1' }));

      await client().getAthlete();

      expect(call(0).auth).toBe('Bearer cached');
    });

    it('refreshes an expired token with client credentials and saves the new pair', async () => {
      store.set('stride:user-2:refresh_token', { token: 'refresh-1', version: 1, updatedAt: 0 });
      fetchMock.mockResolvedValueOnce(json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }));
      fetchMock.mockResolvedValueOnce(json({ id: 'usr_1' }));

      await client().getAthlete();

      const refresh = call(0);
      expect(refresh.url).toBe('https://api.stride.is/oauth/token');
      expect(refresh.auth).toBe(`Basic ${Buffer.from('cid:secret').toString('base64')}`);
      const body = new URLSearchParams(String(refresh.init.body));
      expect(body.get('grant_type')).toBe('refresh_token');
      expect(body.get('refresh_token')).toBe('refresh-1');
      expect(call(1).auth).toBe('Bearer access-2');
      expect(store.get('stride:user-2:refresh_token')).toMatchObject({ token: 'refresh-2', version: 2 });
    });

    it("keeps the refresh token when Stride doesn't rotate it", async () => {
      store.set('stride:user-2:refresh_token', { token: 'refresh-1', version: 1, updatedAt: 0 });
      fetchMock.mockResolvedValueOnce(json({ access_token: 'access-2', expires_in: 3600 }));
      fetchMock.mockResolvedValueOnce(json({ id: 'usr_1' }));

      await client().getAthlete();

      expect(store.get('stride:user-2:refresh_token')).toMatchObject({ token: 'refresh-1' });
    });

    it('refreshes once on a 401, then retries', async () => {
      store.set('stride:user-2:access_token', { token: 'stale', expiresAt: Date.now() + 3_600_000 });
      store.set('stride:user-2:refresh_token', { token: 'refresh-1', version: 1, updatedAt: 0 });
      fetchMock.mockResolvedValueOnce(problem(401, 'invalid_token'));
      fetchMock.mockResolvedValueOnce(json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }));
      fetchMock.mockResolvedValueOnce(json({ id: 'usr_1' }));

      await client().getAthlete();

      expect(call(0).auth).toBe('Bearer stale');
      expect(call(2).auth).toBe('Bearer access-2');
    });

    it('asks the athlete to reconnect when Stride refuses the refresh token', async () => {
      store.set('stride:user-2:refresh_token', { token: 'revoked', version: 1, updatedAt: 0 });
      fetchMock.mockResolvedValueOnce(json({ error: 'invalid_grant' }, { status: 400 }));

      const error = await client().getAthlete().catch((e) => e);

      expect(error).toBeInstanceOf(StrideApiError);
      expect(error.message).toContain('Connect Stride again');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('asks the athlete to reconnect when no tokens are saved', async () => {
      const error = await client().getAthlete().catch((e) => e);

      expect(error.message).toContain('Connect Stride again');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refreshes only once for concurrent requests', async () => {
      store.set('stride:user-2:refresh_token', { token: 'refresh-1', version: 1, updatedAt: 0 });
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith('/oauth/token')
          ? json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
          : json({ activities: [] })
      );

      const c = client();
      await Promise.all([c.listActivities('2026-12-14', '2026-12-14'), c.listActivities('2026-12-15', '2026-12-15')]);

      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/oauth/token'))).toHaveLength(1);
    });
  });
});
