import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ZWIFT_SEGMENT_TRACKS } from '../../src/utils/zwift-segment-tracks.js';
import { IntervalsClient } from '../../src/clients/intervals.js';

describe('IntervalsClient', () => {
  let client: IntervalsClient;
  const mockFetch = vi.fn();

  beforeEach(() => {
    client = new IntervalsClient({
      accessToken: 'test-api-key',
      athleteId: 'i12345',
    });
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  describe('constructor', () => {
    it('should create client with correct auth header', () => {
      // The auth header is tested implicitly via the fetch calls
      expect(client).toBeInstanceOf(IntervalsClient);
    });
  });

  // Mock sport settings for zone normalization (cached after first fetch)
  const mockSportSettings = [
    {
      id: 1,
      name: 'Cycling',
      types: ['Ride', 'VirtualRide'],
      hr_zone_names: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'],
      power_zone_names: ['Active Recovery', 'Endurance', 'Tempo', 'Threshold', 'VO2Max', 'Anaerobic', 'Neuromuscular'],
      max_hr: 190,
      sweet_spot_min: 84,
      sweet_spot_max: 97,
    },
    {
      id: 2,
      name: 'Running',
      types: ['Run'],
      hr_zone_names: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'],
      pace_zone_names: ['Easy', 'Moderate', 'Tempo', 'Threshold', 'Interval', 'Repetition'],
      pace_units: 'MINS_KM',
      max_hr: 195,
    },
  ];

  describe("the coach's tick", () => {
    const withTick = (coach_tick: number | null) =>
      mockFetch.mockImplementation(async (url: string) => ({
        ok: true,
        json: async () =>
          String(url).includes('/activities?')
            ? [{ id: 'i5', start_date_local: '2026-12-22T10:00:00', type: 'Run', moving_time: 1800, coach_tick }]
            : String(url).includes('/profile') ? { athlete: { timezone: 'UTC' } } : [],
      }));

    it('is shown on an activity as coach_rating, and left out when unset', async () => {
      withTick(4);
      const [rated] = await client.getActivities('2026-12-22', '2026-12-22', undefined, { skipExpensiveCalls: true });
      expect(rated.coach_rating).toBe('4 - Good');
      withTick(null);
      const [unrated] = await client.getActivities('2026-12-22', '2026-12-22', undefined, { skipExpensiveCalls: true });
      expect(unrated.coach_rating).toBeUndefined();
    });
  });

  describe('getActivities', () => {
    // Realistic mock based on actual Intervals.icu API response
    const mockActivities = [
      {
        id: 'i113367711',
        start_date_local: '2025-12-22T16:54:12',
        start_date: '2025-12-22T23:54:12Z',
        type: 'VirtualRide',
        name: 'Zwift - TrainerRoad: Klammspitze on Petit Boucle in France',
        description: null,
        moving_time: 7236,
        elapsed_time: 7238,
        distance: 65530.26,
        icu_training_load: 86,
        icu_intensity: 65.5914,
        weighted_avg_watts: 183,
        average_watts: 181,
        average_heartrate: 135,
        max_heartrate: 152,
        total_elevation_gain: 480,
        calories: 1248,
        average_speed: 9.052,
        max_speed: 17.805,
        coasting_time: 32,
        icu_rpe: 3,
        feel: null,
        trainer: true,
        commute: false,
        race: false,
        icu_hr_zones: [138, 154, 160, 171, 176, 181, 190],
        icu_power_zones: [55, 75, 90, 105, 120, 150, 999],
        pace_zones: null,
        icu_zone_times: [
          { id: 'Z1', secs: 571 },
          { id: 'Z2', secs: 6524 },
          { id: 'Z3', secs: 141 },
          { id: 'Z4', secs: 0 },
          { id: 'Z5', secs: 0 },
          { id: 'Z6', secs: 0 },
          { id: 'Z7', secs: 0 },
          { id: 'SS', secs: 8 },
        ],
        icu_hr_zone_times: [4536, 2700, 0, 0, 0, 0, 0],
        pace_zone_times: null,
        icu_joules_above_ftp: 0,
        icu_max_wbal_depletion: 0,
        polarization_index: 0,
        gap: null,
        average_stride: null,
        average_altitude: 25.928112,
        min_altitude: 10.4,
        max_altitude: 120.8,
        average_temp: null,
        min_temp: null,
        max_temp: null,
        session_rpe: 361,
        strain_score: 118.56503, // API returns strain_score, normalized to icu_strain_score
        device_name: 'ZWIFT',
        power_meter: null,
        trimp: 145.78423,
        icu_ftp: 279,
        icu_eftp: null,
        icu_pm_ftp: 195,
        joules: 1307298,
        carbs_used: 241,
        carbs_ingested: null,
        ctl: 63.477615,
        atl: 49.264656,
        average_cadence: 91.98834,
        max_cadence: null,
        variability_index: 1.0110497,
        decoupling: -0.95401156,
        efficiency_factor: 1.3555555,
        lthr: 165,
        icu_weight: 74.5,
        icu_resting_hr: 52,
      },
      {
        id: 'act2',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Run',
        name: 'Easy Run',
        moving_time: 2400,
        distance: 8000,
        icu_training_load: 45,
        average_heartrate: 140,
        trainer: false,
        commute: false,
        race: false,
      },
    ];

    it('should fetch activities for date range', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      // Should make at least 2 calls: activities + sport-settings (cached after first use)
      expect(mockFetch).toHaveBeenCalled();
      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/athlete/i12345/activities');
      expect(callUrl).toContain('oldest=2024-12-14');
      expect(callUrl).toContain('newest=2024-12-15');

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('i113367711');
      expect(result[0].activity_type).toBe('Cycling');
      expect(result[0].duration).toBe('2:00:36');
      expect(result[0].distance).toBe('65.5 km');
      expect(result[0].source).toBe('intervals.icu');
    });

    it('should include start_time in ISO 8601 format', async () => {
      const singleActivity = [mockActivities[0]]; // Test with just one activity for simplicity
      const mockProfile = { athlete: { id: 'i12345', timezone: 'UTC' } };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(singleActivity),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve([]), // messages
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockProfile),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      // Should have start_time in ISO 8601 format (with timezone offset or Z suffix)
      expect(result).toHaveLength(1);
      expect(result[0].start_time).toBeDefined();
      // Accept both +/-HH:MM offset format and Z suffix for UTC
      expect(result[0].start_time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2}|Z)$/);
    });

    it('should include activity context flags', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      // VirtualRide with trainer: true should be indoor
      expect(result[0].is_indoor).toBe(true);
      expect(result[0].is_commute).toBeUndefined(); // false flags are omitted
      expect(result[0].is_race).toBeUndefined();
      
      // Run with trainer: false should not be indoor
      expect(result[1].is_indoor).toBe(false);
    });

    it('should mark activity as indoor if type contains "virtual"', async () => {
      const virtualRunActivity = [{
        id: 'vrun1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'VirtualRun',
        name: 'Virtual Run',
        moving_time: 2400,
        distance: 8000,
        trainer: false, // trainer is false, but type contains "virtual"
      }];

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(virtualRunActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].is_indoor).toBe(true);
    });

    it('should mark activity as indoor if source is Zwift', async () => {
      const zwiftActivity = [{
        id: 'zwift1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Ride', // Not VirtualRide
        name: 'Zwift Ride',
        moving_time: 3600,
        distance: 30000,
        trainer: false, // trainer is false
        source: 'Zwift', // but source is Zwift
      }];

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(zwiftActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].is_indoor).toBe(true);
    });

    it('should include intervals.icu URL for all activities', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].intervals_icu_url).toBe('https://intervals.icu/activities/i113367711');
      expect(result[1].intervals_icu_url).toBe('https://intervals.icu/activities/act2');
    });

    it('should include Garmin Connect URL when source is GARMIN_CONNECT and external_id exists', async () => {
      const garminActivity = [{
        id: 'garmin1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Ride',
        name: 'Morning Ride',
        moving_time: 3600,
        distance: 30000,
        source: 'GARMIN_CONNECT',
        external_id: '123456789',
      }];

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(garminActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].garmin_connect_url).toBe('https://connect.garmin.com/modern/activity/123456789');
    });

    it('should not include Garmin Connect URL when source is not GARMIN_CONNECT', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].garmin_connect_url).toBeUndefined();
    });

    it('should include Zwift URL when source is ZWIFT and external_id exists', async () => {
      const zwiftActivity = [{
        id: 'zwift1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Ride',
        name: 'Zwift Ride',
        moving_time: 3600,
        distance: 30000,
        source: 'ZWIFT',
        external_id: 'abc123def456',
      }];

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(zwiftActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].zwift_url).toBe('https://www.zwift.com/activity/abc123def456');
    });

    it('should not include Zwift URL when source is not ZWIFT', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].zwift_url).toBeUndefined();
    });

    it('should include Strava URL when strava_id exists', async () => {
      const stravaActivity = [{
        id: 'activity1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Ride',
        name: 'Morning Ride',
        moving_time: 3600,
        distance: 30000,
        strava_id: '987654321',
      }];

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(stravaActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].strava_url).toBe('https://www.strava.com/activities/987654321');
    });

    it('should not include Strava URL when strava_id does not exist', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].strava_url).toBeUndefined();
    });

    it('should include multiple URLs when activity has multiple external IDs', async () => {
      const multiUrlActivity = [{
        id: 'multi1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Ride',
        name: 'Synced Ride',
        moving_time: 3600,
        distance: 30000,
        source: 'GARMIN_CONNECT',
        external_id: '111222333',
        strava_id: '444555666',
      }];

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(multiUrlActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].intervals_icu_url).toBe('https://intervals.icu/activities/multi1');
      expect(result[0].garmin_connect_url).toBe('https://connect.garmin.com/modern/activity/111222333');
      expect(result[0].strava_url).toBe('https://www.strava.com/activities/444555666');
      expect(result[0].zwift_url).toBeUndefined();
    });

    it('works out carb_intake_rate from the carbs eaten, not the CarbIntakeRate custom field, which can be stale', async () => {
      const fueledActivity = [{
        id: 'fueled1',
        start_date_local: '2024-12-14T08:00:00',
        start_date: '2024-12-14T15:00:00Z',
        type: 'Ride',
        name: 'Long Ride',
        moving_time: 6900,
        elapsed_time: 7200,
        distance: 60000,
        carbs_used: 600,
        carbs_ingested: 150,
        CarbIntakeRate: 0,
      }];

      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(fueledActivity) })
        .mockResolvedValue({ ok: true, json: () => Promise.resolve(mockSportSettings) });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].carb_intake_rate).toBe('75 g/h');
    });

    it('omits carb_intake_rate when no carbs are recorded', async () => {
      // mockActivities[0] has no carbs_ingested
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockActivities) })
        .mockResolvedValue({ ok: true, json: () => Promise.resolve(mockSportSettings) });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].carbs_used).toBe('241 g');
      expect(result[0].carb_intake_rate).toBeUndefined();
    });

    it('should include zone thresholds and time in zones', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      // hr_zones should be normalized zone objects with names and ranges
      expect(result[0].hr_zones).toHaveLength(7);
      expect(result[0].hr_zones?.[0]).toMatchObject({
        name: 'Z1',
        low_hr: expect.any(String),
        high_hr: expect.any(String),
      });

      // power_zones should be normalized zone objects with names, percentages, and watts
      expect(result[0].power_zones).toBeDefined();
      expect(result[0].power_zones?.[0]).toMatchObject({
        name: expect.any(String),
        low_pct: expect.any(String),
        high_pct: expect.any(String),
        low_power: expect.any(String),
      });
    });

    it('should include session metrics', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].session_rpe).toBe(361);
      expect(result[0].icu_strain_score).toBe(119);
    });

    it('should include athlete metrics at time of activity', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].lthr).toBe('165 bpm');
      expect(result[0].weight).toBe('74.5 kg');
      expect(result[0].resting_hr).toBe('52 bpm');
    });

    it('should include power, efficiency, fitness, and energy metrics from list endpoint (non-prefixed fields)', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      // Power metrics (from non-prefixed fields in list endpoint)
      expect(result[0].normalized_power).toBe('183 W');
      expect(result[0].average_power).toBe('181 W');

      // Efficiency metrics
      expect(result[0].variability_index).toBe(1.01);
      expect(result[0].efficiency_factor).toBe(1.36);

      // Fitness snapshot
      expect(result[0].ctl_at_activity).toBe(63.5);
      expect(result[0].atl_at_activity).toBe(49.3);
      expect(result[0].tsb_at_activity).toBe(14.2);

      // Energy
      expect(result[0].work).toBe('1307 kJ');
    });

    it('should include altitude data', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result[0].average_altitude).toBe('26 m');
      expect(result[0].min_altitude).toBe('10 m');
      expect(result[0].max_altitude).toBe('121 m');
    });

    it('should filter by sport when specified', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivities),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getActivities('2024-12-14', '2024-12-15', 'cycling');

      expect(result).toHaveLength(1);
      expect(result[0].activity_type).toBe('Cycling');
    });

    it('should include correct authorization header', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve([]),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      await client.getActivities('2024-12-14', '2024-12-15');

      const callOptions = mockFetch.mock.calls[0][1] as RequestInit;
      expect(callOptions.headers).toHaveProperty('Authorization');
      const auth = (callOptions.headers as Record<string, string>).Authorization;
      expect(auth).toBe('Bearer test-api-key');
    });

    it('sends an OAuth access token as a Bearer token', async () => {
      const oauthClient = new IntervalsClient({ accessToken: 'oauth-token', athleteId: 'i12345' });
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockSportSettings) });

      await oauthClient.getActivities('2024-12-14', '2024-12-15');

      const callOptions = mockFetch.mock.calls[0][1] as RequestInit;
      expect((callOptions.headers as Record<string, string>).Authorization).toBe('Bearer oauth-token');
    });

    it('should throw error on API failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
      });

      await expect(client.getActivities('2024-12-14', '2024-12-15'))
        .rejects.toThrow("Intervals.icu didn't accept Domestique's access");
    });

    it('should handle empty response', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve([]),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivities('2024-12-14', '2024-12-15');

      expect(result).toHaveLength(0);
    });

    it('should handle Strava-only workouts with minimal data', async () => {
      const stravaOnlyActivity = [{
        id: '8195815503',
        icu_athlete_id: 'i26807',
        start_date_local: '2022-12-01T16:23:47',
        start_date: '2022-12-01T23:23:47Z',
        type: 'Run',
        name: 'Morning Run',
        source: 'STRAVA',
        _note: 'STRAVA activities are not available via the API',
      }];

      const mockProfile = { athlete: { id: 'i12345', timezone: 'UTC' } };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(stravaOnlyActivity),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockProfile),
        });

      const result = await client.getActivities('2022-12-01', '2022-12-01');

      expect(result).toHaveLength(1);

      // Only minimal fields should be present
      expect(result[0].id).toBe('8195815503');
      expect(result[0].start_time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2}|Z)$/);
      expect(result[0].source).toBe('strava');
      expect(result[0].unavailable).toBe(true);
      expect(result[0].unavailable_reason).toBe('STRAVA activities are not available via the API');

      // Type and name survive so the stub can be bucketed by sport
      expect(result[0].activity_type).toBe('Running');
      expect(result[0].name).toBe('Morning Run');

      // All other fields should be undefined
      expect(result[0].duration).toBeUndefined();
      expect(result[0].tss).toBeUndefined();
      expect(result[0].distance).toBeUndefined();
      expect(result[0].average_power).toBeUndefined();
      expect(result[0].average_heart_rate).toBeUndefined();
    });
  });

  describe('isOwnActivity', () => {
    const respond = (body: object) => mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(body) });

    it("is true for the athlete's own activity, in either ID form, and false for another's", async () => {
      respond({ id: 'i200', icu_athlete_id: 'i12345' });
      expect(await client.isOwnActivity('i200')).toBe(true);
      respond({ id: 'i200', icu_athlete_id: '12345' });
      expect(await client.isOwnActivity('i200')).toBe(true);
      respond({ id: 'i200', icu_athlete_id: 'i999' });
      expect(await client.isOwnActivity('i200')).toBe(false);
    });
  });

  describe('getOwnActivitySummary', () => {
    const activity = {
      id: 'i200',
      start_date_local: '2025-12-22T16:54:12',
      start_date: '2025-12-22T23:54:12Z',
      type: 'Ride',
    };
    const respond = (body: object) => {
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(body) })
        .mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    };

    it("returns the athlete's own activity", async () => {
      respond({ ...activity, icu_athlete_id: 'i12345' });
      expect((await client.getOwnActivitySummary('i200'))?.id).toBe('i200');
    });

    it("returns null for another athlete's activity", async () => {
      respond({ ...activity, icu_athlete_id: 'i999' });
      expect(await client.getOwnActivitySummary('i200')).toBeNull();
      // Nothing past the activity itself is fetched.
      expect(mockFetch).toHaveBeenCalledOnce();
    });

    it('compares IDs in their canonical form', async () => {
      respond({ ...activity, icu_athlete_id: '12345' });
      expect(await client.getOwnActivitySummary('i200')).not.toBeNull();
    });
  });

  describe('getLatestActivityId', () => {
    const list = (body: object[]) =>
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(body) });

    it('returns the newest activity, skipping Strava imports', async () => {
      list([
        { id: '17000000001', start_date_local: '2025-12-23T08:00:00', source: 'STRAVA', _note: 'STRAVA activities are not available via the API' },
        { id: 'i300', start_date_local: '2025-12-22T16:54:12' },
        { id: 'i301', start_date_local: '2025-12-22T18:00:00' },
      ]);
      expect(await client.getLatestActivityId()).toBe('i301');
      const url = new URL(mockFetch.mock.calls[0][0] as string);
      expect(url.pathname).toBe('/api/v1/athlete/i12345/activities');
      expect(url.searchParams.get('limit')).toBe('20');
      expect(url.searchParams.get('oldest')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('returns null when there are no activities', async () => {
      list([]);
      expect(await client.getLatestActivityId()).toBeNull();
    });
  });

  describe('getActivity', () => {
    const mockActivity = {
      id: 'i113367711',
      start_date_local: '2025-12-22T16:54:12',
      start_date: '2025-12-22T23:54:12Z',
      type: 'VirtualRide',
      name: 'Zwift - TrainerRoad: Klammspitze',
      moving_time: 7236,
      distance: 65530.26,
      icu_training_load: 86,
      trainer: true,
      icu_zone_times: [
        { id: 'Z1', secs: 571 },
        { id: 'Z2', secs: 6524 },
      ],
    };

    it('should fetch single activity by ID', async () => {
      const mockProfile = { athlete: { id: 'i12345', timezone: 'UTC' } };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivity),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockProfile),
        });

      const result = await client.getActivity('i113367711');

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/activity/i113367711');
      expect(result.id).toBe('i113367711');
      expect(result.is_indoor).toBe(true);
      expect(result.start_time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2}|Z)$/);
    });

    it('should handle icu_ prefixed fields from single activity endpoint', async () => {
      // The /activity/{id} endpoint returns icu_ prefixed fields for power, efficiency, fitness, and energy
      const mockSingleActivityResponse = {
        id: 'i113796426',
        start_date_local: '2025-12-25T12:01:55',
        start_date: '2025-12-25T19:01:55Z',
        type: 'VirtualRide',
        name: 'Zwift - TrainerRoad: Bald on Big Flat 8 in Watopia',
        moving_time: 3636,
        distance: 35774.63,
        icu_training_load: 45,
        trainer: null, // Not set in single endpoint
        source: 'ZWIFT', // But source indicates it's Zwift
        // Single activity endpoint uses icu_ prefixed fields
        icu_weighted_avg_watts: 186,
        icu_average_watts: 184,
        icu_variability_index: 1.0108696,
        icu_efficiency_factor: 1.3285714,
        icu_ctl: 64.22861,
        icu_atl: 59.80257,
        icu_joules: 669232,
        icu_ftp: 279,
        decoupling: 1.0321792,
        lthr: 172,
        hrrc: 31,
        icu_weight: 74.8,
        icu_resting_hr: 52,
        icu_zone_times: [
          { id: 'Z1', secs: 308 },
          { id: 'Z2', secs: 3310 },
        ],
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSingleActivityResponse),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivity('i113796426');

      // Power metrics (from icu_ prefixed fields)
      expect(result.normalized_power).toBe('186 W');
      expect(result.average_power).toBe('184 W');

      // Efficiency metrics
      expect(result.variability_index).toBeCloseTo(1.011, 2);
      expect(result.efficiency_factor).toBeCloseTo(1.329, 2);

      // Fitness snapshot (from icu_ prefixed fields)
      expect(result.ctl_at_activity).toBeCloseTo(64.23, 1);
      expect(result.atl_at_activity).toBeCloseTo(59.80, 1);
      expect(result.tsb_at_activity).toBeCloseTo(4.43, 1);

      // Energy (from icu_ prefixed fields)
      expect(result.work).toBe('669 kJ');

      // Athlete metrics
      expect(result.lthr).toBe('172 bpm');
      expect(result.hrrc).toBe('31 bpm');
      expect(result.weight).toBe('74.8 kg');
      expect(result.resting_hr).toBe('52 bpm');

      // is_indoor should be true since source is 'ZWIFT'
      expect(result.is_indoor).toBe(true);
    });

    it('should surface FORM Goggles efficiency scores on swim activities', async () => {
      const mockSwimActivity = {
        id: 'i144885455',
        start_date_local: '2026-05-02T12:34:29',
        start_date: '2026-05-02T18:34:29Z',
        type: 'Swim',
        name: 'Lunch Swim',
        moving_time: 2932,
        distance: 2194.56,
        icu_training_load: 37,
        pool_length: 22.86,
        lengths: 96,
        FormScore: 29,
        FormHeadPitch: 58,
        FormPeakHeadRoll: 65,
        FormTimeToNeutral: 52,
        FormSetPacing: 89,
        FormIntervalPacing: 51,
      };

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockSwimActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivity('i144885455');

      expect(result.form_score).toBe(29);
      expect(result.form_head_pitch).toBe(58);
      expect(result.form_peak_head_roll).toBe(65);
      expect(result.form_time_to_neutral).toBe(52);
      expect(result.form_set_pacing).toBe(89);
      expect(result.form_interval_pacing).toBe(51);
    });

    it('should surface power-model, W\' balance, gear and custom fields', async () => {
      const activity = {
        ...mockActivity,
        icu_pm_cp: 264.6,
        icu_pm_w_prime: 18450,
        icu_pm_p_max: 980,
        icu_max_wbal_depletion: 14200,
        icu_joules_above_ftp: 85400,
        polarization_index: 1.234,
        total_elevation_loss: 512.4,
        gear: { id: 'b123', name: 'Canyon Aeroad', distance: 1000 },
        device_name: 'Garmin Edge 840',
        tags: ['race-sim'],
        FormScore: 40, // mapped field: stays out of custom_fields
        WhoopWorkoutStrain: 14.567, // Domestique's Whoop copy: stays out (tools read Whoop live)
        Location: ' Boise, Idaho ', // mapped too
        GutFeel: 'good',
        Undefined: 3, // no definition: left out
      };
      const customItems = [
        { id: 1, type: 'ACTIVITY_FIELD', name: 'Whoop Strain', content: { code: 'WhoopWorkoutStrain' } },
        { id: 2, type: 'ACTIVITY_FIELD', name: 'Gut Feel', content: { code: 'GutFeel' } },
        { id: 3, type: 'ACTIVITY_FIELD', name: 'Form Score', content: { code: 'FormScore' } },
        { id: 7, type: 'ACTIVITY_FIELD', name: 'Location', content: { code: 'Location' } },
        { id: 4, type: 'INPUT_FIELD', name: 'Heat Adaptation Score', content: { code: 'HeatAdaptationScore' } },
      ];
      mockFetch.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        const body = path.endsWith('/custom-item')
          ? customItems
          : path.startsWith('/api/v1/activity/')
            ? activity
            : path.endsWith('/sport-settings')
              ? mockSportSettings
              : { athlete: { id: 'i12345', timezone: 'UTC' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });

      const result = await client.getActivity('i113367711');

      expect(result.activity_cp).toBe('265 W');
      expect(result.w_prime).toBe('18 kJ');
      expect(result.pmax).toBe('980 W');
      expect(result.max_wbal_depletion).toBe('14 kJ');
      expect(result.work_above_ftp).toBe('85 kJ');
      expect(result.polarization_index).toBe(1.23);
      expect(result.elevation_loss).toBe('512 m');
      expect(result.gear).toBe('Canyon Aeroad');
      expect(result.device).toBe('Garmin Edge 840');
      expect(result.tags).toEqual(['race-sim']);
      expect(result.form_score).toBe(40);
      expect(result.location).toBe('Boise, Idaho');
      expect(result.custom_fields).toEqual([{ name: 'Gut Feel', value: 'good' }]);
    });

    it.each([
      ['Rouvy', { type: 'VirtualRide', trainer: true, source: 'OAUTH_CLIENT', oauth_client_name: 'ROUVY', device_name: 'VIRTUALTRAINING Rouvy' }, { is_indoor: true, virtual_app: 'Rouvy' }],
      ['Zwift', { type: 'VirtualRun', trainer: false, source: 'ZWIFT', device_name: 'ZWIFT' }, { is_indoor: true, virtual_app: 'Zwift' }],
      ['an unknown app', { type: 'VirtualRide', source: 'OAUTH_CLIENT', oauth_client_name: 'HealthFit', device_name: undefined }, { is_indoor: true, virtual_app: undefined }],
      ['a trainer', { type: 'Ride', trainer: true, source: 'GARMIN_CONNECT', device_name: 'Garmin Edge 840' }, { is_indoor: true, virtual_app: undefined }],
      ['the road', { type: 'Ride', trainer: undefined, source: 'GARMIN_CONNECT', device_name: 'Garmin Edge 840' }, { is_indoor: false, virtual_app: undefined }],
    ])('tells indoor activities and their app: %s', async (_name, fields, expected) => {
      mockFetch.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        const body = path.startsWith('/api/v1/activity/')
          ? { ...mockActivity, ...fields }
          : path.endsWith('/sport-settings')
            ? mockSportSettings
            : path.endsWith('/custom-item') || path.endsWith('/gear')
              ? []
              : { athlete: { id: 'i12345', timezone: 'UTC' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });
      const { is_indoor, virtual_app } = await client.getActivitySummary('i113367711');
      expect({ is_indoor, virtual_app }).toEqual(expected);
    });

    it('resolves an activity gear id to its name from the gear list', async () => {
      const activity = { ...mockActivity, gear: { id: 'b9', name: null } };
      mockFetch.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        const body = path.endsWith('/gear')
          ? [{ id: 'b9', name: 'Salsa Journeyman' }, { id: 's1', name: 'HOKA Clifton 10' }]
          : path.startsWith('/api/v1/activity/')
            ? activity
            : path.endsWith('/sport-settings')
              ? mockSportSettings
              : path.endsWith('/custom-item')
                ? []
                : { athlete: { id: 'i12345', timezone: 'UTC' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });

      const result = await client.getActivity('i220648019');

      expect(result.gear).toBe('Salsa Journeyman');
    });

    it("gives an activity recorded away from home its true start, in the athlete's timezone", async () => {
      // A Peloton ride in Portland (PST) for an athlete in Denver (MST): the
      // local clock read 5:38, but it started at 6:38 Denver time.
      const activity = { ...mockActivity, start_date_local: '2026-12-05T05:38:07', start_date: '2026-12-05T13:38:07Z' };
      mockFetch.mockImplementation(async (url: string) => {
        const { pathname } = new URL(url);
        const body = pathname.endsWith('/activities')
          ? [activity]
          : pathname.endsWith('/streams')
            ? []
            : pathname.startsWith('/api/v1/activity/')
              ? activity
              : pathname.endsWith('/sport-settings')
                ? mockSportSettings
                : pathname.endsWith('/custom-item')
                  ? []
                  : { athlete: { id: 'i12345', timezone: 'America/Denver' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });

      expect((await client.getActivity('i220970244')).start_time).toBe('2026-12-05T06:38:07-07:00');
      const [listed] = await client.getActivities('2026-12-05', '2026-12-05', undefined, { skipExpensiveCalls: true });
      expect(listed.start_time).toBe('2026-12-05T06:38:07-07:00');
    });

    /** Answer every Intervals.icu call with `activity`, for an athlete in Denver. */
    function answerWith(activity: object) {
      mockFetch.mockImplementation(async (url: string) => {
        const { pathname } = new URL(url);
        const body = pathname.endsWith('/streams')
          ? []
          : pathname.startsWith('/api/v1/activity/')
            ? activity
            : pathname.endsWith('/sport-settings')
              ? mockSportSettings
              : pathname.endsWith('/custom-item')
                ? []
                : { athlete: { id: 'i12345', timezone: 'America/Denver' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });
    }

    it('ends an activity at its start plus elapsed time, pauses included', async () => {
      // The incident: a 30-minute run that ended at 6:53 PM MST, already Monday in UTC.
      answerWith({
        ...mockActivity,
        start_date_local: '2026-12-13T18:13:00',
        start_date: '2026-12-14T01:13:00Z',
        moving_time: 1800,
        elapsed_time: 2400,
      });

      const result = await client.getActivity('i1');
      expect(result.start_time).toBe('2026-12-13T18:13:00-07:00');
      expect(result.end_time).toBe('2026-12-13T18:53:00-07:00');
      expect(result.duration).toBe('0:30:00');
    });

    it('gives the end time the offset in force when the activity ended', async () => {
      // Starts in MDT, ends after the fall-back change at 2:00 AM on November 1, 2026.
      answerWith({
        ...mockActivity,
        start_date_local: '2026-11-01T01:30:00',
        start_date: '2026-11-01T07:30:00Z',
        elapsed_time: 3600,
      });

      const result = await client.getActivity('i1');
      expect(result.start_time).toBe('2026-11-01T01:30:00-06:00');
      expect(result.end_time).toBe('2026-11-01T01:30:00-07:00');
    });

    it('leaves the end time out without an elapsed time', async () => {
      const { elapsed_time: _elapsed, ...activity } = { ...mockActivity, elapsed_time: undefined };
      answerWith(activity);

      expect((await client.getActivity('i1')).end_time).toBeUndefined();
    });

    it('summarizes running dynamics, pedaling and CORE streams in one streams call, skipping them in bulk lists', async () => {
      const activity = {
        ...mockActivity,
        avg_lr_balance: 46.45,
        stream_types: ['time', 'watts', 'stance_time', 'vertical_ratio', 'left_right_balance', 'respiration', 'core_temperature'],
      };
      const dynamicsStreams = [
        { type: 'time', data: [0, 1, 2] },
        { type: 'stance_time', data: [260, 0, 264] },
        { type: 'vertical_ratio', data: [8.1, 8.3, 0] },
        { type: 'left_right_balance', data: [46, 47, 46] },
        { type: 'respiration', data: [35, 36, 37] },
        { type: 'core_temperature', data: [38.1, 38.3, 38.4] },
      ];
      mockFetch.mockImplementation(async (url: string) => {
        const { pathname, searchParams } = new URL(url);
        const body = pathname.endsWith('/streams') && searchParams.getAll('types').includes('stance_time')
          ? dynamicsStreams
          : pathname.endsWith('/streams')
            ? []
            : pathname.endsWith('/activities')
              ? [activity]
              : pathname.startsWith('/api/v1/activity/')
              ? activity
              : pathname.endsWith('/sport-settings')
                ? mockSportSettings
                : pathname.endsWith('/custom-item')
                  ? []
                  : { athlete: { id: 'i12345', timezone: 'UTC' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });

      const result = await client.getActivity('i113367711');

      const dynamicsCalls = mockFetch.mock.calls.filter(([url]) => new URL(url as string).searchParams.getAll('types').includes('stance_time'));
      expect(dynamicsCalls).toHaveLength(1);
      // The same call carries the streams the intervals read.
      expect(new URL(dynamicsCalls[0][0] as string).searchParams.getAll('types')).toEqual([
        'time', 'heat_strain_index', 'temp', 'watts', 'heartrate', 'cadence', 'velocity_smooth',
        'stance_time', 'vertical_ratio', 'left_right_balance', 'respiration', 'core_temperature',
      ]);
      expect(result.running_dynamics).toEqual({ ground_contact_time: '262 ms', vertical_ratio: '8.2%' });
      expect(result.pedaling).toEqual({ balance: { left: '53.5%', right: '46.5%' } });
      expect(result.average_respiration_rate).toBe('36.0 breaths/min');
      expect(result.median_core_temperature).toBe('38.3 °C');
      expect(result.max_core_temperature).toBe('38.4 °C');

      mockFetch.mockClear();
      const listed = await client.getActivities('2024-12-15', '2024-12-15', undefined, { skipExpensiveCalls: true });
      expect(listed).toHaveLength(1);
      expect(listed[0].running_dynamics).toBeUndefined();
      expect(mockFetch.mock.calls.some(([url]) => (url as string).includes('stance_time'))).toBe(false);
    });

    it('omits gear when its id is not in the gear list', async () => {
      const activity = { ...mockActivity, gear: { id: 'gone' } };
      mockFetch.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        const body = path.endsWith('/gear')
          ? [{ id: 'b9', name: 'Salsa Journeyman' }]
          : path.startsWith('/api/v1/activity/')
            ? activity
            : path.endsWith('/sport-settings')
              ? mockSportSettings
              : path.endsWith('/custom-item')
                ? []
                : { athlete: { id: 'i12345', timezone: 'UTC' } };
        return { ok: true, json: () => Promise.resolve(body) };
      });

      const result = await client.getActivity('i220648019');

      expect(result.gear).toBeUndefined();
    });

    it('should not fetch custom field definitions when the activity has no custom fields', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivity('i113367711');

      expect(result.custom_fields).toBeUndefined();
      const paths = mockFetch.mock.calls.map(([url]) => new URL(url as string).pathname);
      expect(paths.some((p) => p.endsWith('/custom-item'))).toBe(false);
    });

    it('should leave FORM Goggles fields undefined when not present on the activity', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockActivity),
        })
        .mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockSportSettings),
        });

      const result = await client.getActivity('i113367711');

      expect(result.form_score).toBeUndefined();
      expect(result.form_head_pitch).toBeUndefined();
      expect(result.form_peak_head_roll).toBeUndefined();
      expect(result.form_time_to_neutral).toBeUndefined();
      expect(result.form_set_pacing).toBeUndefined();
      expect(result.form_interval_pacing).toBeUndefined();
    });
  });

  describe('rowing and SkiErg', () => {
    // 200 W for 100 s, then 50 W for 100 s, with twice the samples in the first half.
    const time = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 120, 140, 160, 180, 200];
    const watts = time.map((t) => (t < 100 ? 200 : 50));
    const respond = (type: string) =>
      mockFetch.mockImplementation(async (url: string) => {
        const { pathname } = new URL(url);
        const interval = { type: 'WORK', group_id: 'g', start_time: 0, end_time: 100, moving_time: 100, distance: 400, average_speed: 4, average_cadence: 30, average_watts: null };
        const body = pathname.endsWith('/streams')
          ? [{ type: 'time', data: time }, { type: 'watts', data: watts }]
          : pathname.endsWith('/interval-stats')
            ? interval
            : pathname.endsWith('/intervals')
              ? { icu_intervals: [interval], icu_groups: [{ id: 'g', count: 1, average_speed: 4, average_cadence: 30, average_watts: null }] }
              : pathname.endsWith('/activity/i1')
                ? { id: 'i1', type, name: 'Erg', start_date_local: '2026-08-15T19:12:00', start_date: '2026-08-16T01:12:00Z', moving_time: 200, distance: 700, average_speed: 3.5, average_cadence: 28, stream_types: ['time', 'watts'] }
                : pathname.endsWith('/athlete/0') || pathname.endsWith('/profile')
                  ? { timezone: 'America/Denver' }
                  : [];
        return { ok: true, json: () => Promise.resolve(body) };
      });

    it.each(['Rowing', 'VirtualSki'])('gives a %s session pace per 500 m, stroke rate and average power', async (type) => {
      respond(type);
      const workout = await client.getActivity('i1');
      expect(workout).toMatchObject({
        activity_type: type === 'Rowing' ? 'Rowing' : 'Skiing',
        average_power: '125 W',
        average_pace: '2:23/500m',
        average_cadence: '28 spm',
      });
      const stats = { average_power: '200 W', average_pace: '2:05/500m', average_cadence: '30 spm' };
      expect(workout.intervals?.[0]).toMatchObject(stats);
      expect(workout.interval_groups?.[0]).toMatchObject(stats);
      expect(await client.getActivitySegment('i1', { to_minute: 100 / 60 })).toMatchObject(stats);
    });

    it('leaves the power of other sports as Intervals.icu gives it', async () => {
      respond('Ride');
      const workout = await client.getActivity('i1');
      expect(workout.average_power).toBeUndefined();
      expect(workout.average_pace).toBeUndefined();
      expect(workout.intervals?.[0].average_power).toBeUndefined();
      expect((await client.getActivitySegment('i1', { to_minute: 1 })).average_power).toBeUndefined();
    });
  });

  describe('getActivitySegment', () => {
    it('converts the window to sample indices and normalizes the stats', async () => {
      const time = Array.from({ length: 3601 }, (_, i) => i * 2); // 2 h at 0.5 Hz
      mockFetch.mockImplementation(async (url: string) => {
        const u = new URL(url);
        const body = u.pathname.endsWith('/streams')
          ? [{ type: 'time', data: time }]
          : u.pathname.endsWith('/interval-stats')
            ? { id: 0, type: 'WORK', start_time: 6000, end_time: 7200, moving_time: 1200, distance: 10000, average_watts: 250, average_heartrate: 150 }
            : { id: 'i1', type: 'Ride' };
        return { ok: true, json: () => Promise.resolve(body) };
      });

      const segment = await client.getActivitySegment('i1', { last_minutes: 20 });

      const statsUrl = new URL(mockFetch.mock.calls.map(([u]) => u as string).find((u) => u.includes('interval-stats'))!);
      // 7200 s total; last 20 min = 6000..7200 s = samples 3000..3600
      expect(statsUrl.searchParams.get('start_index')).toBe('3000');
      expect(statsUrl.searchParams.get('end_index')).toBe('3600');
      expect(segment.average_power).toBe('250 W');
      expect(segment.average_hr).toBe('150 bpm');
    });

    it('fails clearly without a time stream', async () => {
      mockFetch.mockImplementation(async (url: string) => {
        const body = new URL(url).pathname.endsWith('/streams') ? [] : { id: 'i1', type: 'Ride' };
        return { ok: true, json: () => Promise.resolve(body) };
      });
      await expect(client.getActivitySegment('i1', { from_minute: 5 })).rejects.toThrow(expect.objectContaining({ name: 'ToolInputError', message: expect.stringContaining('time stream') }));
    });
  });

  describe('getActivityPowerVsHR', () => {
    it('formats the power vs HR analysis', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          powerHr: 1.5432, powerHrFirst: 1.6, powerHrSecond: 1.52, decoupling: 4.98,
          powerHrZ2: 1.41, avgCadenceZ2: 88, hrLag: 30, warmup: 600, cooldown: 0,
        }),
      });

      const result = await client.getActivityPowerVsHR('i1', 'Ride');

      expect(new URL(mockFetch.mock.calls[0][0]).pathname).toBe('/api/v1/activity/i1/power-vs-hr');
      expect(result).toEqual({
        power_hr: 1.54,
        power_hr_first_half: 1.6,
        power_hr_second_half: 1.52,
        decoupling: '5.0%',
        power_hr_z2: 1.41,
        cadence_z2: '88 rpm',
        hr_lag: '30 s',
        warmup_excluded: '0:10:00',
        cooldown_excluded: undefined,
      });
    });

    it('returns null when there is nothing to compare', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) });
      expect(await client.getActivityPowerVsHR('i1', 'Run')).toBeNull();
    });
  });

  describe('getAthleteCurve', () => {
    it('requests only the range and model fields', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          list: [{
            id: 's0',
            start_date_local: '2024-11-04T00:00:00',
            end_date_local: '2025-11-02T00:00:00',
            powerModels: [{ type: 'MORTON_3P', criticalPower: 281 }],
          }],
        }),
      });

      const curve = await client.getAthleteCurve('power', 's0', 'Ride');

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.pathname).toBe('/api/v1/athlete/i12345/power-curves');
      expect(url.searchParams.get('curves')).toBe('s0');
      expect(url.searchParams.get('type')).toBe('Ride');
      expect(url.searchParams.get('fields')).toBe('list.id,list.start_date_local,list.end_date_local,list.powerModels');
      expect(curve).toEqual({
        start_date: '2024-11-04',
        end_date: '2025-11-02',
        power_models: [{ type: 'MORTON_3P', criticalPower: 281 }],
        pace_models: [],
      });
    });

    it('passes gap for pace curves and returns null when there is no curve', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ list: [] }) });

      expect(await client.getAthleteCurve('pace', 's1', 'Run', { gap: true })).toBeNull();
      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.pathname).toBe('/api/v1/athlete/i12345/pace-curves');
      expect(url.searchParams.get('gap')).toBe('true');
      expect(url.searchParams.get('fields')).toContain('list.paceModels');
    });
  });

  describe('getTotals', () => {
    it('requests the totals endpoint with comma-separated fields and groupBy=all by default', async () => {
      const response = {
        groupBy: 'all',
        rows: [],
        totals: { activities: 2, activity: { moving_time: { count: 2, total: 5400 } } },
      };
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(response) });

      const result = await client.getTotals({
        oldest: '2024-12-01',
        newest: '2024-12-15',
        activityFields: ['moving_time', 'distance'],
        type: 'Ride',
      });

      expect(result.totals?.activity?.moving_time?.total).toBe(5400);
      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.pathname).toBe('/api/v1/athlete/i12345/totals');
      expect(url.searchParams.get('oldest')).toBe('2024-12-01');
      expect(url.searchParams.get('newest')).toBe('2024-12-15');
      expect(url.searchParams.get('groupBy')).toBe('all');
      expect(url.searchParams.get('activityFields')).toBe('moving_time,distance');
      expect(url.searchParams.get('type')).toBe('Ride');
      expect(url.searchParams.has('wellnessFields')).toBe(false);
    });
  });

  describe('getFitnessMetrics', () => {
    const mockWellness = [
      { id: '1', date: '2024-12-14', ctl: 50, atl: 60 },
      { id: '2', date: '2024-12-15', ctl: 52, atl: 58 },
    ];

    it('should fetch and transform fitness metrics', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getFitnessMetrics('2024-12-14', '2024-12-15');

      expect(result).toHaveLength(2);
      expect(result[0].ctl).toBe(50);
      expect(result[0].atl).toBe(60);
      expect(result[0].tsb).toBe(-10); // CTL - ATL
      expect(result[1].tsb).toBe(-6);
    });
  });

  describe('getPlannedEvents', () => {
    const mockEvents = [
      {
        id: 1,
        uid: 'event-1',
        start_date_local: '2024-12-16T09:00:00',
        name: 'Threshold Intervals',
        description: 'Hard workout',
        type: 'Ride',
        category: 'WORKOUT',
        icu_training_load: 80,
        icu_intensity: 85,
        moving_time: 3600,
      },
      {
        id: 2,
        uid: 'event-2',
        start_date_local: '2024-12-17T10:00:00',
        name: 'Recovery Ride',
        category: 'WORKOUT',
        type: 'Ride',
        icu_training_load: 30,
      },
    ];

    it('should fetch and transform planned workouts (not races)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockEvents),
      });

      const result = await client.getPlannedEvents('2024-12-16', '2024-12-17');

      // Verify the API call fetches only WORKOUT category (not races)
      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/athlete/i12345/events');
      expect(callUrl).toContain('oldest=2024-12-16');
      expect(callUrl).toContain('newest=2024-12-17');
      expect(callUrl).toContain('category=WORKOUT');
      // Should NOT include race categories
      expect(callUrl).not.toContain('RACE_A');
      expect(callUrl).not.toContain('RACE_B');
      expect(callUrl).not.toContain('RACE_C');

      expect(result).toHaveLength(2);
      // Numeric event id (what update/delete accept), not the uid.
      expect(result[0].id).toBe('1');
      expect(result[0].name).toBe('Threshold Intervals');
      expect(result[0].expected_tss).toBe(80);
      // icu_intensity is a percentage; expected_if is a ratio like TrainerRoad's.
      expect(result[0].expected_if).toBe(0.85);
      expect(result[0].source).toBe('intervals.icu');
      expect(result[0].trainerroad_uid).toBeUndefined();
    });

    it('marks a run mirrored from TrainerRoad with its UID', async () => {
      const mirror = { ...mockEvents[0], type: 'Run', tags: ['domestique'], external_id: 'tr-1' };
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([mirror]) });

      const [workout] = await client.getPlannedEvents('2024-12-16', '2024-12-17');

      expect(workout.trainerroad_uid).toBe('tr-1');
    });
  });

  describe('authors', () => {
    const respond = (body: unknown) => mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(body) });
    const note = (id: number, created_by_id?: string, extra: object = {}) => ({
      id,
      category: 'NOTE',
      name: `Note ${id}`,
      description: `Text ${id}`,
      start_date_local: '2025-05-10T00:00:00',
      end_date_local: '2025-05-11T00:00:00',
      created_by_id,
      ...extra,
    });
    const day = '2025-05-10';

    it("tells the coach's notes from the athlete's and anyone else's", async () => {
      client.setCoachIdGetter(async () => 'i999');
      respond([note(1, 'i12345'), note(2, 'i999'), note(3, 'i777'), note(4)]);

      const result = await client.getAnnotations(day, day);

      expect(result.map((a) => a.written_by)).toEqual(['athlete', 'coach', 'other', undefined]);
      // The coach's come with their title only.
      expect(result.map((a) => a.description)).toEqual(['Text 1', undefined, 'Text 3', 'Text 4']);
      expect(result[1].name).toBe('Note 2');
    });

    it("never labels a coach's note as the athlete's when the coach can't be looked up", async () => {
      client.setCoachIdGetter(async () => {
        throw new Error('revoked');
      });
      respond([note(1, 'i999')]);

      expect((await client.getAnnotations(day, day))[0].written_by).toBe('other');
    });

    it("doesn't look up the coach when every note is the athlete's", async () => {
      const getter = vi.fn(async () => 'i999');
      client.setCoachIdGetter(getter);
      respond([note(1, 'i12345')]);

      await client.getAnnotations(day, day);
      expect(getter).not.toHaveBeenCalled();
    });

    it('shows a note for the week on every day of it', async () => {
      // Monday, May 5: Intervals.icu dates it that day alone.
      const week = note(1, 'i12345', { for_week: true, start_date_local: '2025-05-05T00:00:00', end_date_local: '2025-05-06T00:00:00' });
      respond([week]);
      expect(await client.getAnnotations('2025-05-11', '2025-05-11')).toMatchObject([{ start_date: '2025-05-05', end_date: '2025-05-11' }]);
      respond([week]);
      expect(await client.getAnnotations('2025-05-12', '2025-05-12')).toEqual([]);
    });

    it('labels activity comments, with their text whoever wrote them', async () => {
      client.setCoachIdGetter(async () => 'i999');
      const comment = (id: number, athlete_id: string, name: string) => ({
        id, athlete_id, name, created: `2025-05-10T0${id}:00:00Z`, type: 'TEXT', content: `Comment ${id}`, deleted: null,
      });
      respond([comment(1, 'i12345', 'Athlete'), { ...comment(2, 'i999', 'Coach'), deleted: '2025-05-10T03:00:00Z' }, comment(3, 'i999', 'Coach')]);

      expect((await client.getActivityNotes('i1')).notes).toMatchObject([
        { id: '1', author: 'Athlete', athlete_id: 'i12345', written_by: 'athlete', content: 'Comment 1' },
        { id: '3', author: 'Coach', athlete_id: 'i999', written_by: 'coach', content: 'Comment 3' },
      ]);
    });

    it('looks up whose key it has once', async () => {
      respond({ id: 'i999', name: 'Coach' });
      expect(await client.getKeyOwnerId()).toBe('i999');
      expect(await client.getKeyOwnerId()).toBe('i999');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe('https://intervals.icu/api/v1/athlete/0');
    });
  });

  describe('getAnnotations', () => {
    const rangeStart = '2025-05-10';
    const rangeEnd = '2025-05-10';

    function mockApi(events: unknown[]) {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(events),
      });
    }

    it('queries with the correct lookback window and category list', async () => {
      mockApi([]);

      await client.getAnnotations(rangeStart, rangeEnd);

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/athlete/i12345/events');
      // One-year lookback, so a long injury note that started months before still shows
      expect(callUrl).toContain('oldest=2024-05-10');
      expect(callUrl).toContain('newest=2025-05-10');
      // Categories sent uppercase to the API
      const decoded = decodeURIComponent(callUrl);
      expect(decoded).toContain('category=SICK,INJURED,HOLIDAY,NOTE,SEASON_START');
    });

    it('includes a single-day annotation that starts inside the range', async () => {
      mockApi([
        {
          id: 1,
          uid: 'note-1',
          start_date_local: '2025-05-10',
          name: 'Felt great',
          type: 'Note',
          category: 'NOTE',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: '1',
        category: 'Note',
        name: 'Felt great',
        description: undefined,
        start_date: '2025-05-10',
        end_date: undefined,
        training_availability: undefined,
      });
    });

    it('includes a multi-day annotation whose start_date is before the range but end_date overlaps it (the bug being fixed)', async () => {
      mockApi([
        {
          id: 2,
          uid: 'holiday-1',
          start_date_local: '2025-05-05',
          end_date_local: '2025-05-13T00:00:00',
          name: 'Beach trip',
          type: 'Holiday',
          category: 'HOLIDAY',
          training_availability: 'LIMITED',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: '2',
        category: 'Holiday',
        start_date: '2025-05-05',
        end_date: '2025-05-12',
        training_availability: 'Limited',
      });
    });

    it('excludes an annotation that ended before the range', async () => {
      mockApi([
        {
          id: 3,
          uid: 'sick-old',
          start_date_local: '2025-04-20',
          end_date_local: '2025-04-26T00:00:00',
          name: 'Cold',
          type: 'Sick',
          category: 'SICK',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(0);
    });

    it('excludes an annotation that starts after the range', async () => {
      mockApi([
        {
          id: 4,
          uid: 'future-holiday',
          start_date_local: '2025-05-20',
          end_date_local: '2025-05-26T00:00:00',
          name: 'Future trip',
          type: 'Holiday',
          category: 'HOLIDAY',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(0);
    });

    it('reads a midnight end as ending the day before, so a one-day entry has no end_date', async () => {
      mockApi([
        {
          id: 8,
          uid: 'one-day-midnight',
          start_date_local: '2025-05-10T00:00:00',
          end_date_local: '2025-05-11T00:00:00',
          name: 'FTP detection',
          category: 'NOTE',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(1);
      expect(result[0].start_date).toBe('2025-05-10');
      expect(result[0].end_date).toBeUndefined();
    });

    it('excludes an annotation whose last day was the day before the range', async () => {
      mockApi([
        {
          id: 9,
          uid: 'sick-yesterday',
          start_date_local: '2025-05-01T00:00:00',
          end_date_local: `${rangeStart}T00:00:00`,
          name: 'Cold',
          category: 'SICK',
          training_availability: 'UNAVAILABLE',
        },
      ]);

      expect(await client.getAnnotations(rangeStart, rangeEnd)).toHaveLength(0);
    });

    it('drops the end_date when it equals the start_date', async () => {
      mockApi([
        {
          id: 5,
          uid: 'one-day',
          start_date_local: '2025-05-10',
          end_date_local: '2025-05-10',
          name: 'Single day',
          type: 'Note',
          category: 'NOTE',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result[0].end_date).toBeUndefined();
    });

    it('handles datetime-format start_date_local values', async () => {
      mockApi([
        {
          id: 6,
          uid: 'dt-event',
          start_date_local: '2025-05-08T09:00:00',
          end_date_local: '2025-05-12T18:00:00',
          name: 'Injury flare',
          type: 'Injured',
          category: 'INJURED',
          training_availability: 'UNAVAILABLE',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        category: 'Injured',
        start_date: '2025-05-08',
        end_date: '2025-05-12',
        training_availability: 'Unavailable',
      });
    });

    it('skips events whose category is not an annotation category', async () => {
      mockApi([
        {
          id: 7,
          uid: 'workout-1',
          start_date_local: '2025-05-10',
          name: 'Bonus ride',
          type: 'Ride',
          category: 'WORKOUT',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(0);
    });

    it('normalizes SEASON_START events to category SeasonStart', async () => {
      mockApi([
        {
          id: 8,
          uid: 'season-2025',
          start_date_local: '2025-05-10',
          name: '2025 season',
          description: 'Block 1: base',
          type: 'Note',
          category: 'SEASON_START',
        },
      ]);

      const result = await client.getAnnotations(rangeStart, rangeEnd);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: '8',
        category: 'SeasonStart',
        name: '2025 season',
        description: 'Block 1: base',
        start_date: '2025-05-10',
      });
    });
  });

  describe('getRaces', () => {
    const rangeStart = '2025-05-10';
    const rangeEnd = '2025-06-10';
    const mockProfile = { athlete: { id: 'i12345', timezone: 'America/Denver' } };

    function mockApi(events: unknown[]) {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(events),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(mockProfile),
        });
    }

    it('queries /events with the RACE_A,RACE_B,RACE_C category list and the supplied range', async () => {
      mockApi([]);

      await client.getRaces(rangeStart, rangeEnd);

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/athlete/i12345/events');
      expect(callUrl).toContain(`oldest=${rangeStart}`);
      expect(callUrl).toContain(`newest=${rangeEnd}`);
      const decoded = decodeURIComponent(callUrl);
      expect(decoded).toContain('category=RACE_A,RACE_B,RACE_C');
    });

    it('maps RACE_A/B/C to priority A/B/C and ICU type to RaceSport', async () => {
      mockApi([
        {
          id: 1,
          uid: 'race-a',
          start_date_local: '2025-05-15T08:00:00',
          name: 'Boston Marathon',
          description: 'A goal',
          type: 'Run',
          category: 'RACE_A',
        },
        {
          id: 2,
          uid: 'race-b',
          start_date_local: '2025-05-22T07:30:00',
          name: 'Local Crit',
          type: 'Ride',
          category: 'RACE_B',
        },
        {
          id: 3,
          uid: 'race-c',
          start_date_local: '2025-06-01T10:00:00',
          name: 'Practice 5k Swim',
          type: 'Swim',
          category: 'RACE_C',
        },
      ]);

      const result = await client.getRaces(rangeStart, rangeEnd);

      expect(result).toHaveLength(3);
      expect(result[0]).toMatchObject({
        name: 'Boston Marathon',
        sport: 'Running',
        priority: 'A',
      });
      expect(result[1]).toMatchObject({
        // The numeric event id, which update/delete_calendar_event take.
        id: '2',
        name: 'Local Crit',
        sport: 'Cycling',
        priority: 'B',
      });
      expect(result[2]).toMatchObject({
        name: 'Practice 5k Swim',
        sport: 'Swimming',
        priority: 'C',
      });
    });

    it('emits scheduled_for as ISO 8601 with the athlete timezone offset', async () => {
      mockApi([
        {
          id: 1,
          uid: 'race-a',
          start_date_local: '2025-05-15T08:00:00',
          name: 'Boston Marathon',
          type: 'Run',
          category: 'RACE_A',
        },
      ]);

      const result = await client.getRaces(rangeStart, rangeEnd);
      // America/Denver is UTC-06:00 in May (MDT). Mountain DST applies.
      expect(result[0].scheduled_for).toMatch(/^2025-05-15T08:00:00[-+]\d{2}:\d{2}$/);
    });

    it('skips events whose category is not a race category', async () => {
      mockApi([
        {
          id: 99,
          uid: 'workout-1',
          start_date_local: '2025-05-15T08:00:00',
          name: 'Bonus ride',
          type: 'Ride',
          category: 'WORKOUT',
        },
      ]);

      const result = await client.getRaces(rangeStart, rangeEnd);
      expect(result).toHaveLength(0);
    });

    it('returns sport "Other" when ICU type is unrecognized', async () => {
      mockApi([
        {
          id: 7,
          uid: 'race-misc',
          start_date_local: '2025-05-15T08:00:00',
          name: 'Mystery race',
          type: 'SomeNewSport',
          category: 'RACE_B',
        },
      ]);

      const result = await client.getRaces(rangeStart, rangeEnd);
      expect(result[0].sport).toBe('Other');
    });

    it('returns an empty array when no events match', async () => {
      mockApi([]);

      const result = await client.getRaces(rangeStart, rangeEnd);
      expect(result).toEqual([]);
    });

    it('sorts results by scheduled_for ascending', async () => {
      mockApi([
        {
          id: 2,
          uid: 'b',
          start_date_local: '2025-06-01T10:00:00',
          name: 'Later',
          type: 'Run',
          category: 'RACE_B',
        },
        {
          id: 1,
          uid: 'a',
          start_date_local: '2025-05-15T08:00:00',
          name: 'Earlier',
          type: 'Run',
          category: 'RACE_A',
        },
      ]);

      const result = await client.getRaces(rangeStart, rangeEnd);
      expect(result.map((r) => r.name)).toEqual(['Earlier', 'Later']);
    });
  });

  describe('getTodayFitness', () => {
    it('should return today\'s fitness metrics', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = [{ id: '1', date: '2024-12-15', ctl: 55, atl: 50 }];

      // First call: getAthleteTimezone (fetches /profile)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      // Second call: getFitnessMetrics (fetches /wellness)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getTodayFitness();

      expect(result?.ctl).toBe(55);
      expect(result?.tsb).toBe(5);
    });

    it('should return null when no data', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };

      // First call: getAthleteTimezone (fetches /profile)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      // Second call: getFitnessMetrics (fetches /wellness)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([]),
      });

      const result = await client.getTodayFitness();

      expect(result).toBeNull();
    });
  });

  describe('getTodayWellness', () => {
    it('should return today\'s wellness data with weight', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = { id: '2024-12-15', weight: 74.5 };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getTodayWellness();

      expect(result?.weight).toBe('74.5 kg');
    });

    it('should return null when no wellness data for today', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      });

      const result = await client.getTodayWellness();

      expect(result).toBeNull();
    });

    it('throws on a failure other than 404, so an outage is not read as an empty day', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ athlete: { id: 'test', timezone: 'America/Denver' } }) });
      mockFetch.mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable', text: () => Promise.resolve('') });

      await expect(client.getTodayWellness()).rejects.toThrow();
    });

    it('should return null when only weight exists but is null', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = { id: '2024-12-15', weight: null }; // Null weight, no other fields

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getTodayWellness();

      // When no wellness fields have data, return null
      expect(result).toBeNull();
    });

    it('should return wellness with other fields when weight is null', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        weight: null,
        restingHR: 52,
        hrv: 38.5,
        sleepSecs: 28800,
        sleepQuality: 1,
        soreness: 2,
        fatigue: 2,
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getTodayWellness();

      expect(result).not.toBeNull();
      expect(result?.weight).toBeUndefined();
      expect(result?.resting_hr).toBe('52 bpm');
      expect(result?.hrv).toBe('39 ms');
      expect(result?.sleep_duration).toBe('8:00:00');
      expect(result?.sleep_quality).toBe('1 - Great');
      expect(result?.soreness).toBe('2 - Avg');
      expect(result?.fatigue).toBe('2 - Avg');
    });

    it('should return complete wellness data with all fields', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        weight: 74.5,
        restingHR: 51,
        hrv: 35.47,
        hrvSDNN: 45.2,
        sleepSecs: 29400,
        sleepScore: 87,
        sleepQuality: 1,
        avgSleepingHR: 48,
        soreness: 1,
        fatigue: 2,
        stress: 1,
        mood: 2,
        motivation: 2,
        injury: 1,
        hydration: 2,
        spO2: 98,
        systolic: 120,
        diastolic: 80,
        hydrationVolume: 2500,
        respiration: 16.73,
        readiness: 60,
        vo2max: 54,
        steps: 8500,
        comments: 'Feeling good today',
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockProfile),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getTodayWellness();

      expect(result).not.toBeNull();
      expect(result?.weight).toBe('74.5 kg');
      expect(result?.resting_hr).toBe('51 bpm');
      expect(result?.hrv).toBe('35 ms');
      expect(result?.hrv_sdnn).toBe('45 ms');
      expect(result?.sleep_duration).toBe('8:10:00');
      expect(result?.sleep_score).toBe(87);
      expect(result?.sleep_quality).toBe('1 - Great');
      expect(result?.avg_sleeping_hr).toBe('48 bpm');
      expect(result?.soreness).toBe('1 - Low');
      expect(result?.fatigue).toBe('2 - Avg');
      expect(result?.stress).toBe('1 - Low');
      expect(result?.mood).toBe('2 - Good');
      expect(result?.motivation).toBe('2 - High');
      expect(result?.injury).toBe('1 - None');
      expect(result?.hydration).toBe('2 - OK');
      expect(result?.spo2).toBe('98.0%');
      expect(result?.blood_pressure).toBe('120/80 mmHg');
      expect(result?.hydration_volume).toBe('2500 ml');
      expect(result?.respiration).toBe('16.7 breaths/min');
      expect(result?.readiness).toBe(60);
      expect(result?.vo2max).toBe('54.0 mL/kg/min');
      expect(result?.steps).toBe(8500);
      expect(result?.comments).toBe('Feeling good today');
    });

    it('maps nutrition macros (carbs, protein, fat_total) and omits null ones', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        kcalConsumed: 2400,
        carbohydrates: 280,
        protein: 150,
        fatTotal: null, // explicitly null — should be omitted
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });

      const result = await client.getTodayWellness();

      expect(result?.calories_consumed).toBe('2400 kcal');
      expect(result?.carbs).toBe('280 g');
      expect(result?.protein).toBe('150 g');
      expect(result?.fat_total).toBeUndefined();
    });

    it('attaches a per-field sources map from configured wellness providers', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        weight: 74.5,
        restingHR: 51,
        hrv: 35.47,
        sleepSecs: 29400,
        sleepScore: 87,
        soreness: 1,
      };
      const mockAthlete = {
        id: 'test',
        icu_garmin_wellness_keys: ['weight', 'restingHR', 'hrv'],
        whoop_wellness_keys: ['sleepSecs', 'sleepScore'],
        oura_wellness_keys: [],
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockAthlete) });

      const result = await client.getTodayWellness();

      expect(result?.sources).toEqual({
        weight: 'garmin',
        resting_hr: 'garmin',
        hrv: 'garmin',
        sleep_duration: 'whoop',
        sleep_score: 'whoop',
      });
      // soreness wasn't in any provider's keys → omitted (manual entry)
      expect(result?.sources?.soreness).toBeUndefined();
    });

    it('resolves overlapping provider keys with whoop > garmin > oura priority', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = { id: '2024-12-15', hrv: 40 };
      const mockAthlete = {
        id: 'test',
        // Same key configured under multiple providers — Whoop should win.
        oura_wellness_keys: ['hrv'],
        icu_garmin_wellness_keys: ['hrv'],
        whoop_wellness_keys: ['hrv'],
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockAthlete) });

      const result = await client.getTodayWellness();

      expect(result?.sources?.hrv).toBe('whoop');
    });

    it('omits sources when no providers have configured wellness keys', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = { id: '2024-12-15', weight: 74.5 };
      const mockAthlete = { id: 'test' }; // No *_wellness_keys arrays at all

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockAthlete) });

      const result = await client.getTodayWellness();

      expect(result?.weight).toBe('74.5 kg');
      expect(result?.sources).toBeUndefined();
    });

    it('surfaces heat_adaptation_score when present', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        weight: 74.5,
        CoreHeatAdaptationScore: 72,
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });

      const result = await client.getTodayWellness();

      expect(result?.heat_adaptation_score).toBe('72%');
    });

    it('omits heat_adaptation_score when null', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        weight: 74.5,
        CoreHeatAdaptationScore: null,
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });

      const result = await client.getTodayWellness();

      expect(result?.heat_adaptation_score).toBeUndefined();
    });

    it('attributes heat_adaptation_score to the core body temperature sensor', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        weight: 74.5,
        CoreHeatAdaptationScore: 72,
      };
      const mockAthlete = {
        id: 'test',
        icu_garmin_wellness_keys: ['weight'],
        whoop_wellness_keys: [],
        oura_wellness_keys: [],
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockAthlete) });

      const result = await client.getTodayWellness();

      expect(result?.sources).toEqual({
        weight: 'garmin',
        heat_adaptation_score: 'core body temperature sensor',
      });
    });

    it('emits sources map with only heat_adaptation_score when no providers contribute', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        CoreHeatAdaptationScore: 72,
      };
      const mockAthlete = { id: 'test' }; // No *_wellness_keys configured

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockAthlete) });

      const result = await client.getTodayWellness();

      expect(result?.heat_adaptation_score).toBe('72%');
      expect(result?.sources).toEqual({
        heat_adaptation_score: 'core body temperature sensor',
      });
    });

    it('lets a configured provider override the heat_adaptation_score fallback', async () => {
      const mockProfile = { athlete: { id: 'test', timezone: 'America/Denver' } };
      const mockWellness = {
        id: '2024-12-15',
        CoreHeatAdaptationScore: 72,
      };
      const mockAthlete = {
        id: 'test',
        icu_garmin_wellness_keys: ['CoreHeatAdaptationScore'],
        whoop_wellness_keys: [],
        oura_wellness_keys: [],
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockProfile) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockWellness) });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(mockAthlete) });

      const result = await client.getTodayWellness();

      expect(result?.sources?.heat_adaptation_score).toBe('garmin');
    });
  });

  describe('updateWellness', () => {
    it('issues a PUT to /wellness/{date} with the provided fields', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: '2026-05-07' }) });

      await client.updateWellness('2026-05-07', { CoreHeatAdaptationScore: 72 });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toContain('/athlete/i12345/wellness/2026-05-07');
      expect(init.method).toBe('PUT');
      expect(init.headers['Content-Type']).toBe('application/json');
      expect(init.headers.Authorization).toBe('Bearer test-api-key');
      expect(JSON.parse(init.body)).toEqual({ CoreHeatAdaptationScore: 72 });
    });

    it('sends only the fields provided (partial update)', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: '2026-05-07' }) });

      await client.updateWellness('2026-05-07', { CoreHeatAdaptationScore: 50 });

      const init = mockFetch.mock.calls[0][1];
      const body = JSON.parse(init.body);
      expect(body).toEqual({ CoreHeatAdaptationScore: 50 });
      expect(Object.keys(body)).toEqual(['CoreHeatAdaptationScore']);
    });

    it('returns the updated wellness record from the API', async () => {
      const updated = { id: '2026-05-07', weight: 74.5, CoreHeatAdaptationScore: 72 };
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(updated) });

      const result = await client.updateWellness('2026-05-07', { CoreHeatAdaptationScore: 72 });

      expect(result).toEqual(updated);
    });

    it('surfaces upstream errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('boom'),
      });

      await expect(
        client.updateWellness('2026-05-07', { CoreHeatAdaptationScore: 72 })
      ).rejects.toThrow();
    });
  });

  describe('estimated FTP in training load', () => {
    it('adds estimated FTP per sport to training load rows and the summary', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              id: '2026-12-08', ctl: 67.1, atl: 61.8, rampRate: -2.2, ctlLoad: 99, atlLoad: 99,
              sportInfo: [{ type: 'Ride', eftp: 249.4 }, { type: 'Run', eftp: 341 }, { type: 'Swim', eftp: null }],
            },
            {
              id: '2026-12-09', ctl: 67.9, atl: 66.9, rampRate: -1.7, ctlLoad: 100, atlLoad: 100,
              sportInfo: [{ type: 'Ride', eftp: 248 }],
            },
            { id: '2026-12-10', ctl: 66.3, atl: 58, rampRate: -2.9, ctlLoad: 0, atlLoad: 0 },
          ]),
      });

      const result = await client.getTrainingLoadTrends('2026-12-08', '2026-12-10');

      expect(result.data?.[0].eftp).toEqual([
        { sport: 'cycling', eftp: '249 W' },
        { sport: 'running', eftp: '341 W' },
      ]);
      expect(result.data?.[1].eftp).toEqual([{ sport: 'cycling', eftp: '248 W' }]);
      expect(result.data?.[2].eftp).toBeUndefined();
      expect(result.summary.current_eftp).toEqual([{ sport: 'cycling', eftp: '248 W' }]);
    });
  });

  describe('activity, gear and wellness write helpers', () => {
    const ok = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });

    it('getWellnessRecord GETs /wellness/{date}', async () => {
      mockFetch.mockResolvedValueOnce(ok({ id: '2026-12-10', sleepSecs: 27000 }));

      const record = await client.getWellnessRecord('2026-12-10');

      expect(mockFetch.mock.calls[0][0]).toContain('/athlete/i12345/wellness/2026-12-10');
      expect(record).toEqual({ id: '2026-12-10', sleepSecs: 27000 });
    });

    it('findGearByName matches case-insensitively and skips components', async () => {
      mockFetch.mockResolvedValueOnce(
        ok([
          { id: 'b1', name: 'Tarmac SL7' },
          { id: 'c1', name: 'tarmac sl7', component: true },
        ])
      );

      expect(await client.findGearByName('  TARMAC sl7 ')).toEqual({ id: 'b1', name: 'Tarmac SL7' });
      expect(mockFetch.mock.calls[0][0]).toContain('/athlete/i12345/gear');
    });

    it('findGearByName lists active gear when nothing matches', async () => {
      mockFetch.mockResolvedValueOnce(
        ok([
          { id: 'b1', name: 'Tarmac SL7' },
          { id: 's1', name: 'Old Shoes', retired: true },
          { id: 's2', name: 'Pegasus 41' },
          { id: 'c1', name: 'Chain', component: true },
        ])
      );

      expect(await client.findGearByName('Cervelo')).toEqual({ id: null, available: ['Tarmac SL7', 'Pegasus 41'] });
    });

    it('getActivityTags returns the activity tags or an empty list', async () => {
      mockFetch.mockResolvedValueOnce(ok({ id: 'i1', tags: ['commute'] }));
      expect(await client.getActivityTags('i1')).toEqual(['commute']);
      expect(mockFetch.mock.calls[0][0]).toContain('/activity/i1');

      mockFetch.mockResolvedValueOnce(ok({ id: 'i2', tags: null }));
      expect(await client.getActivityTags('i2')).toEqual([]);
    });

    it('addActivityComment POSTs the content to /activity/{id}/messages', async () => {
      mockFetch.mockResolvedValueOnce(ok({ id: 77 }));

      const result = await client.addActivityComment('i42', 'Legs felt heavy');

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toContain('/activity/i42/messages');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual({ content: 'Legs felt heavy' });
      expect(result).toEqual({ id: 77 });
    });

    it('createManualActivity POSTs to /athlete/{id}/activities/manual', async () => {
      mockFetch.mockResolvedValueOnce(ok({ id: 'i99', start_date_local: '2026-12-09T07:00:00' }));

      const activity = {
        start_date_local: '2026-12-09T07:00:00',
        type: 'WeightTraining',
        name: 'Gym',
        moving_time: 2700,
        icu_rpe: 6,
        tags: ['domestique'],
      };
      const result = await client.createManualActivity(activity);

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toContain('/athlete/i12345/activities/manual');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual(activity);
      expect(result.id).toBe('i99');
    });
  });

  describe('getWellnessTrends', () => {
    it('should return wellness trends for date range', async () => {
      const mockWellness = [
        { id: '2024-12-13', weight: 74.5 },
        { id: '2024-12-14', weight: 74.3 },
        { id: '2024-12-15', weight: 74.8 },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getWellnessTrends('2024-12-13', '2024-12-15');

      expect(result.period).toEqual({ start_date: '2024-12-13', end_date: '2024-12-15', days: 3 });
      expect(result.data).toHaveLength(3);
      expect(result.data[0].date).toBe('2024-12-13');
      expect(result.data[0].weight).toBe('74.5 kg');
    });

    it('should return wellness trends with all fields', async () => {
      const mockWellness = [
        {
          id: '2024-12-13',
          weight: 74.5,
          restingHR: 52,
          hrv: 38.5,
          sleepSecs: 27000,
          sleepScore: 85,
          sleepQuality: 1,
          soreness: 2,
          fatigue: 2,
          readiness: 70,
        },
        {
          id: '2024-12-15',
          weight: 74.8,
          restingHR: 50,
          hrv: 42.1,
          sleepSecs: 29700,
          sleepScore: 92,
          sleepQuality: 1,
          soreness: 1,
          fatigue: 1,
          readiness: 85,
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getWellnessTrends('2024-12-13', '2024-12-15');

      expect(result.data).toHaveLength(2);
      expect(result.data[0].date).toBe('2024-12-13');
      expect(result.data[0].weight).toBe('74.5 kg');
      expect(result.data[0].resting_hr).toBe('52 bpm');
      expect(result.data[0].hrv).toBe('39 ms');
      expect(result.data[0].sleep_duration).toBe('7:30:00');
      expect(result.data[0].sleep_score).toBe(85);
      expect(result.data[0].sleep_quality).toBe('1 - Great');
      expect(result.data[0].soreness).toBe('2 - Avg');
      expect(result.data[0].fatigue).toBe('2 - Avg');
      expect(result.data[0].readiness).toBe(70);
    });

    it('should handle empty wellness data', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([]),
      });

      const result = await client.getWellnessTrends('2024-12-13', '2024-12-15');

      expect(result.data).toHaveLength(0);
      expect(result.period.days).toBe(3);
    });

    it('should filter out entries with no wellness data', async () => {
      const mockWellness = [
        { id: '2024-12-13', weight: 74.5 },
        { id: '2024-12-14', weight: null }, // No wellness data, should be filtered out
        { id: '2024-12-15', weight: 74.8 },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getWellnessTrends('2024-12-13', '2024-12-15');

      // Only entries with wellness data should be included
      expect(result.data).toHaveLength(2);
      expect(result.data[0].date).toBe('2024-12-13');
      expect(result.data[0].weight).toBe('74.5 kg');
      expect(result.data[1].date).toBe('2024-12-15');
      expect(result.data[1].weight).toBe('74.8 kg');
    });

    it('should include entries with non-weight wellness data', async () => {
      const mockWellness = [
        { id: '2024-12-13', weight: 74.5 },
        { id: '2024-12-14', weight: null, restingHR: 52, hrv: 40.2 }, // No weight but has other data
        { id: '2024-12-15', weight: null }, // No data at all
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWellness),
      });

      const result = await client.getWellnessTrends('2024-12-13', '2024-12-15');

      expect(result.data).toHaveLength(2);
      expect(result.data[0].date).toBe('2024-12-13');
      expect(result.data[0].weight).toBe('74.5 kg');
      expect(result.data[1].date).toBe('2024-12-14');
      expect(result.data[1].weight).toBeUndefined();
      expect(result.data[1].resting_hr).toBe('52 bpm');
      expect(result.data[1].hrv).toBe('40 ms');
    });
  });

  // ============================================
  // Performance Curves
  // ============================================

  describe('getPowerCurves', () => {
    const mockPowerCurvesResponse = {
      after_kj: 0,
      secs: [5, 30, 60, 300, 1200, 3600],
      curves: [
        {
          id: 'i113367711',
          start_date_local: '2025-12-22T16:54:12',
          weight: 73.5,
          watts: [850, 450, 350, 280, 260, 220],
        },
        {
          id: 'i113367712',
          start_date_local: '2025-12-20T14:30:00',
          weight: 73.5,
          watts: [800, 420, 340, 290, 270, 230],
        },
      ],
    };

    it('should fetch and transform power curves', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockPowerCurvesResponse),
      });

      const result = await client.getPowerCurves('2025-12-01', '2025-12-22', 'Ride');

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/activity-power-curves');
      expect(callUrl).toContain('oldest=2025-12-01');
      expect(callUrl).toContain('newest=2025-12-22');
      expect(callUrl).toContain('type=Ride');

      expect(result.durations).toEqual([5, 30, 60, 300, 1200, 3600]);
      expect(result.activities).toHaveLength(2);
    });

    it('should include activity data with watts and W/kg', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockPowerCurvesResponse),
      });

      const result = await client.getPowerCurves('2025-12-01', '2025-12-22');

      const firstActivity = result.activities[0];
      expect(firstActivity.activity_id).toBe('i113367711');
      expect(firstActivity.date).toBe('2025-12-22T16:54:12');
      expect(firstActivity.weight_kg).toBe(73.5);
      expect(firstActivity.curve).toHaveLength(6);
    });

    it('should calculate watts per kg correctly', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockPowerCurvesResponse),
      });

      const result = await client.getPowerCurves('2025-12-01', '2025-12-22');

      const firstPoint = result.activities[0].curve[0];
      expect(firstPoint.duration_seconds).toBe(5);
      expect(firstPoint.duration_label).toBe('5s');
      expect(firstPoint.watts).toBe(850);
      // 850 / 73.5 ≈ 11.56
      expect(firstPoint.watts_per_kg).toBeCloseTo(11.56, 1);
    });

    it('should format duration labels correctly', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockPowerCurvesResponse),
      });

      const result = await client.getPowerCurves('2025-12-01', '2025-12-22');

      const labels = result.activities[0].curve.map((p) => p.duration_label);
      expect(labels).toEqual(['5s', '30s', '1min', '5min', '20min', '1hr']);
    });

    it('should pass custom durations when provided', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ secs: [5, 7200], curves: [] }),
      });

      await client.getPowerCurves('2025-12-01', '2025-12-22', 'Ride', [5, 7200]);

      const callUrl = mockFetch.mock.calls[0][0] as string;
      // URL encodes comma as %2C
      expect(callUrl).toContain('secs=5%2C7200');
    });
  });

  describe('getPaceCurves', () => {
    const mockPaceCurvesResponse = {
      distances: [400, 1000, 1609, 5000, 10000],
      gap: false,
      curves: [
        {
          id: 'i113367711',
          start_date_local: '2025-12-22T07:00:00',
          weight: 73.5,
          secs: [72, 195, 320, 1020, 2100], // Time to cover each distance
        },
      ],
    };

    it('should fetch and transform pace curves', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockPaceCurvesResponse),
      });

      const result = await client.getPaceCurves(
        '2025-12-01',
        '2025-12-22',
        'Run',
        [400, 1000, 1609, 5000, 10000]
      );

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/activity-pace-curves');
      expect(callUrl).toContain('type=Run');
      // URL encodes comma as %2C
      expect(callUrl).toContain('distances=400%2C1000%2C1609%2C5000%2C10000');

      expect(result.distances).toEqual([400, 1000, 1609, 5000, 10000]);
      expect(result.gap_adjusted).toBe(false);
      expect(result.activities).toHaveLength(1);
    });

    it('should format running pace correctly', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockPaceCurvesResponse),
      });

      const result = await client.getPaceCurves(
        '2025-12-01',
        '2025-12-22',
        'Run',
        [400, 1000, 1609, 5000, 10000]
      );

      const firstActivity = result.activities[0];
      expect(firstActivity.curve[0].distance_meters).toBe(400);
      expect(firstActivity.curve[0].distance_label).toBe('400m');
      expect(firstActivity.curve[0].time_seconds).toBe(72);
      // 72 seconds for 400m = 3:00/km pace
      expect(firstActivity.curve[0].pace).toBe('3:00/km');
    });

    it('should format swimming pace correctly', async () => {
      const mockSwimCurves = {
        distances: [100, 200, 400],
        gap: false,
        curves: [
          {
            id: 'swim1',
            start_date_local: '2025-12-22T07:00:00',
            weight: 73.5,
            secs: [90, 195, 420], // Time in seconds
          },
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSwimCurves),
      });

      const result = await client.getPaceCurves(
        '2025-12-01',
        '2025-12-22',
        'Swim',
        [100, 200, 400]
      );

      const firstPoint = result.activities[0].curve[0];
      expect(firstPoint.distance_meters).toBe(100);
      expect(firstPoint.distance_label).toBe('100m');
      // 90 seconds for 100m = 1:30/100m pace
      expect(firstPoint.pace).toBe('1:30/100m');
    });

    it('should pass GAP parameter when specified', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ distances: [], gap: true, curves: [] }),
      });

      await client.getPaceCurves('2025-12-01', '2025-12-22', 'Run', [1000], true);

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('gap=true');
    });
  });

  describe('getHRCurves', () => {
    const mockHRCurvesResponse = {
      secs: [5, 30, 60, 300, 1200, 3600],
      curves: [
        {
          id: 'i113367711',
          start_date_local: '2025-12-22T16:54:12',
          weight: 73.5,
          bpm: [185, 178, 172, 165, 158, 150],
        },
        {
          id: 'i113367712',
          start_date_local: '2025-12-20T14:30:00',
          weight: 73.5,
          bpm: [182, 175, 170, 162, 155, 148],
        },
      ],
    };

    it('should fetch and transform HR curves', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockHRCurvesResponse),
      });

      const result = await client.getHRCurves('2025-12-01', '2025-12-22');

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('/activity-hr-curves');
      expect(callUrl).toContain('oldest=2025-12-01');
      expect(callUrl).toContain('newest=2025-12-22');

      expect(result.durations).toEqual([5, 30, 60, 300, 1200, 3600]);
      expect(result.activities).toHaveLength(2);
    });

    it('should include activity HR data', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockHRCurvesResponse),
      });

      const result = await client.getHRCurves('2025-12-01', '2025-12-22');

      const firstActivity = result.activities[0];
      expect(firstActivity.activity_id).toBe('i113367711');
      expect(firstActivity.date).toBe('2025-12-22T16:54:12');
      expect(firstActivity.curve).toHaveLength(6);
      expect(firstActivity.curve[0].bpm).toBe(185);
    });

    it('should format duration labels correctly', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockHRCurvesResponse),
      });

      const result = await client.getHRCurves('2025-12-01', '2025-12-22');

      const labels = result.activities[0].curve.map((p) => p.duration_label);
      expect(labels).toEqual(['5s', '30s', '1min', '5min', '20min', '1hr']);
    });

    it('should filter by sport type when specified', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockHRCurvesResponse),
      });

      await client.getHRCurves('2025-12-01', '2025-12-22', 'Ride');

      const callUrl = mockFetch.mock.calls[0][0] as string;
      expect(callUrl).toContain('type=Ride');
    });

    it('should pass custom durations when provided', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ secs: [5, 60], curves: [] }),
      });

      await client.getHRCurves('2025-12-01', '2025-12-22', undefined, [5, 60]);

      const callUrl = mockFetch.mock.calls[0][0] as string;
      // URL encodes comma as %2C
      expect(callUrl).toContain('secs=5%2C60');
    });
  });

  // ============================================
  // Athlete Profile & Unit Preferences
  // ============================================

  describe('getAthleteProfile', () => {
    it('should fetch athlete profile with unit preferences', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          name: 'Test Athlete',
          city: 'Boston',
          state: 'MA',
          country: 'USA',
          timezone: 'America/New_York',
          sex: 'M',
          measurement_preference: 'meters',
          weight_pref_lb: false,
          fahrenheit: false,
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.id).toBe('i12345');
      expect(result.name).toBe('Test Athlete');
      expect(result.unit_preferences).toEqual({
        system: 'metric',
        weight: 'kg',
        temperature: 'celsius',
        wind: 'kmh',
        precipitation: 'mm',
        height: 'cm',
      });
    });

    it('should handle imperial system with overrides', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          measurement_preference: 'feet',
          weight_pref_lb: true,
          fahrenheit: true,
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.unit_preferences).toEqual({
        system: 'imperial',
        weight: 'lb',
        temperature: 'fahrenheit',
        wind: 'mph',
        precipitation: 'inches',
        height: 'feet',
      });
    });

    it('should handle metric system with lb/fahrenheit overrides', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          measurement_preference: 'meters',
          weight_pref_lb: true,
          fahrenheit: true,
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.unit_preferences).toEqual({
        system: 'metric',
        weight: 'lb',
        temperature: 'fahrenheit',
        wind: 'kmh',
        precipitation: 'mm',
        height: 'cm',
      });
    });

    it('honors wind_speed, rain, and height_units overrides independently of system', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          measurement_preference: 'meters',
          wind_speed: 'BFT',
          rain: 'INCHES',
          height_units: 'FEET',
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.unit_preferences).toEqual({
        system: 'metric',
        weight: 'kg',
        temperature: 'celsius',
        wind: 'bft',
        precipitation: 'inches',
        height: 'feet',
      });
    });

    it('maps every wind_speed enum value', async () => {
      const cases: Array<['KMH' | 'MPS' | 'KNOTS' | 'MPH' | 'BFT', string]> = [
        ['KMH', 'kmh'],
        ['MPS', 'mps'],
        ['KNOTS', 'knots'],
        ['MPH', 'mph'],
        ['BFT', 'bft'],
      ];
      for (const [raw, expected] of cases) {
        const c = new IntervalsClient({ accessToken: 'test-api-key', athleteId: 'i12345' });
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            id: 'i12345',
            measurement_preference: 'meters',
            wind_speed: raw,
          }),
        });
        const result = await c.getAthleteProfile();
        expect(result.unit_preferences?.wind).toBe(expected);
      }
    });

    it('should include date of birth and age when set', async () => {
      // Mock a date of birth that will give a predictable age
      const dob = '1990-06-15';
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          icu_date_of_birth: dob,
          measurement_preference: 'meters',
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.date_of_birth).toBe(dob);
      expect(result.age).toBeDefined();
      expect(typeof result.age).toBe('number');
      expect(result.age).toBeGreaterThan(30);
    });

    it("counts a birthday by the athlete's own date, not the server's", async () => {
      vi.useFakeTimers();
      // 03:00 UTC on June 15 is still June 14 in Los Angeles.
      vi.setSystemTime(new Date('2026-06-15T03:00:00Z'));
      try {
        const profile = (timezone: string) => ({
          ok: true,
          json: () => Promise.resolve({ id: 'i12345', icu_date_of_birth: '1990-06-15', timezone, measurement_preference: 'meters' }),
        });
        mockFetch.mockResolvedValueOnce(profile('America/Los_Angeles'));
        expect((await new IntervalsClient({ accessToken: 'k', athleteId: 'i12345' }).getAthleteProfile()).age).toBe(35);
        mockFetch.mockResolvedValueOnce(profile('Europe/Madrid'));
        expect((await new IntervalsClient({ accessToken: 'k', athleteId: 'i12345' }).getAthleteProfile()).age).toBe(36);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should not include date of birth or age when not set', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          measurement_preference: 'meters',
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.date_of_birth).toBeUndefined();
      expect(result.age).toBeUndefined();
    });

    it('should default to metric when measurement_preference is not set', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
        }),
      });

      const result = await client.getAthleteProfile();

      expect(result.unit_preferences).toEqual({
        system: 'metric',
        weight: 'kg',
        temperature: 'celsius',
        wind: 'kmh',
        precipitation: 'mm',
        height: 'cm',
      });
    });
  });

  describe('getUnitPreferences', () => {
    it('should cache unit preferences after first fetch', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'i12345',
          measurement_preference: 'meters',
          weight_pref_lb: false,
          fahrenheit: false,
        }),
      });

      // First call
      const result1 = await client.getUnitPreferences();
      // Second call
      const result2 = await client.getUnitPreferences();

      expect(result1).toEqual(result2);
      // Should only fetch once due to caching
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('profile and plan extras', () => {
    const route = (bodies: Record<string, unknown>) =>
      mockFetch.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        const key = Object.keys(bodies).find((k) => path.endsWith(k));
        const body = key ? bodies[key] : { id: 'i12345', timezone: 'UTC' };
        return { ok: true, json: () => Promise.resolve(body) };
      });

    it('lists gear without components, flagging retired gear', async () => {
      route({
        '/gear': [
          { id: 'b1', type: 'Bike', name: 'Canyon Aeroad', distance: 1234567, time: 180000, activities: 120 },
          { id: 'c1', type: 'Chain', name: 'Chain', component: true },
          { id: 's1', type: 'Shoes', name: 'Old shoes', distance: 800000, retired: '2024-01-01' },
        ],
      });

      const gear = await client.getGear();

      expect(gear).toEqual([
        { name: 'Canyon Aeroad', type: 'Bike', distance: '1234.6 km', time: '50:00:00', activities: 120 },
        { name: 'Old shoes', type: 'Shoes', distance: '800.0 km', retired: true },
      ]);
    });

    it('lists season starts oldest first', async () => {
      route({
        '/events': [
          { id: 2, name: '2025', start_date_local: '2025-01-01T00:00:00', category: 'SEASON_START', type: 'Ride' },
          { id: 1, name: '2024', start_date_local: '2024-01-01T00:00:00', category: 'SEASON_START', type: 'Ride' },
        ],
      });

      const seasons = await client.getSeasons();

      expect(seasons).toEqual([
        { name: '2024', start_date: '2024-01-01' },
        { name: '2025', start_date: '2025-01-01' },
      ]);
      const eventsCall = mockFetch.mock.calls.map((c) => c[0] as string).find((u) => u.includes('/events'))!;
      expect(new URL(eventsCall).searchParams.get('category')).toBe('SEASON_START');
    });

    it('maps weekly targets with formatted time and distance', async () => {
      route({
        '/events': [
          { id: 9, name: 'Build week', start_date_local: '2024-12-16T00:00:00', category: 'TARGET', type: 'Ride', load_target: 450, time_target: 36000, distance_target: 250000 },
        ],
      });

      const targets = await client.getWeeklyTargets('2024-12-18', '2024-12-25');

      expect(targets).toEqual([
        { id: '9', week_start: '2024-12-16', name: 'Build week', sport: 'Cycling', load: 450, time: '10:00:00', distance: '250.0 km' },
      ]);
      const url = new URL(mockFetch.mock.calls[0][0] as string);
      expect(url.searchParams.get('oldest')).toBe('2024-12-12');
      expect(url.searchParams.get('category')).toBe('TARGET');
    });

    it('lists custom wellness fields and adds their values to wellness', async () => {
      route({
        '/custom-item': [
          { id: 1, type: 'INPUT_FIELD', name: 'Caffeine', content: { code: 'Caffeine', units: 'mg' } },
          { id: 2, type: 'ACTIVITY_FIELD', name: 'Gut Feel', content: { code: 'GutFeel' } },
          { id: 3, type: 'INPUT_FIELD', name: 'Whoop Recovery', content: { code: 'WhoopRecovery', units: '%' } },
        ],
        '/wellness': [
          // WhoopRecovery is Domestique's Whoop copy: stays out (tools read Whoop live)
          { id: '2024-12-14', weight: 74.5, Caffeine: 200, CoreHeatAdaptationScore: 40, WhoopRecovery: 82 },
        ],
      });

      expect(await client.getWellnessCustomFields()).toEqual([{ code: 'Caffeine', name: 'Caffeine', units: 'mg' }]);
      const trends = await client.getWellnessTrends('2024-12-14', '2024-12-14');
      expect(trends.data[0].custom_fields).toEqual([{ name: 'Caffeine', value: '200 mg' }]);
    });

    it('tells whether the athlete created a wellness or activity field', async () => {
      route({
        '/custom-item': [
          { id: 1, type: 'INPUT_FIELD', name: 'Whoop Strain', content: { code: 'WhoopStrain' } },
          { id: 2, type: 'ACTIVITY_FIELD', name: 'Whoop Workout Strain', content: { code: 'WhoopWorkoutStrain' } },
        ],
      });

      expect(await client.hasCustomField('wellness', 'WhoopStrain')).toBe(true);
      expect(await client.hasCustomField('activity', 'WhoopWorkoutStrain')).toBe(true);
      expect(await client.hasCustomField('activity', 'WhoopStrain')).toBe(false);
      expect(await client.hasCustomField('wellness', 'WhoopRecovery')).toBe(false);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('throws, rather than guessing, when the custom fields or the timezone cannot be read', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 500, text: () => Promise.resolve('') });
      await expect(client.hasCustomField('wellness', 'WhoopStrain')).rejects.toThrow();
      await expect(client.getAthleteTimezoneStrict()).rejects.toThrow();
      expect(await client.getAthleteTimezone()).toBe('UTC');
    });

    it('keeps the last known timezone when a refresh fails', async () => {
      vi.useFakeTimers();
      try {
        mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve({ athlete: { id: 'i1', timezone: 'America/Denver' } }) });
        expect(await client.getAthleteTimezone()).toBe('America/Denver');

        mockFetch.mockResolvedValue({ ok: false, status: 403, text: () => Promise.resolve('') });
        vi.advanceTimersByTime(48 * 3600_000);

        expect(await client.getAthleteTimezone()).toBe('America/Denver');
        await expect(client.getAthleteTimezoneStrict()).rejects.toThrow();
      } finally {
        vi.useRealTimers();
      }
    });

    it('adds model values, load priority and warmup/cooldown to sport settings', async () => {
      route({
        '/sport-settings': [
          { id: 1, athlete_id: 'i12345', types: ['Ride', 'VirtualRide'], ftp: 280, w_prime: 20500, p_max: 1100, load_order: 'POWER_HR_PACE', warmup_time: 600, cooldown_time: 300 },
        ],
      });

      const result = await client.getSportSettingsForSport('cycling');

      expect(result?.settings).toMatchObject({
        w_prime: '21 kJ',
        pmax: '1100 W',
        load_priority: ['power', 'heart rate', 'pace'],
        warmup: '0:10:00',
        cooldown: '0:05:00',
      });
    });
  });

  describe('getSportSettingsForSport', () => {
    it('should return cycling settings', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getSportSettingsForSport('cycling');

      expect(result).toBeDefined();
      expect(result?.sport).toBe('cycling');
      expect(result?.types).toContain('Ride');
      expect(result?.settings).toBeDefined();
    });

    it('should return running settings', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSportSettings),
      });

      const result = await client.getSportSettingsForSport('running');

      expect(result).toBeDefined();
      expect(result?.sport).toBe('running');
      expect(result?.types).toContain('Run');
    });

    it('should return null for sport with no settings', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([]),
      });

      const result = await client.getSportSettingsForSport('swimming');

      expect(result).toBeNull();
    });

    it('should include FTP in cycling settings', async () => {
      const cyclingSettings = [{
        id: 1,
        athlete_id: 'i12345',
        types: ['Ride', 'VirtualRide'],
        ftp: 280,
        indoor_ftp: 290,
        lthr: 165,
        max_hr: 190,
        hr_zone_names: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'],
        hr_zones: [130, 145, 160, 175, 190],
        power_zone_names: ['Active Recovery', 'Endurance', 'Tempo', 'Threshold', 'VO2Max'],
        power_zones: [55, 75, 90, 105, 120],
      }];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(cyclingSettings),
      });

      const result = await client.getSportSettingsForSport('cycling');

      expect(result?.settings.ftp).toBe('280 W');
      expect(result?.settings.indoor_ftp).toBe('290 W');
      expect(result?.settings.lthr).toBe('165 bpm');
      expect(result?.settings.max_hr).toBe('190 bpm');
      expect(result?.settings.hr_zones).toBeDefined();
      expect(result?.settings.power_zones).toBeDefined();
    });

    it('does not throw when there are more power zone names than boundaries', async () => {
      const settings = [{
        id: 1,
        athlete_id: 'i12345',
        types: ['Ride'],
        ftp: 280,
        power_zone_names: ['Z1', 'Z2', 'Z3', 'Z4'],
        power_zones: [55, 75, 90],
      }];
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(settings) });

      const result = await client.getSportSettingsForSport('cycling');

      expect(result?.settings.power_zones?.map((z) => z.name)).toEqual(['Z1', 'Z2', 'Z3']);
    });

    it('should handle null sweet_spot bounds (e.g., for non-cycling sports)', async () => {
      const runningSettings = [{
        id: 2,
        athlete_id: 'i12345',
        types: ['Run'],
        sweet_spot_min: null,
        sweet_spot_max: null,
        lthr: 165,
        max_hr: 195,
        hr_zone_names: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'],
        hr_zones: [130, 145, 160, 175, 195],
      }];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(runningSettings),
      });

      const result = await client.getSportSettingsForSport('running');

      expect(result?.settings.sweet_spot_min).toBeUndefined();
      expect(result?.settings.sweet_spot_max).toBeUndefined();
      expect(result?.settings.lthr).toBe('165 bpm');
      expect(result?.settings.max_hr).toBe('195 bpm');
    });

    it('formats threshold pace and pace zones in MINS_MILE (not raw speed)', async () => {
      // 7:00/mi threshold = 1609.344 m / 420 s ≈ 3.8318 m/s
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{
          id: 2,
          types: ['Run'],
          threshold_pace: 1609.344 / 420,
          pace_units: 'MINS_MILE',
          pace_zones: [80, 100, 999],
          pace_zone_names: ['Easy', 'Threshold', 'Fast'],
        }]),
      });

      const result = await client.getSportSettingsForSport('running');

      expect(result?.settings.threshold_pace).toBe('7:00/mi');
      expect(result?.settings.pace_zones).toEqual([
        expect.objectContaining({ name: 'Easy', slow_pace: null, fast_pace: '8:45/mi' }), // 420 / 0.8
        expect.objectContaining({ name: 'Threshold', slow_pace: '8:45/mi', fast_pace: '7:00/mi' }),
        expect.objectContaining({ name: 'Fast', slow_pace: '7:00/mi', fast_pace: null }),
      ]);
    });

    it('formats a yard-pool swim threshold pace per 100yd', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{ id: 3, types: ['Swim'], threshold_pace: 91.44 / 95, pace_units: 'SECS_100Y' }]),
      });
      const result = await client.getSportSettingsForSport('swimming');
      expect(result?.settings.threshold_pace).toBe('1:35/100yd');
    });
  });

  describe('non-finite numbers', () => {
    it('leaves out an interval value that Intervals.icu sends as "NaN"', async () => {
      const interval = { type: 'WORK', start_time: 0, end_time: 60, moving_time: 60, distance: 500, average_heartrate: 140 };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            icu_intervals: [
              { ...interval, id: 1, average_watts: 200, decoupling: 1.5 },
              // A few seconds with heart rate but no power, at the end of a ride
              { ...interval, id: 2, average_watts: null, decoupling: 'NaN' },
            ],
            icu_groups: [],
          }),
      });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) });

      const { intervals } = await client.getActivityIntervals('i1');

      expect(intervals.map((i) => i.hr_decoupling)).toEqual(['1.5%', undefined]);
      expect(intervals[1].average_hr).toBe('140 bpm');
    });
  });

  describe('getActivityIntervals with heat metrics', () => {
    it('should include heat metrics in intervals when heat data is available', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            label: 'Interval 1',
            start_time: 100,
            end_time: 200,
            moving_time: 100,
            distance: 1000,
            average_watts: 250,
            max_watts: 300,
          },
          {
            id: 2,
            type: 'RECOVERY',
            label: 'Recovery 1',
            start_time: 200,
            end_time: 300,
            moving_time: 100,
            distance: 500,
            average_watts: 100,
            max_watts: 150,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 110, 120, 150, 180, 200, 250, 300],
        },
        {
          type: 'heat_strain_index',
          data: [0, 1.0, 2.0, null, 3.0, 4.0, 5.0, 2.5, 1.5, 0.5],
        },
      ];

      // First call: getActivityIntervals endpoint
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      // Second call: heat strain streams endpoint
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      expect(result.intervals).toHaveLength(2);

      // First interval (100-200 seconds) should have heat metrics
      // Data points at times 100, 120, 150, 180, 200 with HSI values 2.0, 3.0, 4.0, 5.0, 2.5
      const interval1 = result.intervals[0];
      expect(interval1.min_heat_strain_index).toBe(2.0);
      expect(interval1.max_heat_strain_index).toBe(5.0);
      // Median of [2.0, 3.0, 4.0, 5.0, 2.5] sorted = [2.0, 2.5, 3.0, 4.0, 5.0] = 3.0
      expect(interval1.median_heat_strain_index).toBe(3.0);
      expect(interval1.start_heat_strain_index).toBe(2.0);
      expect(interval1.end_heat_strain_index).toBe(2.5);

      // Second interval (200-300 seconds) should have heat metrics
      // Data points at times 200, 250, 300 with HSI values 2.5, 1.5, 0.5
      const interval2 = result.intervals[1];
      expect(interval2.min_heat_strain_index).toBe(0.5);
      expect(interval2.max_heat_strain_index).toBe(2.5);
      // Median of [2.5, 1.5, 0.5] sorted = [0.5, 1.5, 2.5] = 1.5
      expect(interval2.median_heat_strain_index).toBe(1.5);
      expect(interval2.start_heat_strain_index).toBe(2.5);
      expect(interval2.end_heat_strain_index).toBe(0.5);
    });

    it('should not include heat metrics when heat data is unavailable', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            label: 'Interval 1',
            start_time: 100,
            end_time: 200,
            moving_time: 100,
            distance: 1000,
            average_watts: 250,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 150, 200],
        },
        {
          type: 'power',
          data: [100, 200, 250, 300, 200],
        },
      ];

      // First call: getActivityIntervals endpoint
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      // Second call: streams endpoint (no heat strain data)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      expect(result.intervals).toHaveLength(1);
      const interval = result.intervals[0];
      expect(interval.min_heat_strain_index).toBeUndefined();
      expect(interval.max_heat_strain_index).toBeUndefined();
      expect(interval.median_heat_strain_index).toBeUndefined();
      expect(interval.start_heat_strain_index).toBeUndefined();
      expect(interval.end_heat_strain_index).toBeUndefined();
    });

    it('should handle intervals with no matching heat data points', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            start_time: 500, // No heat data in this time range
            end_time: 600,
            moving_time: 100,
            distance: 1000,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 150, 200],
        },
        {
          type: 'heat_strain_index',
          data: [1.0, 2.0, 3.0, 4.0, 5.0],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      const interval = result.intervals[0];
      expect(interval.min_heat_strain_index).toBeUndefined();
      expect(interval.max_heat_strain_index).toBeUndefined();
      expect(interval.median_heat_strain_index).toBeUndefined();
    });

    it('should handle heat stream fetch failure gracefully', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            start_time: 100,
            end_time: 200,
            moving_time: 100,
            distance: 1000,
          },
        ],
        icu_groups: [],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      });

      const result = await client.getActivityIntervals('i113367711');

      expect(result.intervals).toHaveLength(1);
      const interval = result.intervals[0];
      expect(interval.min_heat_strain_index).toBeUndefined();
    });
  });

  describe('stream_types optimization', () => {
    const mockProfile = { athlete: { id: 'i12345', timezone: 'UTC' } };
    const base = {
      id: 'i113367711',
      start_date_local: '2025-12-22T16:54:12',
      start_date: '2025-12-22T23:54:12Z',
      name: 'Test',
      moving_time: 3600,
      distance: 30000,
    };

    /** Answer each request by its URL, since the activity's details are read in parallel. */
    function serve(activity: Record<string, unknown>, streams: Array<{ type: string; data: number[] }> = []) {
      mockFetch.mockImplementation(async (url: string) => {
        const { pathname } = new URL(url);
        const body = pathname.endsWith('/streams')
          ? streams
          : pathname.endsWith('/intervals')
            ? { icu_intervals: [], icu_groups: [] }
            : pathname.endsWith('/messages')
              ? []
              : pathname.endsWith('/weather-summary')
                ? {}
                : pathname.endsWith('/sport-settings')
                  ? mockSportSettings
                  : pathname.endsWith('/custom-item')
                    ? []
                    : pathname.startsWith('/api/v1/activity/')
                      ? activity
                      : mockProfile;
        return { ok: true, json: () => Promise.resolve(body) };
      });
    }
    const streamCalls = () =>
      mockFetch.mock.calls.map(([url]) => new URL(url as string)).filter((u) => u.pathname.endsWith('/streams'));

    it('reads heat metrics from the one streams call when heat_strain_index is recorded', async () => {
      serve({ ...base, type: 'VirtualRide', stream_types: ['time', 'watts', 'heartrate', 'heat_strain_index'] }, [
        { type: 'time', data: [0, 1, 2, 3, 4] },
        { type: 'heat_strain_index', data: [1.0, 2.0, 3.0, 4.0, 5.0] },
      ]);

      const result = await client.getActivity('i113367711');

      expect(result.max_heat_strain_index).toBeDefined();
      expect(result.median_heat_strain_index).toBeDefined();
      expect(streamCalls()).toHaveLength(1);
      expect(streamCalls()[0].searchParams.getAll('types')).toContain('heat_strain_index');
    });

    it('reads the position for Zwift activities only, to find their segments', async () => {
      const recorded = ['time', 'watts', 'distance', 'latlng'];
      const flat = ZWIFT_SEGMENT_TRACKS['tchou-tchou-sprint'];
      const positions = Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);
      const streams = [
        { type: 'time', data: positions.map((_, i) => i * 5) },
        { type: 'watts', data: positions.map(() => 300) },
        { type: 'distance', data: positions.map((p) => Math.hypot(p[0] - flat[0], (p[1] - flat[1]) * 0.66) * 111_320) },
        { type: 'latlng', data: positions.map((p) => p[0]), data2: positions.map((p) => p[1]) },
      ];

      serve({ ...base, type: 'VirtualRide', source: 'ZWIFT', stream_types: recorded }, streams);
      const ride = await client.getActivity('i113367711');
      expect(ride.zwift_segments).toEqual([expect.objectContaining({ name: 'Tchou Tchou Sprint', type: 'sprint', average_power: '300 W' })]);
      expect(streamCalls()).toHaveLength(1);
      expect(streamCalls()[0].searchParams.getAll('types')).toContain('latlng');

      mockFetch.mockClear();
      serve({ ...base, type: 'Ride', device_name: 'Garmin Edge 1050', stream_types: recorded }, streams);
      expect((await client.getActivity('i113367712')).zwift_segments).toBeUndefined();
      expect(streamCalls()[0].searchParams.getAll('types')).not.toContain('latlng');
    });

    it('leaves heat metrics out when heat_strain_index is not recorded', async () => {
      serve({ ...base, type: 'VirtualRide', stream_types: ['time', 'watts', 'heartrate'] }, [
        { type: 'time', data: [0, 1, 2] },
        { type: 'heat_strain_index', data: [1, 2, 3] },
      ]);

      const result = await client.getActivity('i113367711');

      expect(result.max_heat_strain_index).toBeUndefined();
      expect(result.median_heat_strain_index).toBeUndefined();
    });

    it('reads temperature metrics from the one streams call when temp is recorded', async () => {
      serve({ ...base, type: 'Run', distance: 10000, stream_types: ['time', 'heartrate', 'temp'] }, [
        { type: 'time', data: [0, 1, 2, 3, 4] },
        { type: 'temp', data: [18.0, 19.0, 20.0, 21.0, 22.0] },
      ]);

      const result = await client.getActivity('i113367711');

      expect(result.min_ambient_temperature).toBeDefined();
      expect(result.max_ambient_temperature).toBeDefined();
      expect(result.median_ambient_temperature).toBeDefined();
      expect(result.start_ambient_temperature).toBeDefined();
      expect(result.end_ambient_temperature).toBeDefined();
      expect(streamCalls()).toHaveLength(1);
      // Outdoors, so the weather is read too, alongside.
      expect(mockFetch.mock.calls.some(([url]) => String(url).includes('/weather-summary'))).toBe(true);
    });

    it('leaves temperature metrics out when temp is not recorded', async () => {
      serve({ ...base, type: 'Run', stream_types: ['time', 'heartrate'] }, [
        { type: 'time', data: [0, 1, 2] },
        { type: 'temp', data: [18, 19, 20] },
      ]);

      const result = await client.getActivity('i113367711');

      expect(result.min_ambient_temperature).toBeUndefined();
    });

    it('reads heat and temperature from the same streams call', async () => {
      serve({ ...base, type: 'Ride', stream_types: ['time', 'watts', 'heat_strain_index', 'temp'] }, [
        { type: 'time', data: [0, 1, 2, 3, 4] },
        { type: 'heat_strain_index', data: [1.0, 2.0, 3.0, 4.0, 5.0] },
        { type: 'temp', data: [25.0, 26.0, 27.0, 28.0, 29.0] },
      ]);

      const result = await client.getActivity('i113367711');

      expect(result.max_heat_strain_index).toBeDefined();
      expect(result.min_ambient_temperature).toBeDefined();
      expect(streamCalls()).toHaveLength(1);
      expect(streamCalls()[0].searchParams.getAll('types')).toEqual(
        expect.arrayContaining(['time', 'heat_strain_index', 'temp', 'watts', 'heartrate'])
      );
    });

    it('should handle missing stream_types field gracefully', async () => {
      serve({ ...base, type: 'VirtualRide' }, [
        { type: 'time', data: [0, 1, 2] },
        { type: 'heat_strain_index', data: [1, 2, 3] },
      ]);

      const result = await client.getActivity('i113367711');

      expect(result.max_heat_strain_index).toBeUndefined();
      expect(result.min_ambient_temperature).toBeUndefined();
    });

    it("adds the local start where the activity took place when it's not the athlete's home zone", async () => {
      // The athlete's home zone is UTC (mockProfile); the ride was in Madrid.
      serve({ ...base, start_date: '2025-12-22T15:54:12Z', timezone: 'Europe/Madrid', type: 'Ride' });
      const abroad = await client.getActivity('i113367711');
      expect(abroad.start_time).toBe('2025-12-22T15:54:12Z');
      expect(abroad.local_start_time).toBe('2025-12-22T16:54:12+01:00');

      serve({ ...base, start_date: '2025-12-22T16:54:12Z', start_date_local: '2025-12-22T16:54:12', timezone: 'UTC', type: 'Ride' });
      expect((await client.getActivity('i113367711')).local_start_time).toBeUndefined();
    });

    it('still returns the activity when its streams, intervals and notes all fail', async () => {
      serve({ ...base, type: 'VirtualRide', stream_types: ['time', 'heat_strain_index'] });
      const routed = mockFetch.getMockImplementation()!;
      mockFetch.mockImplementation(async (url: string) =>
        /\/(streams|intervals|messages)$/.test(new URL(url).pathname) ? { ok: false, status: 500, text: () => Promise.resolve('') } : routed(url)
      );

      const result = await client.getActivity('i113367711');

      expect(result.id).toBe('i113367711');
      expect(result.max_heat_strain_index).toBeUndefined();
      expect(result.intervals).toBeUndefined();
      expect(result.notes_unavailable).toBe(true);
      expect(result.unavailable_details).toEqual(expect.arrayContaining(['intervals', 'recorded_metrics']));
    });

    it('reads a 404 on a detail as the activity not having it', async () => {
      serve({ ...base, type: 'Ride' });
      const routed = mockFetch.getMockImplementation()!;
      mockFetch.mockImplementation(async (url: string) =>
        /\/(intervals|messages|weather-summary)$/.test(new URL(url).pathname) ? { ok: false, status: 404, text: () => Promise.resolve('') } : routed(url)
      );

      const result = await client.getActivity('i113367711');

      expect(result).not.toHaveProperty('notes_unavailable');
      expect(result).not.toHaveProperty('unavailable_details');
    });
  });

  describe('getActivityIntervals with temperature metrics', () => {
    it('should include temperature metrics in intervals when temperature data is available', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            label: 'Interval 1',
            start_time: 100,
            end_time: 200,
            moving_time: 100,
            distance: 1000,
            average_watts: 250,
            max_watts: 300,
          },
          {
            id: 2,
            type: 'RECOVERY',
            label: 'Recovery 1',
            start_time: 200,
            end_time: 300,
            moving_time: 100,
            distance: 500,
            average_watts: 100,
            max_watts: 150,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 120, 150, 180, 200, 250, 300],
        },
        {
          type: 'temp',
          data: [18.0, 18.5, 19.0, 20.0, 21.0, 22.0, 23.0, 22.5, 22.0],
        },
      ];

      // First call: getActivityIntervals endpoint
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      // Second call: streams endpoint (includes temp data)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      expect(result.intervals).toHaveLength(2);

      // First interval (100-200 seconds) should have temperature metrics
      // Data points at times 100, 120, 150, 180, 200 with temps 19.0, 20.0, 21.0, 22.0, 23.0
      const interval1 = result.intervals[0];
      expect(interval1.min_ambient_temperature).toBe('19.0 °C');
      expect(interval1.max_ambient_temperature).toBe('23.0 °C');
      expect(interval1.median_ambient_temperature).toBe('21.0 °C');
      expect(interval1.start_ambient_temperature).toBe('19.0 °C');
      expect(interval1.end_ambient_temperature).toBe('23.0 °C');

      // Second interval (200-300 seconds) should have temperature metrics
      const interval2 = result.intervals[1];
      expect(interval2.min_ambient_temperature).toBe('22.0 °C');
      expect(interval2.max_ambient_temperature).toBe('23.0 °C');
      expect(interval2.median_ambient_temperature).toBe('22.5 °C');
      expect(interval2.start_ambient_temperature).toBe('23.0 °C');
      expect(interval2.end_ambient_temperature).toBe('22.0 °C');
    });

    it('should not include temperature metrics when temperature data is unavailable', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            label: 'Interval 1',
            start_time: 100,
            end_time: 200,
            moving_time: 100,
            distance: 1000,
            average_watts: 250,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 150, 200],
        },
        {
          type: 'power',
          data: [100, 200, 250, 300, 200],
        },
      ];

      // First call: getActivityIntervals endpoint
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      // Second call: streams endpoint (no temperature data)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      expect(result.intervals).toHaveLength(1);
      const interval = result.intervals[0];
      expect(interval.min_ambient_temperature).toBeUndefined();
      expect(interval.max_ambient_temperature).toBeUndefined();
      expect(interval.median_ambient_temperature).toBeUndefined();
      expect(interval.start_ambient_temperature).toBeUndefined();
      expect(interval.end_ambient_temperature).toBeUndefined();
    });

    it('should handle intervals with no matching temperature data points', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            start_time: 500, // No temperature data in this time range
            end_time: 600,
            moving_time: 100,
            distance: 1000,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 150, 200],
        },
        {
          type: 'temp',
          data: [18.0, 19.0, 20.0, 21.0, 22.0],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      const interval = result.intervals[0];
      expect(interval.min_ambient_temperature).toBeUndefined();
      expect(interval.max_ambient_temperature).toBeUndefined();
      expect(interval.median_ambient_temperature).toBeUndefined();
    });

    it('should handle temperature stream with negative values (cold water)', async () => {
      const mockIntervalsResponse = {
        icu_intervals: [
          {
            id: 1,
            type: 'WORK',
            start_time: 100,
            end_time: 200,
            moving_time: 100,
            distance: 1000,
          },
        ],
        icu_groups: [],
      };

      const mockStreams = [
        {
          type: 'time',
          data: [0, 50, 100, 150, 200],
        },
        {
          type: 'temp',
          data: [0.0, -1.0, -2.0, -1.5, -1.0],
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockIntervalsResponse),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockStreams),
      });

      const result = await client.getActivityIntervals('i113367711');

      const interval = result.intervals[0];
      expect(interval.min_ambient_temperature).toBe('-2.0 °C');
      expect(interval.max_ambient_temperature).toBe('-1.0 °C');
      expect(interval.start_ambient_temperature).toBe('-2.0 °C');
      expect(interval.end_ambient_temperature).toBe('-1.0 °C');
    });
  });

  describe('sport-settings single-flight', () => {
    it('coalesces concurrent fetches into a single HTTP request', async () => {
      // Two parallel getActivities calls overlap on the in-flight sport-settings fetch.
      // The settings response is delayed so the second caller sees it pending.
      const settingsUrls: string[] = [];

      const mockActivity = {
        id: 'i1',
        start_date_local: '2024-12-15T10:00:00',
        start_date: '2024-12-15T10:00:00Z',
        type: 'Ride',
        name: 'Test',
        moving_time: 3600,
        distance: 1000,
      };

      mockFetch.mockReset();
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/sport-settings')) {
          settingsUrls.push(url);
          return new Promise((resolve) =>
            setTimeout(() => resolve({
              ok: true,
              json: () => Promise.resolve(mockSportSettings),
            }), 10)
          );
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([mockActivity]),
        });
      });

      // Fire two concurrent calls before either resolves; each spawns parallel
      // normalizeActivity calls that race to fetch sport-settings.
      await Promise.all([
        client.getActivities('2024-12-14', '2024-12-15', undefined, { skipExpensiveCalls: true }),
        client.getActivities('2024-12-14', '2024-12-15', undefined, { skipExpensiveCalls: true }),
      ]);

      // Single-flight ensures one shared settings call across all concurrent normalizers.
      expect(settingsUrls).toHaveLength(1);

      // A subsequent call hits the resolved cache — still one settings fetch total.
      await client.getActivities('2024-12-14', '2024-12-15', undefined, { skipExpensiveCalls: true });
      expect(settingsUrls).toHaveLength(1);
    });
  });

  describe('getEnabledWeatherLocations', () => {
    const weatherConfig = {
      forecasts: [
        { enabled: true, id: 2, label: 'Moose', lat: 43.65, lon: -110.71, location: 'Moose,Wyoming,US' },
        { enabled: false, id: 3, label: 'San Francisco', lat: 37.77, lon: -122.41, location: 'San Francisco,California,US' },
        { enabled: true, id: 4, label: 'Boise', lat: 43.61, lon: -116.20, location: 'Boise,Idaho,US' },
      ],
    };

    it('returns only enabled locations and normalizes the shape', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(weatherConfig),
      });

      const result = await client.getEnabledWeatherLocations();

      expect(result).toEqual([
        { id: 2, label: 'Moose', latitude: 43.65, longitude: -110.71, location: 'Moose,Wyoming,US' },
        { id: 4, label: 'Boise', latitude: 43.61, longitude: -116.20, location: 'Boise,Idaho,US' },
      ]);

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('/athlete/i12345/weather-config');
    });

    it('memoizes results across calls', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(weatherConfig),
      });

      await client.getEnabledWeatherLocations();
      await client.getEnabledWeatherLocations();

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('returns [] when the API returns no forecasts', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const result = await client.getEnabledWeatherLocations();
      expect(result).toEqual([]);
    });
  });

  describe('activity normalization (derived fields)', () => {
    /** Route mocked responses by URL so call order doesn't matter. */
    function routeFetch(activity: Record<string, unknown>) {
      mockFetch.mockImplementation((url: string) => {
        let body: unknown = {};
        if (url.includes('/activities')) body = [activity];
        else if (url.includes('/sport-settings')) body = mockSportSettings;
        else body = { id: 'i12345', timezone: 'UTC' };
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      });
    }

    const baseRide = {
      id: 'i1',
      start_date_local: '2026-11-24T16:10:00',
      type: 'VirtualRide',
      name: 'Ride',
      moving_time: 7231,
      icu_ftp: 280,
      icu_power_zones: [55, 75, 90, 105, 120, 150, 999],
      icu_zone_times: [
        { id: 'Z1', secs: 2492 },
        { id: 'Z2', secs: 190 },
        { id: 'Z3', secs: 1644 },
        { id: 'Z4', secs: 2903 },
        { id: 'Z5', secs: 2 },
        { id: 'Z6', secs: 0 },
        { id: 'Z7', secs: 0 },
        { id: 'SS', secs: 4495 },
      ],
      decoupling: -2.1818216,
      average_stride: 3.09,
      average_cadence: 93,
    };

    it('reports Sweet Spot separately instead of as an overlapping power zone', async () => {
      routeFetch(baseRide);
      const [w] = await client.getActivities('2026-11-24', '2026-11-24', undefined, { skipExpensiveCalls: true });
      expect(w.power_zones?.map((z) => z.name)).not.toContain('Sweet Spot');
      expect(w.power_zones).toHaveLength(7);
      expect(w.sweet_spot_time).toBe('1:14:55');
    });

    it('formats decoupling as a percent under hr_decoupling', async () => {
      routeFetch(baseRide);
      const [w] = await client.getActivities('2026-11-24', '2026-11-24', undefined, { skipExpensiveCalls: true });
      expect(w.hr_decoupling).toBe('-2.2%');
      expect((w as Record<string, unknown>).power_hr_ratio).toBeUndefined();
    });

    it('omits stride length for cycling', async () => {
      routeFetch(baseRide);
      const [w] = await client.getActivities('2026-11-24', '2026-11-24', undefined, { skipExpensiveCalls: true });
      expect(w.average_stride).toBeUndefined();
    });

    it('inverts GAP (m/s) into a pace and keeps stride for running', async () => {
      routeFetch({
        id: 'i2',
        start_date_local: '2026-11-25T18:28:00',
        type: 'VirtualRun',
        name: 'Run',
        moving_time: 1816,
        // 1000 / 349 s ≈ 2.865 m/s → 5:49/km
        gap: 1000 / 349,
        average_stride: 1.01,
      });
      const [w] = await client.getActivities('2026-11-25', '2026-11-25', undefined, { skipExpensiveCalls: true });
      expect(w.gap).toBe('5:49/km');
      expect(w.average_stride).toBe('1.01 m');
    });
  });
});
