import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WhoopClient } from '../../src/clients/whoop.js';

/**
 * Create a mock Headers object for fetch responses
 */
function createMockHeaders(headers: Record<string, string> = {}): Headers {
  return {
    get: (name: string) => headers[name] ?? null,
    has: (name: string) => name in headers,
    entries: () => Object.entries(headers)[Symbol.iterator](),
    keys: () => Object.keys(headers)[Symbol.iterator](),
    values: () => Object.values(headers)[Symbol.iterator](),
    forEach: (callback: (value: string, key: string) => void) => {
      Object.entries(headers).forEach(([key, value]) => callback(value, key));
    },
    append: () => {},
    delete: () => {},
    set: () => {},
    getSetCookie: () => [],
  } as unknown as Headers;
}

/**
 * Create a mock OK response with optional rate limit headers
 */
function createMockOkResponse<T>(data: T, rateLimitRemaining = 99, rateLimitReset = 60): Partial<Response> {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
    headers: createMockHeaders({
      'X-RateLimit-Remaining': String(rateLimitRemaining),
      'X-RateLimit-Reset': String(rateLimitReset),
    }),
  };
}

// Mock the redis module
vi.mock('../../src/utils/redis.js', () => ({
  getWhoopAccessToken: vi.fn().mockResolvedValue(null),
  getWhoopRefreshToken: vi.fn().mockResolvedValue(null),
  storeWhoopTokens: vi.fn().mockResolvedValue({ success: true, version: 1 }),
  acquireRefreshLock: vi.fn().mockResolvedValue(true),
  releaseRefreshLock: vi.fn().mockResolvedValue(undefined),
  invalidateWhoopAccessToken: vi.fn().mockResolvedValue(true),
  getRefreshTokenVersion: vi.fn().mockResolvedValue(0),
  // Small so lock-wait loops in tests finish quickly.
  LOCK_TTL_SECONDS: 3,
}));

import {
  getWhoopAccessToken,
  getWhoopRefreshToken,
  storeWhoopTokens,
  acquireRefreshLock,
  releaseRefreshLock,
  invalidateWhoopAccessToken,
  getRefreshTokenVersion,
} from '../../src/utils/redis.js';

describe('WhoopClient', () => {
  let client: WhoopClient;
  const mockFetch = vi.fn();

  const defaultConfig = {
    accessToken: 'test-access-token',
    refreshToken: 'test-refresh-token',
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
  };

  beforeEach(() => {
    client = new WhoopClient(defaultConfig);
    // Set token expiry to far in the future to avoid refresh
    (client as any).tokens.tokenExpiresAt = Date.now() + 3600000;
    vi.stubGlobal('fetch', mockFetch);

    // Reset redis mocks
    vi.mocked(getWhoopAccessToken).mockResolvedValue(null);
    vi.mocked(getWhoopRefreshToken).mockResolvedValue(null);
    vi.mocked(storeWhoopTokens).mockResolvedValue({ success: true, version: 1 });
    vi.mocked(acquireRefreshLock).mockResolvedValue(true);
    vi.mocked(releaseRefreshLock).mockResolvedValue(undefined);
    vi.mocked(invalidateWhoopAccessToken).mockResolvedValue(true);
    vi.mocked(getRefreshTokenVersion).mockResolvedValue(0);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  describe('getRecoveries', () => {
    // Whoop data follows: cycle → sleep → recovery chain
    const mockCycles = {
      records: [
        {
          id: 1,
          user_id: 1,
          created_at: '2024-12-15T00:00:00Z',
          updated_at: '2024-12-15T08:00:00Z',
          start: '2024-12-14T20:00:00Z',
          end: '2024-12-15T20:00:00Z',
          timezone_offset: '-05:00',
          score_state: 'SCORED',
          score: {
            strain: 10.5,
            kilojoule: 8000,
            average_heart_rate: 65,
            max_heart_rate: 120,
          },
        },
      ],
    };

    const mockSleeps = {
      records: [
        {
          id: 101,
          cycle_id: 1, // Links to cycle
          user_id: 1,
          created_at: '2024-12-15T06:00:00Z',
          updated_at: '2024-12-15T06:00:00Z',
          start: '2024-12-14T22:00:00Z',
          end: '2024-12-15T06:00:00Z',
          timezone_offset: '-05:00',
          nap: false,
          score_state: 'SCORED',
          score: {
            stage_summary: {
              total_in_bed_time_milli: 28800000,
              total_awake_time_milli: 1800000,
              total_no_data_time_milli: 0,
              total_light_sleep_time_milli: 10800000,
              total_slow_wave_sleep_time_milli: 7200000,
              total_rem_sleep_time_milli: 9000000,
              sleep_cycle_count: 4,
              disturbance_count: 2,
            },
            sleep_needed: {
              baseline_milli: 28800000,
              need_from_sleep_debt_milli: 0,
              need_from_recent_strain_milli: 1800000,
              need_from_recent_nap_milli: 0,
            },
            respiratory_rate: 15.5,
            sleep_performance_percentage: 95,
            sleep_consistency_percentage: 88,
            sleep_efficiency_percentage: 92.3,
          },
        },
      ],
    };

    const mockRecoveries = {
      records: [
        {
          cycle_id: 1,
          sleep_id: 101, // Links to sleep
          user_id: 1,
          created_at: '2024-12-15T08:00:00Z',
          updated_at: '2024-12-15T08:00:00Z',
          score_state: 'SCORED',
          score: {
            user_calibrating: false,
            recovery_score: 85,
            resting_heart_rate: 55,
            hrv_rmssd_milli: 65,
            spo2_percentage: 96.5,
            skin_temp_celsius: 33.2,
          },
        },
      ],
    };

    it('follows next_token on the cycle, sleep and recovery collections', async () => {
      // Two days, each endpoint split across two pages (Whoop's default page is only 10).
      const shift = <T extends { id: number }>(r: T, id: number, extra: object) => ({ ...r, id, ...extra });
      const cycle2 = shift(mockCycles.records[0], 2, { start: '2024-12-15T20:00:00Z', end: '2024-12-16T20:00:00Z' });
      const sleep2 = shift(mockSleeps.records[0], 102, { cycle_id: 2, start: '2024-12-15T22:00:00Z', end: '2024-12-16T06:00:00Z' });
      const recovery2 = { ...mockRecoveries.records[0], cycle_id: 2, sleep_id: 102, created_at: '2024-12-16T08:00:00Z' };
      const ok = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });
      mockFetch.mockImplementation(async (input: string) => {
        const url = new URL(input);
        const paged = url.searchParams.has('nextToken');
        if (url.pathname.endsWith('/cycle')) return ok(paged ? { records: [cycle2] } : { ...mockCycles, next_token: 'c2' });
        if (url.pathname.endsWith('/activity/sleep')) return ok(paged ? { records: [sleep2] } : { ...mockSleeps, next_token: 's2' });
        return ok(paged ? { records: [recovery2] } : { ...mockRecoveries, next_token: 'r2' });
      });

      const result = await client.getRecoveries('2024-12-15', '2024-12-16');

      expect(result.map((r) => r.date).sort()).toEqual(['2024-12-15', '2024-12-16']);
      expect(mockFetch).toHaveBeenCalledTimes(6);
      for (const [input] of mockFetch.mock.calls) expect(new URL(input).searchParams.get('limit')).toBe('25');
    });

    it('leaves sleep performance out when Whoop did not score it, rather than reporting 0%', async () => {
      const { sleep_performance_percentage: _omit, ...score } = mockSleeps.records[0].score;
      const sleeps = { records: [{ ...mockSleeps.records[0], score }] };
      const ok = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });
      mockFetch.mockResolvedValueOnce(ok(mockCycles)).mockResolvedValueOnce(ok(sleeps)).mockResolvedValueOnce(ok(mockRecoveries));

      const [entry] = await client.getRecoveries('2024-12-15', '2024-12-15');

      expect(entry.sleep.sleep_performance).toBeUndefined();
      expect(entry.sleep.sleep_performance_level).toBeUndefined();
      expect(entry.sleep.sleep_performance_level_description).toBeUndefined();
    });

    it('should fetch and transform recovery data following cycle → sleep → recovery chain', async () => {
      // getRecoveries fetches cycles, sleeps, and recoveries in parallel
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSleeps),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockRecoveries),
        });

      const result = await client.getRecoveries('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      // Date
      expect(result[0].date).toBe('2024-12-15');
      // Recovery metrics (nested under recovery)
      expect(result[0].recovery.recovery_score).toBe('85%');
      expect(result[0].recovery.hrv_rmssd).toBe('65 ms');
      expect(result[0].recovery.resting_heart_rate).toBe('55 bpm');
      expect(result[0].recovery.spo2).toBe('96.5%');
      expect(result[0].recovery.skin_temp).toBe('33.2 °C');
      expect(result[0].recovery.recovery_level).toBe('Sufficient');
      // Sleep performance metrics (nested under sleep)
      expect(result[0].sleep.sleep_performance).toBe('95%');
      expect(result[0].sleep.sleep_consistency).toBe('88%');
      expect(result[0].sleep.sleep_efficiency).toBe('92%');
      // Sleep summary (nested)
      expect(result[0].sleep.sleep_summary.total_in_bed_time).toBe('8:00:00'); // 28800000 ms
      expect(result[0].sleep.sleep_summary.total_awake_time).toBe('0:30:00'); // 1800000 ms
      expect(result[0].sleep.sleep_summary.total_light_sleep_time).toBe('3:00:00'); // 10800000 ms
      expect(result[0].sleep.sleep_summary.total_slow_wave_sleep_time).toBe('2:00:00'); // 7200000 ms
      expect(result[0].sleep.sleep_summary.total_rem_sleep_time).toBe('2:30:00'); // 9000000 ms
      expect(result[0].sleep.sleep_summary.total_restorative_sleep).toBe('4:30:00'); // 7200000 + 9000000 = 16200000 ms
      expect(result[0].sleep.sleep_summary.sleep_cycle_count).toBe(4);
      expect(result[0].sleep.sleep_summary.disturbance_count).toBe(2);
      // Sleep needed (nested)
      expect(result[0].sleep.sleep_needed.baseline).toBe('8:00:00'); // 28800000 ms
      expect(result[0].sleep.sleep_needed.need_from_recent_strain).toBe('0:30:00'); // 1800000 ms
      expect(result[0].sleep.respiratory_rate).toBe('15.5 breaths/min');
      // Sleep start/end times (converted to ISO 8601 in user's timezone with offset, which defaults to UTC in tests)
      expect(result[0].sleep.sleep_start).toBeDefined();
      expect(result[0].sleep.sleep_end).toBeDefined();
      // The mock data has start: '2024-12-14T22:00:00Z' and end: '2024-12-15T06:00:00Z'
      // In UTC timezone, these should be formatted as ISO 8601 with Z suffix: YYYY-MM-DDTHH:mm:ssZ
      expect(result[0].sleep.sleep_start).toBe('2024-12-14T22:00:00Z');
      expect(result[0].sleep.sleep_end).toBe('2024-12-15T06:00:00Z');
    });

    it('labels the entry with the local date, not the UTC date of created_at', async () => {
      // 2024-12-14T20:00Z is 07:00 on Dec 15 in Sydney (AEDT, UTC+11).
      const sydneyRecoveries = {
        records: [{ ...mockRecoveries.records[0], created_at: '2024-12-14T20:00:00Z' }],
      };
      client.setTimezoneGetter(async () => 'Australia/Sydney');
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockCycles) })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockSleeps) })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(sydneyRecoveries) });

      const result = await client.getRecoveries('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].date).toBe('2024-12-15');
    });

    it('should include authorization header', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      await client.getRecoveries('2024-12-15', '2024-12-15');

      const callOptions = mockFetch.mock.calls[0][1] as RequestInit;
      const auth = (callOptions.headers as Record<string, string>).Authorization;
      expect(auth).toBe('Bearer test-access-token');
    });

    it('should filter out unscored cycles', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [
              { ...mockCycles.records[0], score_state: 'PENDING' },
              mockCycles.records[0],
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSleeps),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockRecoveries),
        });

      const result = await client.getRecoveries('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
    });

    it('should include scored naps in sleep data', async () => {
      const mockSleepsWithNaps = {
        records: [
          ...mockSleeps.records,
          {
            id: 102,
            cycle_id: 1, // Same cycle as main sleep
            user_id: 1,
            created_at: '2024-12-15T18:00:00Z',
            updated_at: '2024-12-15T18:30:00Z',
            start: '2024-12-15T14:00:00Z',
            end: '2024-12-15T14:30:00Z',
            timezone_offset: '-05:00',
            nap: true,
            score_state: 'SCORED',
            score: {
              stage_summary: {
                total_in_bed_time_milli: 1800000, // 30 minutes
                total_awake_time_milli: 300000,
                total_no_data_time_milli: 0,
                total_light_sleep_time_milli: 600000,
                total_slow_wave_sleep_time_milli: 900000,
                total_rem_sleep_time_milli: 0,
                sleep_cycle_count: 0,
                disturbance_count: 0,
              },
              sleep_needed: {
                baseline_milli: 28800000,
                need_from_sleep_debt_milli: 0,
                need_from_recent_strain_milli: 0,
                need_from_recent_nap_milli: 0,
              },
              respiratory_rate: 16.5,
              sleep_performance_percentage: 10,
              sleep_consistency_percentage: 50,
              sleep_efficiency_percentage: 83,
            },
          },
        ],
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSleepsWithNaps),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockRecoveries),
        });

      const result = await client.getRecoveries('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      // Naps should be included in the sleep data
      expect(result[0].sleep.naps).toBeDefined();
      expect(result[0].sleep.naps).toHaveLength(1);
      // Verify nap data
      const nap = result[0].sleep.naps![0];
      expect(nap.nap_summary.total_in_bed_time).toBe('0:30:00'); // 30 minutes
      expect(nap.nap_summary.total_slow_wave_sleep_time).toBe('0:15:00'); // 15 minutes
      expect(nap.respiratory_rate).toBe('16.5 breaths/min');
      expect(nap.nap_start).toBeDefined();
      expect(nap.nap_end).toBeDefined();
    });

    it('should not include unscored naps', async () => {
      const mockSleepsWithUnscoredNap = {
        records: [
          ...mockSleeps.records,
          {
            id: 103,
            cycle_id: 1,
            user_id: 1,
            created_at: '2024-12-15T18:00:00Z',
            updated_at: '2024-12-15T18:30:00Z',
            start: '2024-12-15T14:00:00Z',
            end: '2024-12-15T14:30:00Z',
            timezone_offset: '-05:00',
            nap: true,
            score_state: 'PENDING_SCORE', // Not scored
            score: {
              stage_summary: {
                total_in_bed_time_milli: 1800000,
                total_awake_time_milli: 0,
                total_no_data_time_milli: 0,
                total_light_sleep_time_milli: 0,
                total_slow_wave_sleep_time_milli: 0,
                total_rem_sleep_time_milli: 0,
                sleep_cycle_count: 0,
                disturbance_count: 0,
              },
              sleep_needed: {
                baseline_milli: 0,
                need_from_sleep_debt_milli: 0,
                need_from_recent_strain_milli: 0,
                need_from_recent_nap_milli: 0,
              },
            },
          },
        ],
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSleepsWithUnscoredNap),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockRecoveries),
        });

      const result = await client.getRecoveries('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      // No naps should be included since the only nap is unscored
      expect(result[0].sleep.naps).toBeUndefined();
    });
  });

  describe('getTodayRecovery', () => {
    /** Midnight UTC, the timezone these tests default to: a cycle that covers today. */
    const startOfToday = () => `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
    const reply = (records: unknown[]) => ({ ok: true, json: () => Promise.resolve({ records }) });
    const cycle = (id: number, start: string) => ({
      id, user_id: 1, created_at: start, start, score_state: 'SCORED',
      score: { strain: 10, kilojoule: 8000, average_heart_rate: 65, max_heart_rate: 120 },
    });
    const sleepFor = (cycleId: number, start: string) => ({
      id: 100 + cycleId, cycle_id: cycleId, user_id: 1, created_at: start, updated_at: start, start,
      end: new Date(Date.parse(start) + 7 * 3600_000).toISOString(),
      timezone_offset: '+00:00', nap: false, score_state: 'SCORED',
      score: {
        stage_summary: {
          total_in_bed_time_milli: 25200000, total_awake_time_milli: 0, total_no_data_time_milli: 0,
          total_light_sleep_time_milli: 10800000, total_slow_wave_sleep_time_milli: 7200000,
          total_rem_sleep_time_milli: 7200000, sleep_cycle_count: 4, disturbance_count: 2,
        },
        sleep_needed: {
          baseline_milli: 28800000, need_from_sleep_debt_milli: 0, need_from_recent_strain_milli: 0, need_from_recent_nap_milli: 0,
        },
        sleep_performance_percentage: 88,
      },
    });
    const recoveryFor = (cycleId: number, scoreState = 'SCORED') => ({
      cycle_id: cycleId, sleep_id: 100 + cycleId, user_id: 1, created_at: new Date().toISOString(), score_state: scoreState,
      ...(scoreState === 'SCORED' ? { score: { recovery_score: 75, resting_heart_rate: 52, hrv_rmssd_milli: 70 } } : {}),
    });
    const dayBefore = (iso: string) => new Date(Date.parse(iso) - 24 * 3600_000).toISOString();

    it('returns the sleep while its recovery is still being scored', async () => {
      const today = startOfToday();
      mockFetch
        .mockResolvedValueOnce(reply([cycle(2, today), cycle(1, dayBefore(today))]))
        .mockResolvedValueOnce(reply([sleepFor(2, today), sleepFor(1, dayBefore(today))]))
        .mockResolvedValueOnce(reply([recoveryFor(2, 'PENDING_SCORE'), recoveryFor(1)]));

      const result = await client.getTodayRecovery();

      expect(result.sleep?.sleep_performance).toBe('88%');
      expect(result.recovery).toBeNull();
    });

    it("never gives yesterday's sleep and recovery as today's", async () => {
      const yesterday = dayBefore(startOfToday());
      mockFetch
        .mockResolvedValueOnce(reply([cycle(1, yesterday)]))
        .mockResolvedValueOnce(reply([sleepFor(1, yesterday)]))
        .mockResolvedValueOnce(reply([recoveryFor(1)]));

      expect(await client.getTodayRecovery()).toEqual({ sleep: null, recovery: null });
    });

    it('should return sleep and recovery for most recent scored cycle', async () => {
      // getTodayRecovery fetches cycles, sleeps, recoveries without date filter
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [{
              id: 1,
              user_id: 1,
              created_at: new Date().toISOString(),
              start: startOfToday(),
              score_state: 'SCORED',
              score: { strain: 10, kilojoule: 8000, average_heart_rate: 65, max_heart_rate: 120 },
            }],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [{
              id: 101,
              cycle_id: 1,
              user_id: 1,
              created_at: '2024-12-15T08:00:00Z',
              updated_at: '2024-12-15T08:00:00Z',
              start: '2024-12-14T22:00:00Z',
              end: '2024-12-15T06:00:00Z',
              timezone_offset: '-05:00',
              nap: false,
              score_state: 'SCORED',
              score: {
                stage_summary: {
                  total_in_bed_time_milli: 28800000,
                  total_awake_time_milli: 0,
                  total_no_data_time_milli: 0,
                  total_light_sleep_time_milli: 10800000,
                  total_slow_wave_sleep_time_milli: 7200000,
                  total_rem_sleep_time_milli: 9000000,
                  sleep_cycle_count: 4,
                  disturbance_count: 2,
                },
                sleep_needed: {
                  baseline_milli: 28800000,
                  need_from_sleep_debt_milli: 0,
                  need_from_recent_strain_milli: 0,
                  need_from_recent_nap_milli: 0,
                },
                sleep_performance_percentage: 95,
              },
            }],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [{
              cycle_id: 1,
              sleep_id: 101,
              user_id: 1,
              created_at: new Date().toISOString(),
              score_state: 'SCORED',
              score: {
                recovery_score: 75,
                resting_heart_rate: 52,
                hrv_rmssd_milli: 70,
              },
            }],
          }),
        });

      const result = await client.getTodayRecovery();

      // Returns { sleep, recovery } object
      expect(result.recovery?.recovery_score).toBe('75%');
      expect(result.sleep?.sleep_performance).toBe('95%');
      expect(result.sleep?.sleep_summary.total_in_bed_time).toBe('8:00:00');
      // Verify sleep start/end times are populated
      expect(result.sleep?.sleep_start).toBeDefined();
      expect(result.sleep?.sleep_end).toBeDefined();
    });

    it('should return null sleep and recovery when no scored cycle', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      const result = await client.getTodayRecovery();

      expect(result.sleep).toBeNull();
      expect(result.recovery).toBeNull();
    });

    it('should include scored naps in sleep data', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [{
              id: 1,
              user_id: 1,
              created_at: new Date().toISOString(),
              start: startOfToday(),
              score_state: 'SCORED',
              score: { strain: 10, kilojoule: 8000, average_heart_rate: 65, max_heart_rate: 120 },
            }],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [
              {
                id: 101,
                cycle_id: 1,
                user_id: 1,
                created_at: '2024-12-15T08:00:00Z',
                updated_at: '2024-12-15T08:00:00Z',
                start: '2024-12-14T22:00:00Z',
                end: '2024-12-15T06:00:00Z',
                timezone_offset: '-05:00',
                nap: false,
                score_state: 'SCORED',
                score: {
                  stage_summary: {
                    total_in_bed_time_milli: 28800000,
                    total_awake_time_milli: 0,
                    total_no_data_time_milli: 0,
                    total_light_sleep_time_milli: 10800000,
                    total_slow_wave_sleep_time_milli: 7200000,
                    total_rem_sleep_time_milli: 9000000,
                    sleep_cycle_count: 4,
                    disturbance_count: 2,
                  },
                  sleep_needed: {
                    baseline_milli: 28800000,
                    need_from_sleep_debt_milli: 0,
                    need_from_recent_strain_milli: 0,
                    need_from_recent_nap_milli: 0,
                  },
                  sleep_performance_percentage: 95,
                },
              },
              {
                id: 102,
                cycle_id: 1,
                user_id: 1,
                created_at: '2024-12-15T16:00:00Z',
                updated_at: '2024-12-15T16:30:00Z',
                start: '2024-12-15T15:00:00Z',
                end: '2024-12-15T15:25:00Z',
                timezone_offset: '-05:00',
                nap: true,
                score_state: 'SCORED',
                score: {
                  stage_summary: {
                    total_in_bed_time_milli: 1500000, // 25 minutes
                    total_awake_time_milli: 180000,
                    total_no_data_time_milli: 0,
                    total_light_sleep_time_milli: 720000,
                    total_slow_wave_sleep_time_milli: 600000,
                    total_rem_sleep_time_milli: 0,
                    sleep_cycle_count: 0,
                    disturbance_count: 0,
                  },
                  sleep_needed: {
                    baseline_milli: 28800000,
                    need_from_sleep_debt_milli: 0,
                    need_from_recent_strain_milli: 0,
                    need_from_recent_nap_milli: 0,
                  },
                  respiratory_rate: 15.2,
                  sleep_performance_percentage: 5,
                },
              },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [{
              cycle_id: 1,
              sleep_id: 101,
              user_id: 1,
              created_at: new Date().toISOString(),
              score_state: 'SCORED',
              score: {
                recovery_score: 75,
                resting_heart_rate: 52,
                hrv_rmssd_milli: 70,
              },
            }],
          }),
        });

      const result = await client.getTodayRecovery();

      expect(result.sleep).not.toBeNull();
      expect(result.sleep?.naps).toBeDefined();
      expect(result.sleep?.naps).toHaveLength(1);
      // Verify nap data
      const nap = result.sleep!.naps![0];
      expect(nap.nap_summary.total_in_bed_time).toBe('0:25:00'); // 25 minutes
      expect(nap.respiratory_rate).toBe('15.2 breaths/min');
      expect(nap.nap_start).toBeDefined();
      expect(nap.nap_end).toBeDefined();
    });
  });

  describe('getTodayStrain', () => {
    it('should return strain for current in-progress cycle', async () => {
      const mockCycles = {
        records: [
          {
            id: 1,
            user_id: 1,
            start: '2024-12-15T06:00:00Z',
            // No end = in-progress
            score_state: 'SCORED',
            score: {
              strain: 8.5,
              kilojoule: 6000,
              average_heart_rate: 70,
              max_heart_rate: 150,
            },
            step_count: 4120,
          },
        ],
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      const result = await client.getTodayStrain();

      expect(result).not.toBeNull();
      expect(result?.strain_score).toBe(8.5);
      expect(result?.steps).toBe(4120); // steps so far in the in-progress cycle
    });

    it('should return null when no in-progress cycle', async () => {
      const mockCycles = {
        records: [
          {
            id: 1,
            user_id: 1,
            start: '2024-12-14T06:00:00Z',
            end: '2024-12-15T06:00:00Z', // Has end = completed
            score_state: 'SCORED',
            score: { strain: 10, kilojoule: 8000, average_heart_rate: 70, max_heart_rate: 150 },
          },
        ],
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      const result = await client.getTodayStrain();

      expect(result).toBeNull();
    });

    it('should return null when current cycle not scored yet', async () => {
      const mockCycles = {
        records: [
          {
            id: 1,
            user_id: 1,
            start: '2024-12-15T06:00:00Z',
            // No end = in-progress
            score_state: 'PENDING_SCORE',
            score: { strain: 0, kilojoule: 0, average_heart_rate: 0, max_heart_rate: 0 },
          },
        ],
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      const result = await client.getTodayStrain();

      expect(result).toBeNull();
    });
  });

  describe('getStrainData', () => {
    // A cycle is dated by the day it covers: the local date half a day after it started
    const mockCycles = {
      records: [
        {
          id: 1,
          user_id: 1,
          created_at: '2024-12-15T00:00:00Z',
          updated_at: '2024-12-15T23:59:59Z',
          start: '2024-12-14T14:00:00Z',
          end: '2024-12-15T14:00:00Z',
          timezone_offset: '-05:00',
          score_state: 'SCORED',
          score: {
            strain: 15.5,
            kilojoule: 12000,
            average_heart_rate: 75,
            max_heart_rate: 185,
          },
          step_count: 8234,
        },
      ],
    };

    const mockWorkouts = {
      records: [
        {
          id: 1001,
          user_id: 1,
          created_at: '2024-12-15T10:00:00Z',
          updated_at: '2024-12-15T11:00:00Z',
          start: '2024-12-15T10:00:00Z',
          end: '2024-12-15T11:00:00Z',
          timezone_offset: '-05:00',
          sport_name: 'cycling',
          score_state: 'SCORED',
          score: {
            strain: 12.5,
            average_heart_rate: 155,
            max_heart_rate: 180,
            kilojoule: 2500,
            percent_recorded: 100,
            distance_meter: 25000,
            altitude_gain_meter: 150,
            zone_durations: {
              zone_zero_milli: 300000,
              zone_one_milli: 600000,
              zone_two_milli: 1200000,
              zone_three_milli: 900000,
              zone_four_milli: 600000,
              zone_five_milli: 0,
            },
          },
        },
      ],
    };

    it('should fetch and transform strain data dated by the day the cycle covers', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockCycles),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockWorkouts),
        });

      const result = await client.getStrainData('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].date).toBe('2024-12-15');
      expect(result[0].strain_score).toBe(15.5);
      expect(result[0].calories).toBe('2868 kcal'); // 12000 / 4.184
      expect(result[0].steps).toBe(8234);
      expect(result[0].activities).toHaveLength(1);
      expect(result[0].activities[0].activity_type).toBe('Cycling');
    });

    it.each([
      ['null (no step data for the cycle)', { step_count: null }],
      ['missing (payloads from before the field existed)', { step_count: undefined }],
    ])('omits steps when step_count is %s', async (_label, override) => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [{ ...mockCycles.records[0], ...override }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      const result = await client.getStrainData('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].steps).toBeUndefined();
    });

    it('should filter out unscored cycles', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            records: [
              { ...mockCycles.records[0], score_state: 'PENDING' },
              mockCycles.records[0],
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockWorkouts),
        });

      const result = await client.getStrainData('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
    });
  });

  describe('getWorkouts', () => {
    const mockWorkouts = {
      records: [
        {
          id: 1001,
          user_id: 1,
          created_at: '2024-12-15T10:00:00Z',
          updated_at: '2024-12-15T11:00:00Z',
          start: '2024-12-15T10:00:00Z',
          end: '2024-12-15T11:00:00Z',
          timezone_offset: '-05:00',
          sport_name: 'running',
          score_state: 'SCORED',
          score: {
            strain: 10.2,
            average_heart_rate: 145,
            max_heart_rate: 165,
            kilojoule: 1800,
            percent_recorded: 100,
            distance_meter: 8500,
            altitude_gain_meter: 45,
            zone_durations: {
              zone_zero_milli: 60000,
              zone_one_milli: 300000,
              zone_two_milli: 900000,
              zone_three_milli: 1200000,
              zone_four_milli: 600000,
              zone_five_milli: 300000,
            },
          },
        },
      ],
    };

    it('should fetch and transform workouts', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkouts),
      });

      const result = await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('1001');
      expect(result[0].activity_type).toBe('Running');
      expect(result[0].strain_score).toBe(10.2);
      expect(result[0].average_heart_rate).toBe('145 bpm');
      expect(result[0].distance).toBe('8.5 km');
      expect(result[0].elevation_gain).toBe('45 m');
      expect(result[0].zone_durations?.zone_3).toBe('0:20:00'); // 1200000 ms
    });

    it('reads every page, 25 at a time', async () => {
      const second = { ...mockWorkouts.records[0], id: 1002, start: '2024-12-15T15:00:00Z', end: '2024-12-15T16:00:00Z' };
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ...mockWorkouts, next_token: 'page-2' }) })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ records: [second] }) });

      const result = await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(result.map((w) => w.id).sort()).toEqual(['1001', '1002']);
      const [first, next] = mockFetch.mock.calls.map((c) => new URL(c[0]));
      expect(first.searchParams.get('limit')).toBe('25');
      expect(next.searchParams.get('nextToken')).toBe('page-2');
      expect(next.searchParams.get('start')).toBe(first.searchParams.get('start'));
    });

    it('should skip workouts with null score (unscored/pending)', async () => {
      const mixedWorkouts = {
        records: [
          {
            ...mockWorkouts.records[0],
            id: 2001,
            score_state: 'PENDING_SCORE',
            score: null,
          },
          mockWorkouts.records[0],
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mixedWorkouts),
      });

      const result = await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('1001');
    });

    it('skips pending workouts that have no score key at all', async () => {
      const { score: _score, ...unscored } = mockWorkouts.records[0];
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            records: [{ ...unscored, id: 2002, score_state: 'PENDING_SCORE' }, mockWorkouts.records[0]],
          }),
      });

      const result = await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(result.map((w) => w.id)).toEqual(['1001']);
    });

    it('skips pending workouts that carry a placeholder score', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            records: [{ ...mockWorkouts.records[0], id: 2003, score_state: 'PENDING_SCORE' }, mockWorkouts.records[0]],
          }),
      });

      const result = await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(result.map((w) => w.id)).toEqual(['1001']);
    });
  });

  describe('getWorkoutById', () => {
    const workout = {
      id: 'b2c3d4e5-0000-4000-8000-000000000001',
      user_id: 1,
      created_at: '2024-12-15T10:00:00Z',
      updated_at: '2024-12-15T11:00:00Z',
      start: '2024-12-15T10:00:00Z',
      end: '2024-12-15T11:00:00Z',
      timezone_offset: '-05:00',
      sport_name: 'cycling',
      score_state: 'SCORED',
      score: { strain: 12.4, average_heart_rate: 140, max_heart_rate: 170, kilojoule: 2500, percent_recorded: 100 },
    };

    it('returns the normalized workout when it is scored', async () => {
      mockFetch.mockResolvedValueOnce(createMockOkResponse(workout));

      const result = await client.getWorkoutById(workout.id);

      expect(mockFetch.mock.calls[0][0]).toContain(`/activity/workout/${workout.id}`);
      expect(result.status).toBe('scored');
      if (result.status !== 'scored') return;
      expect(result.workout.id).toBe(workout.id);
      expect(result.workout.activity_type).toBe('Cycling');
      expect(result.workout.strain_score).toBe(12.4);
      expect(result.strain).toBe(12.4);
    });

    it('returns the unrounded strain beside the normalized workout', async () => {
      mockFetch.mockResolvedValueOnce(createMockOkResponse({ ...workout, score: { ...workout.score, strain: 12.43718 } }));
      const result = await client.getWorkoutById(workout.id);
      expect(result.status === 'scored' && result.strain).toBe(12.43718);
    });

    it('returns unscored for a workout Whoop has not scored yet', async () => {
      mockFetch.mockResolvedValueOnce(
        createMockOkResponse({ ...workout, score_state: 'PENDING_SCORE', score: null })
      );
      expect(await client.getWorkoutById(workout.id)).toEqual({ status: 'unscored' });
    });

    it('returns not_found on a 404', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 404, text: () => Promise.resolve('') });
      expect(await client.getWorkoutById(workout.id)).toEqual({ status: 'not_found' });
    });

    it('throws on other errors', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500, text: () => Promise.resolve('') });
      await expect(client.getWorkoutById(workout.id)).rejects.toThrow();
    });
  });

  describe('getSleepById', () => {
    const sleep = { id: 'sleep-uuid', cycle_id: 77, nap: false, score_state: 'SCORED', end: '2024-12-15T12:00:00Z', timezone_offset: '-05:00', score: {} };

    it('returns a scored sleep', async () => {
      mockFetch.mockResolvedValueOnce(createMockOkResponse(sleep));
      expect(await client.getSleepById('sleep-uuid')).toEqual(sleep);
      expect(mockFetch.mock.calls[0][0]).toContain('/activity/sleep/sleep-uuid');
    });

    it('returns null for an unscored sleep or a 404, and throws on other errors', async () => {
      mockFetch.mockResolvedValueOnce(createMockOkResponse({ ...sleep, score_state: 'PENDING_SCORE' }));
      expect(await client.getSleepById('sleep-uuid')).toBeNull();
      mockFetch.mockResolvedValueOnce({ ok: false, status: 404, text: () => Promise.resolve('') });
      expect(await client.getSleepById('sleep-uuid')).toBeNull();
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500, text: () => Promise.resolve('') });
      await expect(client.getSleepById('sleep-uuid')).rejects.toThrow();
    });
  });

  describe('getRecoveryForCycle', () => {
    it("returns the cycle's scored recovery", async () => {
      const recovery = { cycle_id: 77, score_state: 'SCORED', score: { recovery_score: 64 } };
      mockFetch.mockResolvedValueOnce(createMockOkResponse(recovery));
      expect(await client.getRecoveryForCycle(77)).toEqual(recovery);
      expect(mockFetch.mock.calls[0][0]).toContain('/cycle/77/recovery');
    });

    it('returns null for an unscored recovery or a 404', async () => {
      mockFetch.mockResolvedValueOnce(createMockOkResponse({ cycle_id: 77, score_state: 'UNSCORABLE' }));
      expect(await client.getRecoveryForCycle(77)).toBeNull();
      mockFetch.mockResolvedValueOnce({ ok: false, status: 404, text: () => Promise.resolve('') });
      expect(await client.getRecoveryForCycle(77)).toBeNull();
    });
  });

  describe('getRawCycles', () => {
    const page = (ids: number[], next_token?: string) =>
      createMockOkResponse({ records: ids.map((id) => ({ id, score_state: 'SCORED' })), next_token });

    it('reads every page over the UTC date range', async () => {
      mockFetch.mockResolvedValueOnce(page([3, 2], 'tok-1')).mockResolvedValueOnce(page([1]));

      const cycles = await client.getRawCycles('2024-12-14', '2024-12-16');

      expect(cycles.map((c) => c.id)).toEqual([3, 2, 1]);
      const first = new URL(mockFetch.mock.calls[0][0]);
      expect(first.pathname).toContain('/cycle');
      expect(first.searchParams.get('start')).toBe('2024-12-14T00:00:00.000Z');
      expect(first.searchParams.get('end')).toBe('2024-12-16T23:59:59.999Z');
      expect(first.searchParams.has('nextToken')).toBe(false);
      expect(new URL(mockFetch.mock.calls[1][0]).searchParams.get('nextToken')).toBe('tok-1');
    });

    it('stops when Whoop repeats a page token', async () => {
      mockFetch.mockResolvedValue(page([1], 'same'));
      const cycles = await client.getRawCycles('2024-12-14', '2024-12-16');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(cycles).toHaveLength(2);
    });

    it('stops after 40 pages', async () => {
      let n = 0;
      mockFetch.mockImplementation(async () => page([n], `tok-${n++}`));
      await client.getRawCycles('2024-12-14', '2024-12-16');
      expect(mockFetch).toHaveBeenCalledTimes(40);
    });
  });

  describe('getUserId', () => {
    it('fetches the basic profile once and caches the user_id', async () => {
      mockFetch.mockResolvedValueOnce(createMockOkResponse({ user_id: 10129, email: 'x', first_name: 'a', last_name: 'b' }));

      expect(await client.getUserId()).toBe(10129);
      expect(await client.getUserId()).toBe(10129);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toContain('/user/profile/basic');
    });
  });

  describe('token refresh', () => {
    it('should use cached token from Redis', async () => {
      vi.mocked(getWhoopAccessToken).mockResolvedValueOnce({
        token: 'cached-access-token',
        expiresAt: Date.now() + 3600000,
      });

      // Reset token to force checking Redis
      (client as any).tokens.tokenExpiresAt = 0;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ records: [] }),
      });

      await client.getWorkouts('2024-12-15', '2024-12-15');

      const callOptions = mockFetch.mock.calls[0][1] as RequestInit;
      const auth = (callOptions.headers as Record<string, string>).Authorization;
      expect(auth).toBe('Bearer cached-access-token');
    });

    it('should refresh token and store in Redis', async () => {
      // Force token expiry
      (client as any).tokens.tokenExpiresAt = 0;
      vi.mocked(getWhoopAccessToken).mockResolvedValue(null);
      vi.mocked(getWhoopRefreshToken).mockResolvedValue({
        token: 'stored-refresh-token',
        version: 1,
        updatedAt: Date.now(),
      });

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            access_token: 'new-access-token',
            refresh_token: 'new-refresh-token',
            expires_in: 3600,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(storeWhoopTokens).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: 'new-access-token',
          refreshToken: 'new-refresh-token',
        }),
        undefined
      );
    });

    it("keeps an athlete's tokens and refresh lock under their own scope", async () => {
      const scoped = new WhoopClient({ ...defaultConfig, tokenScope: 'user-2' });
      (scoped as any).tokens.tokenExpiresAt = 0;
      vi.mocked(getWhoopAccessToken).mockResolvedValue(null);
      vi.mocked(getWhoopRefreshToken).mockResolvedValue({ token: 'stored', version: 1, updatedAt: Date.now() });
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }),
        })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ records: [] }) });

      await scoped.getWorkouts('2024-12-15', '2024-12-15');

      expect(getWhoopAccessToken).toHaveBeenCalledWith('user-2');
      expect(getWhoopRefreshToken).toHaveBeenCalledWith('user-2');
      expect(acquireRefreshLock).toHaveBeenCalledWith(expect.any(String), 'user-2');
      expect(releaseRefreshLock).toHaveBeenCalledWith(expect.any(String), 'user-2');
      expect(storeWhoopTokens).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'a' }), 'user-2');
    });

    it('should throw error when token refresh fails', async () => {
      // Force token expiry by setting tokenExpiresAt to past
      (client as any).tokens.tokenExpiresAt = 0;
      vi.mocked(getWhoopAccessToken).mockResolvedValue(null);

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: () => Promise.resolve('{"error": "invalid_token"}'),
      });

      // Use fake timers to speed up retries and avoid interference
      vi.useFakeTimers();

      const resultPromise = client.getRecoveries('2024-12-15', '2024-12-15');

      // Start catching the expected rejection before advancing timers
      const expectation = expect(resultPromise).rejects.toThrow('Whoop is temporarily unavailable');

      // Advance timers to complete all retry attempts
      await vi.advanceTimersByTimeAsync(10000);

      await expectation;

      vi.useRealTimers();
    });
  });

  describe('a dead Whoop link', () => {
    it('asks to reconnect, without calling Whoop, when no refresh token is saved anywhere', async () => {
      const linkOnly = new WhoopClient({ clientId: 'id', clientSecret: 'secret', tokenScope: 'user-2' } as any);
      (linkOnly as any).tokens.tokenExpiresAt = 0;

      await expect(linkOnly.getWorkouts('2024-12-15', '2024-12-15')).rejects.toMatchObject({
        category: 'authentication',
        isRetryable: false,
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('asks to reconnect when Whoop refuses the refresh token', async () => {
      (client as any).tokens.tokenExpiresAt = 0;
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: () => Promise.resolve('{"error":"invalid_grant"}'),
      });

      const error = await client.getWorkouts('2024-12-15', '2024-12-15').catch((e) => e);

      expect(error).toMatchObject({ category: 'authentication', isRetryable: false });
      expect(error.message).toContain('Connect Whoop again');
      // One refresh attempt: a refused token isn't retried.
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('API error handling', () => {
    it('should throw error on API failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      });

      await expect(client.getWorkouts('2024-12-15', '2024-12-15'))
        .rejects.toThrow('Whoop is temporarily unavailable');
    });
  });

  it('says to try again, not to reconnect, when the saved tokens cannot be read', async () => {
    vi.mocked(getWhoopAccessToken).mockRejectedValue(new Error('Redis down'));
    const linked = new WhoopClient({ clientId: 'id', clientSecret: 'secret' });

    await expect(linked.getWorkouts('2024-12-15', '2024-12-15')).rejects.toMatchObject({
      category: 'service_unavailable',
      isRetryable: true,
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refreshes an expired token before revoking access', async () => {
    vi.mocked(getWhoopRefreshToken).mockResolvedValue({ token: 'R1', version: 1, updatedAt: 1 });
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: 'fresh', refresh_token: 'R2', expires_in: 3600 }) })
      .mockResolvedValueOnce({ ok: true, status: 204 });

    await new WhoopClient({ clientId: 'id', clientSecret: 'secret' }).revokeAccess();

    expect(mockFetch).toHaveBeenLastCalledWith(
      expect.stringContaining('/user/access'),
      expect.objectContaining({ method: 'DELETE', headers: { Authorization: 'Bearer fresh' } })
    );
  });

  describe('401 retry behavior', () => {
    it('refreshes once when parallel requests are refused together', async () => {
      const refused = { ok: false, status: 401, statusText: 'Unauthorized' };
      let refreshes = 0;
      mockFetch.mockImplementation(async (url: string, init?: { headers?: Record<string, string> }) => {
        if (String(url).includes('/oauth/')) {
          refreshes += 1;
          return { ok: true, json: () => Promise.resolve({ access_token: 'fresh', refresh_token: 'R2', expires_in: 3600 }) };
        }
        return init?.headers?.Authorization === 'Bearer fresh' ? { ok: true, json: () => Promise.resolve({ records: [] }) } : refused;
      });

      await Promise.all([1, 2, 3].map(() => client.getWorkouts('2024-12-15', '2024-12-15')));

      expect(refreshes).toBe(1);
    });

    it('should retry once on 401 and succeed with fresh token', async () => {
      // First call returns 401
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
        })
        // Token refresh succeeds
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            access_token: 'new-access-token',
            refresh_token: 'new-refresh-token',
            expires_in: 3600,
          }),
        })
        // Retry succeeds
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      const result = await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(result).toEqual([]);
      expect(invalidateWhoopAccessToken).toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledTimes(3); // Original call + refresh + retry
    });

    it('should throw error if still 401 after retry', async () => {
      // Both calls return 401
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
        })
        // Token refresh succeeds
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            access_token: 'new-access-token',
            refresh_token: 'new-refresh-token',
            expires_in: 3600,
          }),
        })
        // Retry still fails with 401
        .mockResolvedValueOnce({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
        });

      await expect(client.getWorkouts('2024-12-15', '2024-12-15'))
        .rejects.toThrow('Authentication failed with Whoop');
    });
  });

  describe('distributed locking', () => {
    it('should acquire and release lock during token refresh', async () => {
      // Create a fresh client to avoid interference from other tests
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      
      // Reset mocks
      mockFetch.mockReset();
      vi.mocked(getWhoopAccessToken).mockResolvedValue(null);

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            access_token: 'new-access-token',
            refresh_token: 'new-refresh-token',
            expires_in: 3600,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');

      expect(acquireRefreshLock).toHaveBeenCalled();
      expect(releaseRefreshLock).toHaveBeenCalled();
    });

    it('should skip refresh if fresh token appears after acquiring lock', async () => {
      // Create a fresh client to avoid interference from other tests
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      
      // Reset mocks
      mockFetch.mockReset();

      // Lock is acquired, but fresh token appears between lock and refresh
      vi.mocked(getWhoopAccessToken)
        .mockResolvedValueOnce(null) // First check
        .mockResolvedValueOnce({ // After acquiring lock (inside performTokenRefresh)
          token: 'appeared-while-waiting',
          expiresAt: Date.now() + 3600000,
        });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ records: [] }),
      });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');

      const callOptions = mockFetch.mock.calls[0][1] as RequestInit;
      const auth = (callOptions.headers as Record<string, string>).Authorization;
      expect(auth).toBe('Bearer appeared-while-waiting');
      // Should not have called the OAuth endpoint
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('single-use refresh token safety', () => {
    const oauthCalls = () =>
      mockFetch.mock.calls.filter(([url]) => typeof url === 'string' && url.includes('oauth'));

    it('never re-sends the refresh token after Whoop accepted it, even if the response body is unreadable', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      mockFetch.mockReset();
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
      });

      await expect(freshClient.getWorkouts('2024-12-15', '2024-12-15')).rejects.toThrow();
      expect(oauthCalls()).toHaveLength(1);
    });

    it('keeps new tokens in memory and uses them for the next refresh when the Redis save fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      vi.mocked(getWhoopRefreshToken).mockResolvedValue({ token: 'R1', version: 1, updatedAt: 1 });
      vi.mocked(storeWhoopTokens).mockResolvedValue({ success: false, version: 0 });

      mockFetch.mockReset();
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ access_token: 'A2', refresh_token: 'R2', expires_in: 3600 }),
        })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ records: [] }) });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');
      expect((freshClient as any).unpersistedTokens).toBe(true);
      expect((freshClient as any).tokens.refreshToken).toBe('R2');

      // Access token expires; Redis still has the consumed R1. The next
      // refresh must send R2, not R1.
      (freshClient as any).tokens.tokenExpiresAt = 0;
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ access_token: 'A3', refresh_token: 'R3', expires_in: 3600 }),
        })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ records: [] }) });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');
      const secondRefreshBody = oauthCalls()[1][1].body as URLSearchParams;
      expect(secondRefreshBody.get('refresh_token')).toBe('R2');
    });

    it('refreshes once when several requests in the same process need a token concurrently', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      mockFetch.mockReset();
      mockFetch.mockImplementation(async (url: string) => {
        if (url.includes('oauth')) {
          return {
            ok: true,
            json: () => Promise.resolve({ access_token: 'A2', refresh_token: 'R2', expires_in: 3600 }),
          };
        }
        return { ok: true, json: () => Promise.resolve({ records: [] }) };
      });

      await Promise.all([
        freshClient.getWorkouts('2024-12-15', '2024-12-15'),
        freshClient.getWorkouts('2024-12-15', '2024-12-15'),
        freshClient.getWorkouts('2024-12-15', '2024-12-15'),
      ]);

      expect(oauthCalls()).toHaveLength(1);
      expect(acquireRefreshLock).toHaveBeenCalledTimes(1);
    });

    it('sends Whoop data requests with a timeout signal', async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ records: [] }) });

      await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    });

    it('sends the token refresh with a timeout signal', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      mockFetch.mockReset();
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ access_token: 'A2', refresh_token: 'R2', expires_in: 3600 }),
        })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ records: [] }) });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');
      expect(oauthCalls()[0][1].signal).toBeInstanceOf(AbortSignal);
    });
  });

  describe('refresh token rotation safety', () => {
    it('mirrors the rotated refresh token from Redis into the in-memory cache', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;

      mockFetch.mockReset();
      vi.mocked(getWhoopAccessToken).mockResolvedValue({
        token: 'redis-access-token',
        expiresAt: Date.now() + 3600000,
      });
      vi.mocked(getWhoopRefreshToken).mockResolvedValue({
        token: 'rotated-refresh-token',
        version: 2,
        updatedAt: Date.now(),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ records: [] }),
      });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');

      // ensureValidToken should have synced both access AND refresh tokens from Redis
      expect((freshClient as any).tokens.accessToken).toBe('redis-access-token');
      expect((freshClient as any).tokens.refreshToken).toBe('rotated-refresh-token');
    });

    it('refuses to refresh with in-memory token after a previous rotation when Redis is empty', async () => {
      const freshClient = new WhoopClient(defaultConfig);

      // Simulate this process having already rotated tokens once.
      (freshClient as any).hasRotated = true;
      (freshClient as any).tokens.tokenExpiresAt = 0;

      // Redis returns nothing — neither access nor refresh.
      vi.mocked(getWhoopAccessToken).mockResolvedValue(null);
      vi.mocked(getWhoopRefreshToken).mockResolvedValue(null);
      vi.mocked(acquireRefreshLock).mockResolvedValue(true);

      mockFetch.mockReset();

      // The OAuth fetch must NOT happen — we should bail before calling Whoop with a stale token.
      await expect(
        freshClient.getWorkouts('2024-12-15', '2024-12-15')
      ).rejects.toThrow();

      const oauthCalls = mockFetch.mock.calls.filter(([url]) =>
        typeof url === 'string' && url.includes('oauth')
      );
      expect(oauthCalls).toHaveLength(0);
    });

    it('still bootstraps from config refresh token when Redis is empty and no rotation has occurred', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = 0;
      // hasRotated stays false — first refresh ever.

      vi.mocked(getWhoopAccessToken).mockResolvedValue(null);
      vi.mocked(getWhoopRefreshToken).mockResolvedValue(null);
      vi.mocked(acquireRefreshLock).mockResolvedValue(true);

      mockFetch.mockReset();
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            access_token: 'bootstrapped-access',
            refresh_token: 'bootstrapped-refresh',
            expires_in: 3600,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ records: [] }),
        });

      await freshClient.getWorkouts('2024-12-15', '2024-12-15');

      // Refresh succeeded using the config token; rotation flag flips on.
      expect((freshClient as any).hasRotated).toBe(true);
      expect((freshClient as any).tokens.accessToken).toBe('bootstrapped-access');
      expect((freshClient as any).tokens.refreshToken).toBe('bootstrapped-refresh');
    });
  });

  describe('rate limiting', () => {
    beforeEach(() => {
      // Ensure clean state for rate limiting tests
      vi.useRealTimers();
      vi.clearAllMocks();
      mockFetch.mockReset();
    });

    afterEach(() => {
      // Ensure timers are restored after each test
      vi.useRealTimers();
    });

    it('should retry on 429 using X-RateLimit-Reset header', async () => {
      // Create a fresh client for this test to avoid interference
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = Date.now() + 3600000;

      // Set up mocks before using fake timers
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '1', // 1 second
          }),
        })
        // Retry succeeds
        .mockResolvedValueOnce(createMockOkResponse({ records: [] }));

      vi.useFakeTimers();

      const resultPromise = freshClient.getWorkouts('2024-12-15', '2024-12-15');

      // Advance timers past the rate limit wait
      await vi.advanceTimersByTimeAsync(2000);

      const result = await resultPromise;

      expect(result).toEqual([]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("doesn't wait out a reset that's far off", async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = Date.now() + 3600000;
      const limited = () => ({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        headers: createMockHeaders({ 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '3600' }),
        text: () => Promise.resolve(''),
      });
      mockFetch.mockResolvedValueOnce(limited());

      await expect(freshClient.getWorkouts('2024-12-15', '2024-12-15')).rejects.toMatchObject({ category: 'rate_limit' });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should throw error after max rate limit retries', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = Date.now() + 3600000;

      // All requests return 429
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '1',
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '1',
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '5',
          }),
        });

      vi.useFakeTimers();

      const resultPromise = freshClient.getWorkouts('2024-12-15', '2024-12-15');

      // Start advancing timers and catching the expected rejection
      const expectation = expect(resultPromise).rejects.toThrow('Whoop is temporarily limiting requests');

      // Advance timers for all retries
      await vi.advanceTimersByTimeAsync(10000);

      await expectation;
    });

    it('should include reset time in error message when available', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = Date.now() + 3600000;

      // Request returns 429 with reset header
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '1',
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '1',
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '30',
          }),
        });

      vi.useFakeTimers();

      const resultPromise = freshClient.getWorkouts('2024-12-15', '2024-12-15');

      // Start catching the expected rejection
      const expectation = expect(resultPromise).rejects.toThrow('Rate limit resets in 30 seconds');

      // Advance timers for all retries
      await vi.advanceTimersByTimeAsync(10000);

      await expectation;
    });

    it('should log warning when approaching rate limit', async () => {
      const warnSpy = vi.spyOn(console, 'warn');

      // Response with low remaining count
      mockFetch.mockResolvedValueOnce(createMockOkResponse({ records: [] }, 5, 45));

      await client.getWorkouts('2024-12-15', '2024-12-15');

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Rate limit warning: 5 requests remaining')
      );

      warnSpy.mockRestore();
    });

    it('should handle 429 without rate limit headers', async () => {
      const freshClient = new WhoopClient(defaultConfig);
      (freshClient as any).tokens.tokenExpiresAt = Date.now() + 3600000;

      // 429 without headers - should use exponential backoff
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: createMockHeaders({}),
        })
        .mockResolvedValueOnce(createMockOkResponse({ records: [] }));

      vi.useFakeTimers();

      const resultPromise = freshClient.getWorkouts('2024-12-15', '2024-12-15');

      // Advance timers for retry
      await vi.advanceTimersByTimeAsync(5000);

      const result = await resultPromise;

      expect(result).toEqual([]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });
});
