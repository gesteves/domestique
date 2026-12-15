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

import { StrideClient, strideLocal, toStrideLocal } from '../../src/clients/stride.js';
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
      expect(call(0).url).toBe(`${API}/athletes/me/activities?start=2026-12-14&end=2026-12-20`);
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

    it("doesn't try to refresh a personal token on a 401", async () => {
      fetchMock.mockResolvedValueOnce(problem(401, 'invalid_token'));

      const error = await client().getAthlete().catch((e) => e);

      expect(error).toMatchObject({ category: 'authentication' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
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
