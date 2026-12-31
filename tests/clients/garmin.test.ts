import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/redis.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/redis.js')>()),
  redisGetJson: vi.fn().mockResolvedValue(null),
  redisSetJson: vi.fn().mockResolvedValue(true),
  redisDel: vi.fn().mockResolvedValue(true),
}));

import { GarminClient, trainingEffectLabel, trainingEffectMessage } from '../../src/clients/garmin.js';
import { GarminApiError } from '../../src/errors/index.js';
import { redisDel, redisGetJson, redisSetJson } from '../../src/utils/redis.js';
import { runWithUnitPreferences, METRIC_DEFAULTS } from '../../src/utils/unit-context.js';

const TOKEN_URL = 'https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token';

/** A JWT whose `exp` is `secondsFromNow` ahead; the signature is never checked. */
function jwt(secondsFromNow = 24 * 3600, marker = 'a'): string {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsFromNow, m: marker })).toString('base64url');
  return `header.${payload}.sig`;
}

function text(body: string, status = 200): Response {
  return new Response(body, { status });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const ZWIFT_RIDE = {
  activityId: 111,
  activityName: 'Zwift - TrainerRoad: Geiger',
  startTimeGMT: '2026-11-21 23:01:13',
  activityType: { typeKey: 'virtual_ride' },
  isParent: false,
  aerobicTrainingEffect: 4.999999,
  anaerobicTrainingEffect: 3.0000001,
  trainingEffectLabel: 'VO2MAX',
  aerobicTrainingEffectMessage: 'OVERREACHING_14',
  anaerobicTrainingEffectMessage: 'HIGHLY_IMPROVING_ANAEROBIC_CAPACITY_32',
};

describe('GarminClient', () => {
  const mockFetch = vi.fn();
  let client: GarminClient;

  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch);
    vi.mocked(redisGetJson).mockResolvedValue(null);
    vi.mocked(redisSetJson).mockClear();
    vi.mocked(redisDel).mockClear();
    client = new GarminClient({ apiKey: 'the-key' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  /** Answer the token exchange with `token`, and other requests with `respond`. */
  function route(respond: (url: URL, init: RequestInit) => Response, token = jwt()) {
    mockFetch.mockImplementation(async (url: string, init: RequestInit) =>
      url === TOKEN_URL ? text(token) : respond(new URL(url), init)
    );
  }

  describe('tokens', () => {
    it('exchanges the key once, sends the token as a bearer, and caches it in Redis until an hour before it expires', async () => {
      route(() => json([]));

      await client.getActivities('2026-11-21', '2026-11-21');
      await client.getActivities('2026-11-22', '2026-11-22');

      const exchanges = mockFetch.mock.calls.filter(([url]) => url === TOKEN_URL);
      expect(exchanges).toHaveLength(1);
      expect(exchanges[0][1]).toMatchObject({ method: 'POST', headers: { Authorization: 'ApiKey the-key' } });
      const dataCall = mockFetch.mock.calls.find(([url]) => url !== TOKEN_URL)!;
      expect(dataCall[1].headers.Authorization).toMatch(/^Bearer header\./);

      expect(redisSetJson).toHaveBeenCalledOnce();
      const [key, , ttl] = vi.mocked(redisSetJson).mock.calls[0];
      expect(key).toBe('garmin:access_token');
      expect(ttl).toBeGreaterThan(22 * 3600);
      expect(ttl).toBeLessThanOrEqual(23 * 3600);
    });

    it("namespaces an athlete's token by their scope", async () => {
      route(() => json([]));
      await new GarminClient({ apiKey: 'k', tokenScope: 'user-1' }).getActivities('2026-11-21', '2026-11-21');
      expect(vi.mocked(redisSetJson).mock.calls[0][0]).toBe('garmin:user-1:access_token');
    });

    it("reuses a cached token from Redis, but not one made from a different key", async () => {
      route(() => json([]));
      const other = new GarminClient({ apiKey: 'other-key' });
      // Cache a token as `other` would.
      await other.getActivities('2026-11-21', '2026-11-21');
      const cached = vi.mocked(redisSetJson).mock.calls[0][1];
      vi.mocked(redisGetJson).mockResolvedValue(cached);
      mockFetch.mockClear();

      await other.getActivities('2026-11-21', '2026-11-21');
      expect(mockFetch.mock.calls.filter(([url]) => url === TOKEN_URL)).toHaveLength(0);

      await client.getActivities('2026-11-21', '2026-11-21');
      expect(mockFetch.mock.calls.filter(([url]) => url === TOKEN_URL)).toHaveLength(1);
    });

    it('shares one exchange between concurrent requests', async () => {
      route(() => json([]));
      await Promise.all([client.getActivities('2026-11-21', '2026-11-21'), client.getActivityDetail('1').catch(() => {})]);
      expect(mockFetch.mock.calls.filter(([url]) => url === TOKEN_URL)).toHaveLength(1);
    });

    it('exchanges the key again and retries once when Garmin refuses the token', async () => {
      let calls = 0;
      route(() => (++calls === 1 ? text('', 401) : json([])));

      expect(await client.getActivities('2026-11-21', '2026-11-21')).toEqual([]);
      expect(mockFetch.mock.calls.filter(([url]) => url === TOKEN_URL)).toHaveLength(2);
      expect(redisDel).toHaveBeenCalledWith('garmin:access_token');
    });

    it('says to create a new key when Garmin rejects it', async () => {
      mockFetch.mockResolvedValue(text('', 401));
      const error = await client.getActivities('2026-11-21', '2026-11-21').catch((e) => e);
      expect(error).toBeInstanceOf(GarminApiError);
      expect(error.category).toBe('authentication');
      expect(error.message).toMatch(/Create a new key in Garmin Connect/);
      expect(error.message).toMatch(/GARMIN_PERSONAL_API_KEY/);
    });

    it('treats a network failure as retryable, not a rejected key', async () => {
      mockFetch.mockRejectedValue(new TypeError('fetch failed'));
      await expect(client.getActivities('2026-11-21', '2026-11-22')).rejects.toMatchObject({ category: 'network', isRetryable: true });
    });
  });

  describe('getActivities', () => {
    it('searches a day either side, including multisport legs, and normalizes Training Effect', async () => {
      route(() =>
        json([
          ZWIFT_RIDE,
          { activityId: 200, startTimeGMT: '2026-09-20 14:00:00', activityType: { typeKey: 'multi_sport' }, isParent: true },
          { activityId: 201, startTimeGMT: '2026-09-20 15:02:39', activityType: { typeKey: 'road_biking' }, aerobicTrainingEffect: 4.8 },
          { activityId: 202, startTimeGMT: '2026-09-20 15:00:00', activityType: { typeKey: 'transition_v2' } },
          { activityId: 203, startTimeGMT: '2026-09-20 17:47:11', activityType: { typeKey: 'virtual_run' } },
        ])
      );

      const activities = await client.getActivities('2026-11-21', '2026-11-22');

      const url = new URL(mockFetch.mock.calls.find(([u]) => u !== TOKEN_URL)![0]);
      expect(url.pathname).toBe('/activitylist-service/activities/search/activities');
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        startDate: '2026-11-20',
        endDate: '2026-11-23',
        excludeChildren: 'false',
        start: '0',
        limit: '100',
      });
      expect(activities).toEqual([
        {
          id: '111',
          name: 'Zwift - TrainerRoad: Geiger',
          start_time: '2026-11-21T23:01:13Z',
          activity_type: 'Cycling',
          training_effect: {
            aerobic: 5,
            anaerobic: 3,
            label: 'VO2 Max',
            aerobic_benefit: 'Overreaching',
            anaerobic_benefit: 'Highly improving anaerobic capacity',
          },
        },
        { id: '201', start_time: '2026-09-20T15:02:39Z', activity_type: 'Cycling', training_effect: { aerobic: 4.8 } },
        { id: '203', start_time: '2026-09-20T17:47:11Z', activity_type: 'Running' },
      ]);
    });

    it('counts Concept2 sessions as rowing and skiing', async () => {
      route(() =>
        json([
          { activityId: 1, startTimeGMT: '2026-08-16 00:39:00', activityType: { typeKey: 'indoor_rowing' } },
          { activityId: 2, startTimeGMT: '2026-08-16 01:12:00', activityType: { typeKey: 'cross_country_indoor_skiing' } },
        ])
      );
      const activities = await client.getActivities('2026-08-15', '2026-08-15');
      expect(activities.map((a) => a.activity_type)).toEqual(['Rowing', 'Skiing']);
    });

    it('pages until a short page', async () => {
      const page = (n: number, from: number) =>
        Array.from({ length: n }, (_, i) => ({ activityId: from + i, startTimeGMT: '2026-11-21 10:00:00', activityType: { typeKey: 'running' } }));
      route((url) => json(url.searchParams.get('start') === '0' ? page(100, 0) : page(3, 100)));

      expect(await client.getActivities('2026-01-01', '2026-11-21')).toHaveLength(103);
    });
  });

  describe('getActivityDetail', () => {
    it("formats stamina, step speed loss and impact load in the athlete's units", async () => {
      route(() =>
        json({
          summaryDTO: {
            beginPotentialStamina: 100,
            endPotentialStamina: 76,
            minAvailableStamina: 76,
            stepSpeedLossPercent: 4.56,
            impactLoad: 9430,
          },
        })
      );
      const detail = await runWithUnitPreferences(METRIC_DEFAULTS, () => client.getActivityDetail('25312155623'));
      expect(detail).toEqual({
        stamina: { start: '100%', end: '76%', min: '76%' },
        step_speed_loss: '4.6%',
        impact_load: '9.4 km',
      });
    });

    it('leaves out what the device did not record', async () => {
      route(() => json({ summaryDTO: { averageHR: 140 } }));
      expect(await client.getActivityDetail('1')).toEqual({});
    });
  });

  describe('getLatestVO2max', () => {
    it("returns each sport's most recent estimate over the past year", async () => {
      route(() =>
        json([
          { generic: { calendarDate: '2026-11-23', vo2MaxPreciseValue: 49.9 }, cycling: null },
          { generic: null, cycling: { calendarDate: '2026-12-11', vo2MaxPreciseValue: 51 } },
          { generic: { calendarDate: '2026-12-06', vo2MaxPreciseValue: 50.6 }, cycling: null },
          { generic: null, cycling: { calendarDate: '2026-12-02', vo2MaxPreciseValue: 52 } },
        ])
      );

      expect(await client.getLatestVO2max('2026-12-13')).toEqual({
        running: { value: '50.6 mL/kg/min', date: '2026-12-06' },
        cycling: { value: '51.0 mL/kg/min', date: '2026-12-11' },
      });
      const url = mockFetch.mock.calls.find(([u]) => u !== TOKEN_URL)![0];
      expect(url).toContain('/metrics-service/metrics/maxmet/daily/2025-12-14/2026-12-13');
    });

    it('is empty when Garmin has no estimate', async () => {
      route(() => json([]));
      expect(await client.getLatestVO2max('2026-12-13')).toEqual({});
    });
  });
});

describe('Training Effect wording', () => {
  it.each([
    ['AEROBIC_BASE', 'Aerobic Base'],
    ['LACTATE_THRESHOLD', 'Lactate Threshold'],
    ['VO2MAX', 'VO2 Max'],
    ['ANAEROBIC_CAPACITY', 'Anaerobic Capacity'],
  ])('labels %s as %s', (raw, label) => {
    expect(trainingEffectLabel(raw)).toBe(label);
  });

  it.each([
    ['HIGHLY_IMPACTING_TEMPO_23', 'Highly impacting tempo'],
    ['NO_ANAEROBIC_BENEFIT_0', 'No anaerobic benefit'],
    ['IMPROVING_VO2_MAX_11', 'Improving VO2 max'],
  ])('reads %s as %s', (raw, message) => {
    expect(trainingEffectMessage(raw)).toBe(message);
  });
});
