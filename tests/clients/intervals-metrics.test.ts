import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IntervalsClient } from '../../src/clients/intervals.js';

const ride = {
  id: 'i1',
  start_date_local: '2026-11-19T16:30:00',
  start_date: '2026-11-19T23:30:00Z',
  type: 'VirtualRide',
  name: 'Zwift - TrainerRoad: Yarbrough',
  moving_time: 7217,
  icu_intensity: 81.2,
  icu_variability_index: 1.1,
  icu_efficiency_factor: 1.53,
  decoupling: -0.5,
  icu_power_hr_z2: 1.6,
  icu_power_hr_z2_mins: 52,
  average_heartrate: 140,
  lthr: 172,
  icu_average_watts: 206,
  icu_weighted_avg_watts: 227,
  average_speed: 10.2,
  icu_training_load: 130,
  rpe: null,
  icu_rpe: 4,
  feel: null,
  trainer: true,
  race: false,
  source: 'ZWIFT',
};

const run = {
  id: 'i2',
  start_date_local: '2026-11-20T07:00:00',
  start_date: '2026-11-20T14:00:00Z',
  type: 'Run',
  name: 'Easy Run',
  moving_time: 2400,
  average_heartrate: 140,
  average_speed: 3.2,
  gap: 3.3,
  race: false,
  source: 'GARMIN_CONNECT',
};

const stravaOnly = {
  id: 'i3',
  start_date_local: '2026-11-21T07:00:00',
  start_date: '2026-11-21T14:00:00Z',
  type: 'Ride',
  name: 'Morning Ride',
  source: 'STRAVA',
  _note: 'STRAVA activities are not available via the API',
};

function respond(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

describe('IntervalsClient metrics', () => {
  let client: IntervalsClient;
  const mockFetch = vi.fn();

  beforeEach(() => {
    client = new IntervalsClient({ accessToken: 'test-api-key', athleteId: 'i12345' });
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/profile')) return respond({ athlete: { id: 'i12345', timezone: 'America/Denver' } });
      if (url.includes('/activities/search-full')) return respond([ride, stravaOnly]);
      if (url.includes('/activities')) return respond([ride, run, stravaOnly]);
      if (url.includes('/activity/i1/intervals')) {
        return respond({
          id: 'i1',
          icu_intervals: [
            { id: 1, type: 'RECOVERY', moving_time: 300, average_watts: 150, average_heartrate: 120 },
            { id: 2, type: 'WORK', moving_time: 360, average_watts: 250, average_heartrate: 150, average_speed: 11 },
            { id: 3, type: 'WORK', moving_time: 420, average_watts: 255 },
          ],
          icu_groups: [],
        });
      }
      if (url.includes('/activity/i1')) return respond({ ...ride, id: undefined });
      if (url.includes('/activity/i3')) return respond(stravaOnly);
      return Promise.reject(new Error(`unexpected ${url}`));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  describe('getActivityMetrics', () => {
    it('maps raw numbers without formatting and leaves out Strava-only activities', async () => {
      const result = await client.getActivityMetrics('2026-11-19', '2026-11-21');

      expect(result.map((m) => m.id)).toEqual(['i1', 'i2']);
      expect(result[0]).toEqual({
        id: 'i1',
        start_time: '2026-11-19T16:30:00-07:00',
        date: '2026-11-19',
        activity_type: 'Cycling',
        name: 'Zwift - TrainerRoad: Yarbrough',
        moving_time: 7217,
        is_indoor: true,
        is_race: false,
        intensity: 0.812,
        variability_index: 1.1,
        efficiency_factor: 1.53,
        decoupling: -0.5,
        power_hr_z2: 1.6,
        power_hr_z2_mins: 52,
        average_hr: 140,
        lthr: 172,
        average_power: 206,
        normalized_power: 227,
        average_speed: 10.2,
        gap: undefined,
        tss: 130,
        rpe: 4,
        feel: undefined,
      });
      expect(result[1]).toMatchObject({ activity_type: 'Running', is_indoor: false, gap: 3.3, intensity: undefined });
    });

    it('filters by sport', async () => {
      const result = await client.getActivityMetrics('2026-11-19', '2026-11-21', 'running');
      expect(result.map((m) => m.id)).toEqual(['i2']);
    });

    it('fetches the activity list once, with no per-activity calls', async () => {
      await client.getActivityMetrics('2026-11-19', '2026-11-21');
      const urls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(urls.filter((u) => u.includes('/activities'))).toHaveLength(1);
      expect(urls.some((u) => u.includes('/activity/'))).toBe(false);
    });
  });

  describe('getActivityMetricsById', () => {
    it('patches in the ID the single-activity endpoint may leave out', async () => {
      const result = await client.getActivityMetricsById('i1');
      expect(result?.id).toBe('i1');
      expect(result?.normalized_power).toBe(227);
    });

    it('returns null for a Strava-only activity', async () => {
      expect(await client.getActivityMetricsById('i3')).toBeNull();
    });
  });

  describe('searchActivities', () => {
    it('searches full activities by name and maps them', async () => {
      const result = await client.searchActivities('Polar Bear -3', 50);

      const url = new URL(mockFetch.mock.calls.find((c) => (c[0] as string).includes('search-full'))![0] as string);
      expect(url.pathname).toBe('/api/v1/athlete/i12345/activities/search-full');
      expect(url.searchParams.get('q')).toBe('Polar Bear -3');
      expect(url.searchParams.get('limit')).toBe('50');
      expect(result.map((m) => m.id)).toEqual(['i1']);
    });
  });

  describe('getWorkIntervalMetrics', () => {
    it('returns only WORK intervals, unformatted', async () => {
      expect(await client.getWorkIntervalMetrics('i1')).toEqual([
        { moving_time: 360, average_power: 250, average_hr: 150, average_speed: 11 },
        { moving_time: 420, average_power: 255, average_hr: undefined, average_speed: undefined },
      ]);
    });
  });
});
